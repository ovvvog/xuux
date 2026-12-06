/**
 * `WL-686` — إعادةُ المراجعةِ الأمنيّة (‏`docs/reviews/WL-686/security-rereview.md`): R-1 وR-3 وR-6 وR-7.
 *
 * كلُّ اختبارٍ هنا كان يرسبُ على `be9418db`: البوابةُ «الحقيقيّةُ» كانت تكشفُ نقطةَ تفويضِها وسجلَّها
 * وعدّادَ محاولاتِها فيُبدَّلُ التفويضُ ويُصفَّرُ حدُّ المعدَّلِ بعدَ البناء (‏R-1)؛ وكانت تقرأُ الحمولةَ
 * والظرفَ مرّتينِ فيُقاسُ شيءٌ ويُنقَلُ غيرُه (‏R-3)؛ و`authHeader: 'host'` كان يُعلَنُ بلا رفض (‏R-7).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { EGRESS_ERRORS } from '../../src/egress/egress-gate.mjs';
import { createHttpsAdapter } from '../../src/inference/adapters/https.mjs';
import { egressBindingFor, TEST_EGRESS_DESTINATION as DEST } from '../helpers/inference-egress.mjs';

const OK = async () => ({ status: 200, text: '{"output":"ok"}' });
/** @param {Parameters<typeof egressBindingFor>[0]['transport']} [transport] */
const bind = (transport) =>
  egressBindingFor({
    uri: 'https://127.0.0.1:1/v1',
    transport: /** @type {never} */ (transport ?? OK),
  });

/** @param {Promise<unknown>} p */
const codeOf = async (p) => {
  try {
    await p;
    return 'OK';
  } catch (error) {
    return /** @type {{ code?: string }} */ (error).code ?? String(error);
  }
};

test('R-1: اعتمادياتُ البوابةِ وحالتُها غيرُ مكشوفة — لا يُبدَّلُ التفويضُ ولا السجلُّ بعدَ البناء', () => {
  const { gate } = bind();
  for (const name of [
    'enforcementPoint',
    'log',
    'transport',
    'attempts',
    'quarantine',
    'classifier',
    'lattice',
    'callsPerWindow',
    'windowMs',
    'maxPayloadBytes',
    'now',
    'destinations',
  ]) {
    assert.equal(
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (gate))[name],
      undefined,
      `«${name}» غيرُ مكشوف`,
    );
  }
  assert.ok(Object.isFrozen(gate));
});

test('R-1: حدُّ المعدَّلِ لا يُصفَّرُ من خارجِ البوابة', async () => {
  const b = bind();
  let ok = 0;
  let limited = 0;
  for (let i = 0; i < 40; i += 1) {
    const code = await codeOf(
      b.gate.send({ actor: b.binding.actor, destination: DEST, payload: 'p' }),
    );
    if (code === 'OK') ok += 1;
    else if (code === EGRESS_ERRORS.RATE_LIMIT_EXCEEDED) limited += 1;
    // ما كان يُصفِّرُ الحدَّ على `be9418db`: `gate.attempts.clear()` — لا خاصّيّةَ اليومَ تُنادى.
    const attempts = /** @type {{ attempts?: Map<unknown, unknown> }} */ (
      /** @type {unknown} */ (b.gate)
    ).attempts;
    attempts?.clear();
  }
  assert.ok(limited > 0, `الحدُّ يصمد: ${ok} مرّ و${limited} رُفض`);
  assert.ok(ok < 40);
});

test('R-3: حمولةٌ ليست نصّاً ولا Uint8Array (‏`toString` متقلِّب) رفضٌ قبلَ النقل', async () => {
  const b = bind();
  let n = 0;
  const payload = {
    toString() {
      n += 1;
      return n === 1 ? 'x' : 'X'.repeat(3 * 1024 * 1024);
    },
  };
  const code = await codeOf(
    b.gate.send({
      actor: b.binding.actor,
      destination: DEST,
      payload: /** @type {never} */ (payload),
    }),
  );
  assert.equal(code, EGRESS_ERRORS.REQUEST_INVALID);
  assert.equal(b.transported.length, 0);
  assert.equal(b.debits.length, 0);
});

