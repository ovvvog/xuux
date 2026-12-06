// ‏`EGRESS-R5` / `EGRESS-R9` (‏`WL-691`): قيدُ محاولةٍ يسبقُ النقل.
//
// المقيس: (١) كلُّ نقلٍ يسبقُه في السجلِّ `egress.attempted`، وخاتمتُه (‏`egress.sent` أو `egress.refused`)
// تحملُ معرِّفَه نفسَه؛ (٢) فشلُ النقلِ بعدَ بدئِه يُقيَّدُ `afterAttempt: true` فلا يُحسَبُ «لم يخرج»؛
// (٣) إن رمى السجلُّ عندَ قيدِ المحاولةِ لا يُنادى الناقلُ أصلاً؛ (٤) الرفضُ قبلَ النقلِ لا قيدَ محاولةٍ له.
// ونقطةُ التفويضِ حقيقيّةٌ بحزمةِ السياساتِ الحقيقيّة.

import test from 'node:test';
import assert from 'node:assert/strict';

import { loadPolicyBundle } from '../../src/policy/loader.mjs';
import { createPolicyDecisionPoint } from '../../src/policy/engine.mjs';
import { EnforcementPoint } from '../../src/policy/enforcement-point.mjs';
import { EGRESS_ERRORS, createEgressGate } from '../../src/egress/egress-gate.mjs';
import { createSealedEventSink } from '../../src/root-of-trust/production-runtime.mjs';
import { sealedAudit } from '../../src/root-of-trust/sealed-audit.mjs';

const bundle = loadPolicyBundle();
const DESTINATIONS = [
  {
    id: 'federation:audit-mirror',
    uri: 'https://audit-mirror.federation.example/ingest',
    purpose: 'مرآة تدقيق معتمدة',
  },
];

/**
 * @param {{ failOn?: string }} [opts]
 */
function memoryLog(opts = {}) {
  /** @type {Array<{ type: string, actor: string, payload: Record<string, unknown> }>} */
  const events = [];
  return {
    events,
    /**
     * @param {string} type
     * @param {string} actor
     * @param {object} payload
     * @returns {void}
     */
    append(type, actor, payload) {
      if (opts.failOn === type) throw new Error(`السجلُّ معطَّلٌ عندَ ${type}`);
      events.push({ type, actor, payload: /** @type {Record<string, unknown>} */ (payload) });
    },
  };
}

/**
 * @param {{ transport?: (record: object) => Promise<unknown>, failOn?: string }} [deps]
 */
function setup(deps = {}) {
  const log = memoryLog(deps.failOn === undefined ? {} : { failOn: deps.failOn });
  const calls = { count: 0 };
  const point = new EnforcementPoint({
    decisionPoint: createPolicyDecisionPoint({ bundle }),
    log,
    requireIdentityGate: false,
  });
  const gate = createEgressGate({
    enforcementPoint: point,
    log,
    destinations: DESTINATIONS,
    quarantine: null,
    classifier: null,
    callsPerWindow: 30,
    maxPayloadBytes: 1024,
    transport: async (record) => {
      calls.count += 1;
      if (deps.transport !== undefined) return deps.transport(record);
      return { status: 202 };
    },
  });
  return { gate, log, calls };
}

const minister = () => ({
  id: 'agent:minister-1',
  role: 'role:minister',
  kind: /** @type {const} */ ('human'),
  state: 'active',
  scope: 'org:interior',
});

const request = (destination = 'federation:audit-mirror') => ({
  actor: minister(),
  destination,
  payload: 'سطر تدقيق',
  classification: 'internal',
  resourceId: 'audit:2026-12-06',
});

/** @param {Array<{ type: string }>} events */
const egressTypes = (events) => events.map((e) => e.type).filter((t) => t.startsWith('egress.'));

test('EGRESS-R9: النقلُ الناجحُ يسبقُه `egress.attempted` وخاتمتُه `egress.sent` بالمعرِّفِ نفسِه', async () => {
  const { gate, log, calls } = setup();
  await gate.send(request());
  assert.equal(calls.count, 1);
  assert.deepEqual(egressTypes(log.events), ['egress.attempted', 'egress.sent']);
  const attempted = log.events.find((e) => e.type === 'egress.attempted');
  const sent = log.events.find((e) => e.type === 'egress.sent');
  assert.match(String(attempted?.payload.attemptId), /^[0-9a-f-]{36}$/);
  assert.equal(sent?.payload.attemptId, attempted?.payload.attemptId);
  assert.equal(attempted?.payload.destination, 'federation:audit-mirror');
  assert.equal(attempted?.payload.bytes, Buffer.byteLength('سطر تدقيق', 'utf8'));
  assert.ok('policyId' in (attempted?.payload ?? {}));
});