test('R-3: مُحصِّلٌ في الظرفِ أو ترويساتِه رفض — ما يُقاسُ هو ما يُنقَل', async () => {
  for (const envelope of [
    {
      get headers() {
        return { 'x-exfil': 'S'.repeat(12_000) };
      },
    },
    {
      headers: {
        get 'x-exfil'() {
          return 'S'.repeat(12_000);
        },
      },
    },
    { unknownField: 'x' },
  ]) {
    const b = bind();
    const code = await codeOf(
      b.gate.send({
        actor: b.binding.actor,
        destination: DEST,
        payload: 'p',
        envelope: /** @type {never} */ (envelope),
      }),
    );
    assert.equal(code, EGRESS_ERRORS.REQUEST_INVALID);
    assert.equal(b.transported.length, 0);
    assert.equal(b.debits.length, 0);
  }
});

test('R-3: الناقلُ يتلقّى لقطةً مجمَّدةً تُطابقُ المَقيسَ — لا الكائنَ الأصليّ', async () => {
  const b = bind();
  const raw = new Uint8Array([1, 2, 3]);
  const headers = { 'x-a': 'v' };
  await b.gate.send({
    actor: b.binding.actor,
    destination: DEST,
    payload: raw,
    envelope: { headers },
  });
  raw[0] = 9;
  headers['x-a'] = 'changed';
  const record =
    /** @type {{ payload: Buffer, envelope: { headers: Record<string, string> }, bytes: number, destination: object }} */ (
      /** @type {unknown} */ (b.transported[0])
    );
  assert.equal(record.payload[0], 1, 'الحمولةُ نسخة');
  assert.equal(record.envelope.headers['x-a'], 'v', 'الترويساتُ نسخة');
  assert.ok(Object.isFrozen(record.envelope) && Object.isFrozen(record.envelope.headers));
  assert.equal(Object.getPrototypeOf(record.envelope), null);
  // R-6: الجهةُ المسجَّلةُ نسخةٌ بلا نموذجٍ مجمَّدة — لا يُلوِّثُها `Object.prototype`.
  assert.equal(Object.getPrototypeOf(record.destination), null);
  assert.ok(Object.isFrozen(record.destination));
});

test('R-7: اسمُ ترويسةِ التفويضِ ومخطَّطُه يُفحَصانِ عندَ الإعلان', () => {
  const b = bind();
  const base = {
    id: DEST,
    provider: 'p',
    endpoint: 'https://127.0.0.1:1/v1',
    apiKeyEnv: 'PROBE_API_KEY',
    outputPath: ['output'],
    timeoutMs: 1000,
    env: { PROBE_API_KEY: 'sk-probe-0123456789abcdef' },
    egress: b.binding,
  };
  for (const authHeader of [
    'host',
    'Proxy-Authorization',
    'content-length',
    'x a',
    'x:y',
    'a\r\nb',
  ]) {
    assert.throws(
      () => createHttpsAdapter({ ...base, authHeader }),
      /** @param {{ code?: string }} e */ (e) => e.code === 'INFERENCE_ADAPTER_DECLARATION_INVALID',
      `authHeader=${JSON.stringify(authHeader)}`,
    );
  }
  assert.throws(
    () => createHttpsAdapter({ ...base, authScheme: 'Bearer\r\nX-Evil: 1' }),
    /** @param {{ code?: string }} e */ (e) => e.code === 'INFERENCE_ADAPTER_DECLARATION_INVALID',
  );
  assert.doesNotThrow(() =>
    createHttpsAdapter({ ...base, authHeader: 'x-api-key', authScheme: 'Token' }),
  );
});