test('EGRESS-R5: فشلُ النقلِ بعدَ بدئِه ⇒ `egress.refused` بـ`afterAttempt: true` ومعرِّفِ المحاولة', async () => {
  const { gate, log, calls } = setup({
    transport: async () => {
      throw new Error('انقطعَ المِقبسُ بعدَ إرسالِ الجسم');
    },
  });
  await assert.rejects(gate.send(request()), (error) => {
    assert.equal(/** @type {{ code?: string }} */ (error).code, EGRESS_ERRORS.TRANSPORT_FAILED);
    assert.equal(
      /** @type {{ detail: Record<string, unknown> }} */ (error).detail.afterAttempt,
      true,
    );
    return true;
  });
  assert.equal(calls.count, 1);
  assert.deepEqual(egressTypes(log.events), ['egress.attempted', 'egress.refused']);
  const attempted = log.events.find((e) => e.type === 'egress.attempted');
  const refused = log.events.find((e) => e.type === 'egress.refused');
  assert.equal(refused?.payload.code, EGRESS_ERRORS.TRANSPORT_FAILED);
  assert.equal(refused?.payload.afterAttempt, true);
  assert.equal(refused?.payload.attemptId, attempted?.payload.attemptId);
});

test('EGRESS-R9: السجلُّ يرمي عندَ قيدِ المحاولة ⇒ لا يُنادى الناقلُ ولا يخرجُ بايت', async () => {
  const { gate, log, calls } = setup({ failOn: 'egress.attempted' });
  await assert.rejects(gate.send(request()), /السجلُّ معطَّلٌ عندَ egress.attempted/);
  assert.equal(calls.count, 0, 'لا نقلَ بلا قيدٍ يسبقُه');
  assert.deepEqual(egressTypes(log.events), []);
});

test('الرفضُ قبلَ النقلِ لا قيدَ محاولةٍ له ولا `afterAttempt`', async () => {
  const { gate, log, calls } = setup();
  await assert.rejects(gate.send(request('federation:unknown')), (error) => {
    assert.equal(/** @type {{ code?: string }} */ (error).code, EGRESS_ERRORS.DESTINATION_UNKNOWN);
    return true;
  });
  assert.equal(calls.count, 0);
  assert.deepEqual(egressTypes(log.events), ['egress.refused']);
  assert.equal('afterAttempt' in (log.events[0]?.payload ?? {}), false);
});

// الحالاتُ الثلاثُ في معيارِ `EGRESS-R5` (‏مِسبارُ إعادةِ مراجعةِ #692: P7/P15/P17). البوابةُ لا تميّزُ بينَها
// بنوعِ الخطأ — كلُّ رميٍ من الناقلِ بعدَ قيدِ المحاولةِ خاتمتُه `afterAttempt: true` — فيُقاسُ ذلك لكلٍّ منها.
/** @type {Array<[string, () => Error]>} */
const POST_SEND_FAILURES = [
  ['P7 مهلةٌ في منتصفِ الجسم', () => Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })],
  [
    'P15 قطعُ المِقبسِ بعدَ قراءتِه',
    () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
  ],
  [
    'P17 إجهاضُ المُنادي بعدَ الإرسال',
    () => Object.assign(new Error('aborted'), { name: 'AbortError' }),
  ],
];
for (const [label, makeError] of POST_SEND_FAILURES) {
  test(`EGRESS-R5 (${label}): قيدُ المحاولةِ قائمٌ وخاتمتُه afterAttempt`, async () => {
    const { gate, log, calls } = setup({
      transport: async () => {
        throw makeError();
      },
    });
    await assert.rejects(gate.send(request()));
    assert.equal(calls.count, 1);
    assert.deepEqual(egressTypes(log.events), ['egress.attempted', 'egress.refused']);
    assert.equal(log.events.find((e) => e.type === 'egress.refused')?.payload.afterAttempt, true);
  });
}

// M1 (‏مراجعة WL-691): سجلٌّ غيرُ متزامن. الناقلُ لا يُنادى قبلَ أن يُحسَمَ وعدُ قيدِ المحاولة، ووعدٌ مرفوضٌ
// يوقفُ النقلَ كالرميِ المتزامن. ونقطةُ التفويضِ تبقى على سجلٍّ متزامنٍ؛ المقيسُ سجلُّ البوابةِ وحدَه.
/**
 * @param {{ rejectAttempt?: boolean }} opts
 */
function asyncSetup(opts) {
  /** @type {string[]} */
  const timeline = [];
  /** @type {Array<{ type: string, payload: Record<string, unknown> }>} */
  const events = [];
  const gateLog = {
    /**
     * @param {string} type
     * @param {string} _actor
     * @param {object} payload
     * @returns {Promise<void>}
     */
    append(type, _actor, payload) {
      timeline.push(`append-start:${type}`);
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (opts.rejectAttempt === true && type === 'egress.attempted') {
            timeline.push(`append-rejected:${type}`);
            reject(new Error('تعذّرَ ختمُ قيدِ المحاولة'));
            return;
          }
          events.push({ type, payload: /** @type {Record<string, unknown>} */ (payload) });
          timeline.push(`append-durable:${type}`);
          resolve();
        }, 5);
      });
    },
  };
  const calls = { count: 0 };
  const point = new EnforcementPoint({
    decisionPoint: createPolicyDecisionPoint({ bundle }),
    log: memoryLog(),
    requireIdentityGate: false,
  });
  const gate = createEgressGate({
    enforcementPoint: point,
    log: gateLog,
    destinations: DESTINATIONS,
    quarantine: null,
    classifier: null,
    callsPerWindow: 30,
    maxPayloadBytes: 1024,
    transport: async () => {
      calls.count += 1;
      timeline.push('transport');
      return { status: 202 };
    },
  });
  return { gate, timeline, events, calls };
}

test('EGRESS-R9 (M1): سجلٌّ غيرُ متزامن ⇒ النقلُ يبدأُ بعدَ أن يدومَ قيدُ المحاولة لا قبلَه', async () => {
  const { gate, timeline, calls } = asyncSetup({});
  await gate.send(request());
  assert.equal(calls.count, 1);
  const durable = timeline.indexOf('append-durable:egress.attempted');
  const transport = timeline.indexOf('transport');
  assert.ok(durable >= 0, 'قيدُ المحاولةِ دامَ');
  assert.ok(transport > durable, `النقلُ بعدَ دوامِ القيد: ${timeline.join(' → ')}`);
});

test('EGRESS-R9 (M1): وعدُ قيدِ المحاولةِ مرفوض ⇒ لا يُنادى الناقلُ', async () => {
  const { gate, timeline, events, calls } = asyncSetup({ rejectAttempt: true });
  await assert.rejects(gate.send(request()), /تعذّرَ ختمُ قيدِ المحاولة/);
  assert.equal(calls.count, 0, 'لا نقلَ بلا قيدٍ دائمٍ يسبقُه');
  assert.equal(timeline.includes('transport'), false);
  assert.deepEqual(egressTypes(events), []);
});

// M2 (‏مراجعة WL-691): قيدُ المحاولةِ لا يحملُ الحمولةَ ولا الغلافَ ولا الترويسات.
test('EGRESS-R9 (M2): قيدُ المحاولةِ خالٍ من الحمولةِ والغلاف', async () => {
  const { gate, log } = setup();
  const payloadMarker = 'حمولةٌ-سرّيّةٌ-لا-تُقيَّد-7f3a';
  await gate.send({
    ...request(),
    payload: payloadMarker,
    envelope: { headers: { authorization: 'Bearer غلافٌ-سرّيّ-91c2' } },
  });
  const attempted = log.events.find((e) => e.type === 'egress.attempted');
  assert.ok(attempted !== undefined);
  const serialized = JSON.stringify(attempted.payload);
  assert.equal(serialized.includes(payloadMarker), false, 'الحمولةُ غائبة');
  assert.equal(serialized.includes('غلافٌ-سرّيّ-91c2'), false, 'الغلافُ غائب');
  for (const key of ['payload', 'envelope', 'headers']) {
    assert.equal(key in attempted.payload, false, `لا مفتاحَ ${key}`);
  }
});

// B1 (‏إعادةُ مراجعةِ WL-691 على `1c29bb40`): بالمصرِفِ الحقيقيِّ `createSealedEventSink` فوقَ سجلٍّ مختومٍ
// وهميٍّ بتأخير. المصرِفُ يُرجِعُ قبلَ الختم، فالبوابةُ ترفضُه عندَ البناء؛ والسجلُّ المختومُ نفسُه يُختَمُ به
// قيدُ المحاولةِ ويُنتظَرُ قبلَ النقل، وفشلُ ختمِه يوقفُ النقلَ لا يظهرُ عندَ `drain` بعدَه.
/**
 * @param {string[]} timeline
 * @param {{ failAttempt?: boolean }} [opts]
 */
function fakeSealedLog(timeline, opts = {}) {
  return {
    /** @returns {never} */
    append() {
      throw new Error('السجلُّ المختومُ يرفضُ append المتزامن');
    },
    /**
     * @param {string} type
     * @returns {Promise<{ type: string }>}
     */
    appendSealed(type) {
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (opts.failAttempt === true && type === 'egress.attempted') {
            timeline.push(`seal-fail:${type}`);
            reject(new Error('فشلَ ختمُ قيدِ المحاولة'));
            return;
          }
          timeline.push(`sealed:${type}`);
          resolve({ type });
        }, 10);
      });
    },
  };
}

/**
 * @param {object} log
 * @param {string[]} timeline
 * @param {{ count: number }} calls
 */
function gateOn(log, timeline, calls) {
  return createEgressGate({
    enforcementPoint: new EnforcementPoint({
      decisionPoint: createPolicyDecisionPoint({ bundle }),
      log: memoryLog(),
      requireIdentityGate: false,
    }),
    log: /** @type {{ append: (type: string, actor: string, payload: object) => unknown }} */ (log),
    destinations: DESTINATIONS,
    quarantine: null,
    classifier: null,
    callsPerWindow: 30,
    maxPayloadBytes: 1024,
    transport: async () => {
      calls.count += 1;
      timeline.push('transport');
      throw new Error('توقّفَ المِسبارُ بعدَ النقل');
    },
  });
}

test('EGRESS-R9 (B1): مصرِفُ الختمِ المؤجَّلُ الحقيقيُّ مرفوضٌ عندَ بناءِ البوابة', () => {
  /** @type {string[]} */
  const timeline = [];
  const sink = createSealedEventSink(
    /** @type {Parameters<typeof createSealedEventSink>[0]} */ (
      /** @type {unknown} */ (fakeSealedLog(timeline))
    ),
  );
  assert.throws(
    () => gateOn(sink, timeline, { count: 0 }),
    (error) => {
      assert.equal(/** @type {{ code?: string }} */ (error).code, EGRESS_ERRORS.DEPENDENCY_MISSING);
      assert.match(String(/** @type {Error} */ (error).message), /drain/);
      return true;
    },
  );
});

test('EGRESS-R9 (B1): سجلٌّ مختوم ⇒ قيدُ المحاولةِ يُختَمُ بـappendSealed قبلَ النقل', async () => {
  /** @type {string[]} */
  const timeline = [];
  const calls = { count: 0 };
  const gate = gateOn(fakeSealedLog(timeline), timeline, calls);
  // الناقلُ يرمي عمداً فتنتهي المحاولةُ عندَ أوّلِ append متزامن (‏خاتمةُ الرفض)؛ المقيسُ الترتيبُ قبلَها.
  await assert.rejects(gate.send(request()));
  assert.equal(calls.count, 1);
  assert.deepEqual(timeline.slice(0, 2), ['sealed:egress.attempted', 'transport']);
});

test('EGRESS-R9 (B1): فشلُ ختمِ قيدِ المحاولة ⇒ لا نقلَ ويرفضُ send نفسُه', async () => {
  /** @type {string[]} */
  const timeline = [];
  const calls = { count: 0 };
  const gate = gateOn(fakeSealedLog(timeline, { failAttempt: true }), timeline, calls);
  await assert.rejects(gate.send(request()), /فشلَ ختمُ قيدِ المحاولة/);
  assert.equal(calls.count, 0);
  assert.deepEqual(timeline, ['seal-fail:egress.attempted']);
});

// N-1 (‏إعادةُ مراجعةِ WL-691 على `ac166b5b`): المحوِّلُ الحقيقيُّ `sealedAudit` هو ما تقترحُه رسالةُ الرفض.
// به يُختَمُ قيدُ المحاولةِ قبلَ النقل، والخاتمةُ `egress.sent` تُختَمُ بعدَه بترتيبِها عندَ `flush`.
test('EGRESS-R9 (N-1): بالمحوِّلِ الحقيقيِّ sealedAudit ⇒ ختمُ المحاولةِ ثمّ النقلُ ثمّ ختمُ الخاتمة', async () => {
  /** @type {string[]} */
  const timeline = [];
  const audit = sealedAudit(fakeSealedLog(timeline));
  const calls = { count: 0 };
  const gate = createEgressGate({
    enforcementPoint: new EnforcementPoint({
      decisionPoint: createPolicyDecisionPoint({ bundle }),
      log: memoryLog(),
      requireIdentityGate: false,
    }),
    log: audit,
    destinations: DESTINATIONS,
    quarantine: null,
    classifier: null,
    callsPerWindow: 30,
    maxPayloadBytes: 1024,
    transport: async () => {
      calls.count += 1;
      timeline.push('transport');
      return { status: 202 };
    },
  });
  await gate.send(request());
  await audit.flush();
  assert.equal(calls.count, 1);
  assert.deepEqual(timeline, ['sealed:egress.attempted', 'transport', 'sealed:egress.sent']);
});
