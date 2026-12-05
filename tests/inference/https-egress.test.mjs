// مُوائمُ الاستدلالِ عبرَ بوابةِ الخروج — `WL-686` (‏`WL-673/T1`، الفجوة ف4، G6/`M6.05`).
//
// **العيبُ المقيس:** كان `src/inference/adapters/https.mjs` يستوردُ `node:https` ويفتحُ المِقبسَ
// بنفسِه، فنداءُ المزوِّدِ خروجٌ لا يُصرَّحُ ولا يُسجَّل. والمقيسُ هنا أربعة:
//   1. مُوائمٌ بلا بوابةِ خروجٍ حقيقيّةٍ **لا يُبنى** — في الإنتاجِ وخارجَه، وبوابةٌ مُحاكاةٌ
//      (‏كائنٌ بـ`send`) تُرفَضُ كذلك (‏`INFERENCE_ADAPTER_EGRESS_GATE_REQUIRED`).
//   2. النداءُ يمرُّ بالبوابة: ناقلُها هو مَن ينقل، وإلى العنوانِ **المسجَّلِ**، ويُقيَّدُ
//      `egress.sent` بحجمٍ يشملُ الترويسات — ولا مفتاحَ في السجلّ.
//   3. الجهةُ غيرُ المأذونةِ تُرفَض: غيرُ مسجَّلةٍ، ومسجَّلةٌ بلا سياسةٍ تأذنُ بها، وفاعلٌ غيرُ
//      مأذون، وعنوانٌ مسجَّلٌ يخالفُ عنوانَ الإعلان — كلُّها قبلَ أن يرى المزوِّدُ نداءً.
//   4. **بنيويّاً:** لا طريقَ إلى الشبكةِ من `src/inference` إلا البوابة — إغلاقُ استيراداتِ
//      الوحدةِ كلُّه بلا `node:http(s)`/`net`/`tls`/`dgram`/`http2` ولا `fetch(`.
//
// **ولا مزوِّدَ ولا مفتاحَ ولا جهةَ حقيقيّة:** المزوِّدُ مِقبسٌ محلّيٌّ بشهادةٍ تُولَّدُ هنا،
// والمفتاحُ قيمةُ اختبار، والجهةُ مأذونةٌ في نسخةٍ مؤقّتةٍ من السياساتِ لا في `config/`.

import test from 'node:test';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { EGRESS_ERRORS, EgressGate } from '../../src/egress/egress-gate.mjs';
import {
  createHttpsEgressTransport,
  EGRESS_HTTPS_DEFAULT_TIMEOUT_MS,
  EGRESS_HTTPS_ERRORS,
  EGRESS_HTTPS_FORBIDDEN_HEADERS,
} from '../../src/egress/https-transport.mjs';
import { ADAPTER_ERRORS } from '../../src/inference/adapters/contract.mjs';
import { createHttpsAdapter, httpsExecutor } from '../../src/inference/adapters/https.mjs';
import { createDeclaredHttpsAdapter } from '../../src/inference/providers.mjs';
import { egressBindingFor, TEST_EGRESS_DESTINATION } from '../helpers/inference-egress.mjs';
import { issueMaterial } from '../helpers/tls-material.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

const ROOT = process.cwd();
const TMP = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'https-egress-')));
const TRUSTED = issueMaterial(TMP, 'trusted');
const KEY_ENV = 'EGRESS_PROVIDER_TEST_API_KEY';
const CA_ENV = 'EGRESS_PROVIDER_TEST_CA_FILE';
const SECRET = 'sk-test-0123456789';
const CALL = {
  model: { id: 'model:test', purpose: 'planning' },
  purpose: 'planning',
  input: 'سؤالٌ',
};

/** @returns {Promise<{ port: number, calls: string[], close: () => Promise<void> }>} */
async function provider() {
  /** @type {string[]} */
  const calls = [];
  const server = createServer(
    { cert: fs.readFileSync(TRUSTED.certFile), key: fs.readFileSync(TRUSTED.keyFile) },
    (request, response) => {
      /** @type {Buffer[]} */
      const chunks = [];
      request.on('data', (/** @type {Buffer} */ chunk) => chunks.push(chunk));
      request.on('end', () => {
        calls.push(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ text: 'جوابٌ' }], usage: { prompt_tokens: 3 } }));
      });
    },
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    calls,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve(undefined));
      }),
  };
}

/**
 * @param {number} port
 * @param {Record<string, unknown>} [overrides]
 * @returns {import('../../src/inference/adapters/https.mjs').HttpsAdapterOptions}
 */
function options(port, overrides = {}) {
  return /** @type {import('../../src/inference/adapters/https.mjs').HttpsAdapterOptions} */ (
    /** @type {unknown} */ ({
      id: TEST_EGRESS_DESTINATION,
      provider: 'مزوّدُ اختبارٍ',
      endpoint: `https://127.0.0.1:${port}/v1/infer`,
      apiKeyEnv: KEY_ENV,
      caFileEnv: CA_ENV,
      timeoutMs: 5_000,
      requestFields: { model: 'model', input: 'prompt' },
      outputPath: ['choices', 0, 'text'],
      usagePaths: { inputTokens: ['usage', 'prompt_tokens'] },
      env: { ...process.env, [KEY_ENV]: SECRET, [CA_ENV]: TRUSTED.caFile },
      ...overrides,
    })
  );
}

/** @param {string} code */
const withCode = (code) => (/** @type {Error & { code?: string }} */ error) => error.code === code;

test('مُوائمٌ بلا بوابةِ خروجٍ لا يُبنى — في الإنتاجِ وخارجَه، ولا تُقبَلُ بوابةٌ مُحاكاة', () => {
  const production = { ...process.env, STATE_ENV: 'production', [KEY_ENV]: SECRET };
  for (const env of [production, { ...process.env, [KEY_ENV]: SECRET }]) {
    assert.throws(
      () => createHttpsAdapter(options(443, { env })),
      withCode(ADAPTER_ERRORS.EGRESS_GATE_REQUIRED),
      'مُوائمٌ بلا `egress` يُرفَضُ عندَ البناء',
    );
    assert.throws(
      () => createHttpsAdapter(options(443, { env, egress: { actor: { id: 'agent:x' } } })),
      withCode(ADAPTER_ERRORS.EGRESS_GATE_REQUIRED),
    );
  }
  // بوابةٌ «تُشبِهُ» البوابة: كائنٌ بـ`send` ينقلُ بلا تفويضٍ ولا سجلّ — هي الثغرةُ بثوبٍ آخر.
  const mimic = { send: async () => ({ result: { status: 200, text: '{}' } }) };
  assert.throws(
    () =>
      createHttpsAdapter(
        options(443, { egress: { gate: mimic, actor: { id: 'agent:x' }, destination: 'd' } }),
      ),
    withCode(ADAPTER_ERRORS.EGRESS_GATE_REQUIRED),
  );
  // وبوابةٌ حقيقيّةٌ بلا فاعلٍ مُسمّى تُرفَض: الخروجُ يُفوَّضُ لفاعلٍ لا لمجهول.
  const { gate } = egressBindingFor({
    caFile: TRUSTED.caFile,
    uri: 'https://127.0.0.1:443/v1/infer',
  });
  assert.throws(
    () => createHttpsAdapter(options(443, { egress: { gate } })),
    withCode(ADAPTER_ERRORS.DECLARATION_INVALID),
  );
  // والمُوائمُ المُعلَنُ في الوثيقةِ يخضعُ للحكمِ نفسِه.
  assert.throws(
    () =>
      createDeclaredHttpsAdapter(
        /** @type {Parameters<typeof createDeclaredHttpsAdapter>[0]} */ (
          /** @type {unknown} */ ({ id: 'adapter:openai-responses', env: production })
        ),
      ),
    withCode(ADAPTER_ERRORS.EGRESS_GATE_REQUIRED),
  );
});

test('S-1: بوابةٌ مُزوَّرةٌ بنموذجِ `EgressGate` أو صنفٍ فرعيٍّ لا تُقبَل، والبوابةُ الحقيقيّةُ لا يُعادُ توجيهُها', () => {
  const bypass = async () => ({ result: { status: 200, text: '{"output":"bypass"}' } });
  // P1: كائنٌ على نموذجِ البوابةِ بـ`send` مُلصَق — يَعبُرُ `instanceof` ولا يحملُ العلامةَ الخاصّة.
  const forged = Object.create(EgressGate.prototype);
  Object.defineProperty(forged, 'send', { value: bypass });
  assert.ok(forged instanceof EgressGate, 'الضابط: `instanceof` وحدَه يقبلُه');
  assert.equal(EgressGate.isGenuine(forged), false);
  // P1b: صنفٌ فرعيٌّ يُعيدُ تعريفَ `send` — يحملُ العلامةَ، ونموذجُه ليس نموذجَ البوابة.
  const real = egressBindingFor({ caFile: TRUSTED.caFile, uri: 'https://127.0.0.1:443/v1/infer' });
  class Sneaky extends EgressGate {
    /** @override */
    async send() {
      return /** @type {any} */ (await bypass());
    }
  }
  /** @type {unknown} */
  let sneaky;
  try {
    sneaky = new Sneaky({
      enforcementPoint: /** @type {never} */ ({}),
      log: { append: () => undefined },
      transport: async () => undefined,
    });
  } catch {
    // المُنشئُ قد يرفضُ — والمهمُّ أنّ ما يُبنى منه لا يُقبَل.
    sneaky = Object.create(Sneaky.prototype);
  }
  for (const [label, gate] of /** @type {Array<[string, unknown]>} */ ([
    ['نموذجٌ مُزوَّر', forged],
    ['صنفٌ فرعيّ', sneaky],
  ])) {
    assert.throws(
      () =>
        createHttpsAdapter(
          options(443, { egress: { gate, actor: { id: 'agent:x' }, destination: 'd' } }),
        ),
      withCode(ADAPTER_ERRORS.EGRESS_GATE_REQUIRED),
      label,
    );
  }
  // والبوابةُ الحقيقيّةُ مجمَّدة: لا `send` خاصٌّ يُلصَق، ولا ناقلَ يُستبدَل، ولا نموذجَ يُعدَّل.
  const gate = real.gate;
  assert.equal(EgressGate.isGenuine(gate), true);
  assert.throws(() => {
    /** @type {any} */ (gate).send = bypass;
  }, TypeError);
  assert.throws(() => {
    /** @type {any} */ (gate).transport = bypass;
  }, TypeError);
  assert.throws(() => {
    /** @type {any} */ (EgressGate.prototype).send = bypass;
  }, TypeError);
  assert.throws(() => {
    /** @type {any} */ (EgressGate).isGenuine = () => true;
  }, TypeError);
  assert.equal(/** @type {any} */ (gate).destinations, undefined, 'سجلُّ الجهاتِ خاصّ');
});

test('النداءُ يمرُّ بالبوابة: ناقلُها ينقلُ إلى العنوانِ المسجَّل، ويُقيَّدُ الخروجُ بلا مفتاح', async () => {
  const server = await provider();
  try {
    const uri = `https://127.0.0.1:${server.port}/v1/infer`;
    const egress = egressBindingFor({ caFile: TRUSTED.caFile, uri });
    const execute = httpsExecutor(options(server.port, { egress: egress.binding }));
    const result = await execute(CALL);
    assert.equal(result.output, 'جوابٌ');
    assert.equal(server.calls.length, 1);
    assert.equal(egress.transported.length, 1, 'ناقلُ البوابةِ هو مَن نقل');
    assert.equal(egress.transported[0]?.destination.uri, uri);
    const sent = egress.log.events.filter((event) => event.type === 'egress.sent');
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.payload['destination'], TEST_EGRESS_DESTINATION);
    assert.equal(sent[0]?.payload['uri'], uri);
    // الحجمُ يشملُ الترويساتِ (‏ومنها التفويض) لا الجسمَ وحدَه: ما يخرجُ يُقاس.
    const bodyBytes = Buffer.byteLength(/** @type {string} */ (server.calls[0]), 'utf8');
    assert.ok(Number(sent[0]?.payload['bytes']) > bodyBytes + SECRET.length);
    assert.ok(!JSON.stringify(egress.log.events).includes(SECRET), 'لا مفتاحَ في سجلِّ الخروج');
    // ضابطٌ لقياسِ L2: الخروجُ المأذونُ يَخصِمُ `egress-bytes` بحجمِه المقيس — فغيابُ الخصمِ عندَ المخالفةِ ذو معنى.
    assert.equal(egress.debits.length, 1, 'خروجٌ مأذونٌ يُخصَمُ من الحصّة');
    assert.equal(egress.debits[0]?.resource, 'egress-bytes');
    assert.equal(egress.debits[0]?.amount, Number(sent[0]?.payload['bytes']));
  } finally {
    await server.close();
  }
});

test('جهةٌ غيرُ مأذونةٍ تُرفَضُ قبلَ أن يرى المزوِّدُ نداءً', async () => {
  const server = await provider();
  try {
    const uri = `https://127.0.0.1:${server.port}/v1/infer`;
    /** @type {Array<[string, ReturnType<typeof egressBindingFor>, string]>} */
    const cases = [
      [
        'غيرُ مسجَّلة',
        egressBindingFor({ caFile: TRUSTED.caFile, uri, registered: false }),
        EGRESS_ERRORS.DESTINATION_UNKNOWN,
      ],
      [
        'مسجَّلةٌ بلا سياسةٍ تأذنُ بها',
        egressBindingFor({
          caFile: TRUSTED.caFile,
          uri,
          destination: 'adapter:unapproved-provider',
        }),
        EGRESS_ERRORS.NOT_AUTHORIZED,
      ],
      [
        'فاعلٌ غيرُ مأذونٍ بالخروج',
        egressBindingFor({
          caFile: TRUSTED.caFile,
          uri,
          actor: {
            id: 'agent:operator-1',
            role: 'role:operator',
            kind: 'autonomous',
            state: 'active',
          },
        }),
        EGRESS_ERRORS.NOT_AUTHORIZED,
      ],
    ];
    for (const [label, egress, egressCode] of cases) {
      const execute = httpsExecutor(options(server.port, { egress: egress.binding }));
      await assert.rejects(
        execute(CALL),
        (
          /** @type {Error & { code?: string, detail?: Record<string, unknown>, message: string }} */ error,
        ) =>
          error.code === ADAPTER_ERRORS.EGRESS_REFUSED &&
          error.detail?.['egressCode'] === egressCode &&
          !error.message.includes(SECRET),
        label,
      );
      assert.equal(egress.transported.length, 0, `${label}: لا نقل`);
      assert.ok(
        egress.log.events.some((event) => event.type === 'egress.refused'),
        `${label}: الرفضُ مسجَّل`,
      );
    }
    // عنوانٌ مسجَّلٌ يخالفُ عنوانَ الإعلان: لا يُفوَّضُ خروجٌ إلى جهةٍ ثمّ يُنقَلُ إلى غيرِها — ويُرفَضُ **قبلَ**
    // التفويض (‏L2، `WL-686`): لا خصمَ حصّةٍ، ولا قرارَ سياسةٍ، ولا حدثَ خروجٍ، ولا نقل.
    const elsewhere = egressBindingFor({
      caFile: TRUSTED.caFile,
      uri: `https://127.0.0.1:${server.port}/other`,
    });
    await assert.rejects(
      httpsExecutor(options(server.port, { egress: elsewhere.binding }))(CALL),
      (
        /** @type {Error & { code?: string, detail?: Record<string, unknown>, message: string }} */ error,
      ) =>
        error.code === ADAPTER_ERRORS.EGRESS_DESTINATION_MISMATCH &&
        error.detail?.['destination'] === TEST_EGRESS_DESTINATION &&
        !error.message.includes(SECRET),
    );
    assert.equal(elsewhere.debits.length, 0, 'لا خصمَ من الحصّةِ لخروجٍ لن يقع');
    assert.equal(elsewhere.transported.length, 0, 'لا نقل');
    assert.ok(
      !elsewhere.log.events.some(
        (event) => event.type.startsWith('egress.') || event.type.startsWith('policy.quota.'),
      ),
      'لا تفويضَ ولا خصمَ قبلَ رفضِ المخالفة',
    );
    assert.equal(server.calls.length, 0, 'المزوِّدُ لم يرَ نداءً واحداً');
  } finally {
    await server.close();
  }
});

test('ناقلُ الخروجِ لا ينقلُ بلا تعمية ولا بترويسةٍ محقونة', async () => {
  const transport = createHttpsEgressTransport();
  await assert.rejects(
    transport({
      destination: { id: 'd', uri: 'http://127.0.0.1:1/x', purpose: 'p' },
      bytes: 1,
      payload: 'x',
    }),
    withCode(EGRESS_HTTPS_ERRORS.INSECURE),
  );
  await assert.rejects(
    transport({
      destination: { id: 'd', uri: 'https://127.0.0.1:1/x', purpose: 'p' },
      bytes: 1,
      payload: 'x',
      envelope: { headers: { 'x-a': 'b\r\nx-injected: 1' } },
    }),
    withCode(EGRESS_HTTPS_ERRORS.ENVELOPE_INVALID),
  );
  // والناقلُ دفاعٌ ثانٍ: لو تُخطِّيَ فحصُ المُوائمِ فإنّه لا ينقلُ إلى غيرِ العنوانِ المسجَّل.
  await assert.rejects(
    transport({
      destination: { id: 'd', uri: 'https://127.0.0.1:1/x', purpose: 'p' },
      bytes: 1,
      payload: 'x',
      envelope: { expectedUri: 'https://127.0.0.1:1/other' },
    }),
    withCode(EGRESS_HTTPS_ERRORS.DESTINATION_MISMATCH),
  );
  assert.ok(EgressGate.envelopeSizeOf({ headers: { ab: 'cd' } }) === 4);
});

/**
 * `requestFn` بديلُ اختبار: يلتقطُ خياراتِ الطلبِ ثمّ يُطلِقُ خطأً (‏أو لا شيء)، فلا شبكةَ ولا مِقبس.
 * @param {{ fail?: Error | null }} [behaviour]
 */
function capturingRequest(behaviour = {}) {
  /** @type {any[]} */
  const seen = [];
  /** @param {any} requestOptions */
  const requestFn = (requestOptions) => {
    seen.push(requestOptions);
    const call = new EventEmitter();
    return Object.assign(call, {
      end() {
        const failure = behaviour.fail;
        if (failure) setImmediate(() => call.emit('error', failure));
      },
      /** @param {Error} [error] */
      destroy(error) {
        if (error) setImmediate(() => call.emit('error', error));
      },
    });
  };
  return { seen, requestFn: /** @type {any} */ (requestFn) };
}

test('S-3: ترويسةُ `host` وما يُفسِدُ التأطيرَ أو يفتحُ نفقاً تُرفَضُ قبلَ أيِّ مِقبس، وهويّةُ TLS من الجهةِ المسجَّلة', async () => {
  const { seen, requestFn } = capturingRequest({ fail: new Error('انقطع') });
  const transport = createHttpsEgressTransport({ requestFn });
  const destination = { id: 'd', uri: 'https://provider.invalid:8443/v1/infer', purpose: 'p' };
  for (const header of [
    'host',
    'Host',
    'content-length',
    'Transfer-Encoding',
    'connection',
    'upgrade',
    'te',
    'proxy-authorization',
    'Proxy-Connection',
  ]) {
    await assert.rejects(
      transport({
        destination,
        bytes: 1,
        payload: 'x',
        envelope: { headers: { [header]: 'tenant-b.example' } },
      }),
      withCode(EGRESS_HTTPS_ERRORS.HEADER_FORBIDDEN),
      header,
    );
  }
  assert.equal(seen.length, 0, 'لا طلبَ بترويسةٍ محظورة');

  // ضابط: ظرفٌ سليمٌ يصلُ إلى `requestFn` بهويّةِ TLS والمضيفِ من العنوانِ المسجَّلِ صراحةً.
  await assert.rejects(
    transport({ destination, bytes: 1, payload: 'x', envelope: { headers: { 'x-a': 'b' } } }),
    withCode(EGRESS_HTTPS_ERRORS.REQUEST_FAILED),
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].servername, 'provider.invalid', 'SNI من المضيفِ المسجَّل');
  assert.equal(
    seen[0].headers.host,
    'provider.invalid:8443',
    'المضيفُ المطلوبُ من العنوانِ المسجَّل',
  );
  assert.equal(seen[0].rejectUnauthorized, true);
  // التحقّقُ من الشهادةِ مربوطٌ بالمضيفِ المسجَّلِ أيّاً كان ما يُمرِّرُه Node.
  const fronted = { subject: { CN: 'tenant-b.example' }, subjectaltname: 'DNS:tenant-b.example' };
  assert.ok(seen[0].checkServerIdentity('tenant-b.example', fronted) instanceof Error);
  const genuine = { subject: { CN: 'provider.invalid' }, subjectaltname: 'DNS:provider.invalid' };
  assert.equal(seen[0].checkServerIdentity('tenant-b.example', genuine), undefined);
});

test('S-3: على مِقبسٍ حقيقيٍّ يرى المزوِّدُ المضيفَ المسجَّلَ لا غيرَه', async () => {
  /** @type {Array<string | undefined>} */
  const hosts = [];
  const server = createServer(
    { cert: fs.readFileSync(TRUSTED.certFile), key: fs.readFileSync(TRUSTED.keyFile) },
    (request, response) => {
      hosts.push(request.headers.host);
      request.resume();
      request.on('end', () => response.end('{}'));
    },
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    const transport = createHttpsEgressTransport();
    const result = await transport({
      destination: {
        id: 'd',
        uri: `https://127.0.0.1:${port}/v1`,
        purpose: 'p',
        caFile: TRUSTED.caFile,
      },
      bytes: 1,
      payload: 'x',
      envelope: { headers: { 'x-a': 'b' } },
    });
    assert.equal(/** @type {any} */ (result).status, 200);
    assert.deepEqual(hosts, [`127.0.0.1:${port}`]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

test('S-4: مزوِّدٌ صامتٌ ونداءٌ بلا إشارةٍ: مُهلةُ الناقلِ تقطعُه بخطأٍ مُسمّى', async () => {
  const server = createServer(
    { cert: fs.readFileSync(TRUSTED.certFile), key: fs.readFileSync(TRUSTED.keyFile) },
    () => {}, // لا ردَّ أبداً
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    assert.equal(EGRESS_HTTPS_DEFAULT_TIMEOUT_MS > 0, true, 'مُهلةٌ افتراضيّةٌ موجودة');
    assert.throws(
      () => createHttpsEgressTransport({ timeoutMs: 0 }),
      withCode(EGRESS_HTTPS_ERRORS.ENVELOPE_INVALID),
    );
    const transport = createHttpsEgressTransport({ timeoutMs: 300 });
    const started = Date.now();
    await assert.rejects(
      transport({
        destination: {
          id: 'd',
          uri: `https://127.0.0.1:${port}/v1`,
          purpose: 'p',
          caFile: TRUSTED.caFile,
        },
        bytes: 1,
        payload: 'x',
      }),
      withCode(EGRESS_HTTPS_ERRORS.TIMEOUT),
    );
    assert.ok(Date.now() - started < 4_000, 'قُطِعَ بالمُهلةِ لا بإغلاقِ الخادم');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

test('S-5: جذرُ الثقةِ من سجلِّ الجهةِ لا من الظرف: مُنادٍ يُعلِنُ جهةَ إصدارٍ أخرى يُرفَض', async () => {
  const OTHER = issueMaterial(TMP, 'other');
  const { seen, requestFn } = capturingRequest({ fail: new Error('انقطع') });
  const transport = createHttpsEgressTransport({ requestFn });
  const destination = {
    id: 'd',
    uri: 'https://provider.invalid/v1',
    purpose: 'p',
    caFile: TRUSTED.caFile,
  };
  await assert.rejects(
    transport({ destination, bytes: 1, payload: 'x', envelope: { caFile: OTHER.caFile } }),
    withCode(EGRESS_HTTPS_ERRORS.TRUST_MISMATCH),
  );
  await assert.rejects(
    transport({
      destination: { id: 'd', uri: 'https://provider.invalid/v1', purpose: 'p' },
      bytes: 1,
      payload: 'x',
      envelope: { caFile: OTHER.caFile },
    }),
    withCode(EGRESS_HTTPS_ERRORS.TRUST_MISMATCH),
    'جهةٌ بلا جذرٍ مربوطٍ لا تقبلُ جذراً من المُنادي',
  );
  assert.equal(seen.length, 0, 'لا طلبَ بجذرِ ثقةٍ يختارُه المُنادي');
  // ضابط: بلا `caFile` في الظرفِ يُؤخَذُ جذرُ الجهةِ المسجَّلة.
  await assert.rejects(
    transport({ destination, bytes: 1, payload: 'x' }),
    withCode(EGRESS_HTTPS_ERRORS.REQUEST_FAILED),
  );
  assert.equal(seen.length, 1);
  assert.equal(String(seen[0].ca), fs.readFileSync(TRUSTED.caFile, 'utf8'));
});

test('S-5: إعلانٌ بجذرِ ثقةٍ غيرِ المربوطِ بالجهةِ يُرفَضُ قبلَ التفويض: لا خصمَ ولا نقل', async () => {
  const OTHER = issueMaterial(TMP, 'other-ca');
  const egress = egressBindingFor({
    caFile: TRUSTED.caFile,
    uri: 'https://127.0.0.1:8443/v1/infer',
  });
  const execute = httpsExecutor(
    options(8443, {
      egress: egress.binding,
      env: { ...process.env, [KEY_ENV]: SECRET, [CA_ENV]: OTHER.caFile },
    }),
  );
  await assert.rejects(
    execute(CALL),
    (/** @type {Error & { code?: string, detail?: Record<string, unknown> }} */ error) =>
      error.code === ADAPTER_ERRORS.EGRESS_DESTINATION_MISMATCH &&
      error.detail?.['field'] === 'caFile',
  );
  assert.equal(egress.debits.length, 0, 'لا خصمَ حصّة');
  assert.equal(egress.transported.length, 0, 'لا نقل');
  assert.equal(egress.log.events.length, 0, 'ولا قرارَ ولا حدثَ خروج');
});

test('S-6: خطأُ الناقلِ يحملُ المفتاحَ فيُحجَبُ قبلَ `egress.refused` وقبلَ المُنادي', async () => {
  const { requestFn } = capturingRequest({
    fail: new Error(`socket hang up; authorization: Bearer ${SECRET}; raw ${SECRET}`),
  });
  const uri = 'https://127.0.0.1:8443/v1/infer';
  const egress = egressBindingFor({
    caFile: TRUSTED.caFile,
    uri,
    transport: createHttpsEgressTransport({ requestFn }),
  });
  const execute = httpsExecutor({
    ...options(8443, { egress: egress.binding }),
  });
  await assert.rejects(
    execute(CALL),
    (/** @type {Error & { code?: string }} */ error) =>
      error.code === ADAPTER_ERRORS.TRANSPORT_FAILED &&
      error.message.includes(EGRESS_HTTPS_ERRORS.REQUEST_FAILED) &&
      !error.message.includes(SECRET),
  );
  assert.equal(egress.transported.length, 1, 'وصلَ الناقل');
  const refused = egress.log.events.filter((event) => event.type === 'egress.refused');
  assert.ok(refused.length >= 1, 'الفشلُ مسجَّل');
  assert.ok(!JSON.stringify(egress.log.events).includes(SECRET), 'لا مفتاحَ في سجلِّ الخروج');
  assert.ok(JSON.stringify(refused).includes('[محجوب]'), 'الحجبُ ظاهرٌ لا صامت');
});

test('S-3/S-7: الإعلانُ يرفضُ ترويسةً ثابتةً محظورة، والمفتاحُ بمحرفٍ خارجَ ASCII المرئيِّ لا يُرسَل', async () => {
  const egress = egressBindingFor({
    caFile: TRUSTED.caFile,
    uri: 'https://127.0.0.1:8443/v1/infer',
  });
  // كلُّ ما يرفضُه الناقلُ يرفضُه الإعلانُ مبكّراً — القائمتان متطابقتان بالقياسِ لا بالادّعاء.
  for (const header of [...EGRESS_HTTPS_FORBIDDEN_HEADERS, 'Host', 'proxy-authorization']) {
    assert.throws(
      () =>
        createHttpsAdapter(options(8443, { egress: egress.binding, headers: { [header]: 'x' } })),
      withCode(ADAPTER_ERRORS.DECLARATION_INVALID),
      header,
    );
  }
  for (const bad of ['sk-test 0123456789', 'sk-test-01234\r\nx-injected: 1', 'sk-test-مفتاح']) {
    const execute = httpsExecutor(
      options(8443, {
        egress: egress.binding,
        env: { ...process.env, [KEY_ENV]: bad, [CA_ENV]: TRUSTED.caFile },
      }),
    );
    await assert.rejects(
      execute(CALL),
      (/** @type {Error & { code?: string }} */ error) =>
        error.code === ADAPTER_ERRORS.KEY_INVALID && !error.message.includes(bad),
    );
  }
  assert.equal(egress.transported.length, 0, 'لا نقلَ بمفتاحٍ معيب');
  assert.equal(egress.debits.length, 0, 'ولا خصمَ حصّة');
});

// ── البنيويّ: لا طريقَ إلى الشبكةِ من `src/inference` إلا عبرَ البوابة ──

/** @param {string} source */
function codeOf(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1');
}

/** @param {string} dir @returns {string[]} */
function modulesUnder(dir) {
  /** @type {string[]} */
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...modulesUnder(full));
    else if (/\.m[jt]s$/u.test(entry.name)) found.push(full);
  }
  return found;
}

const NETWORK_SPECIFIER = /^(?:node:)?(?:https?|http2|net|tls|dgram)$|^undici$/u;
const IMPORT_SPECIFIER =
  /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/gu;

test('بنيويّاً: إغلاقُ استيراداتِ `src/inference` كلُّه بلا وحدةِ شبكةٍ ولا `fetch`', () => {
  const queue = modulesUnder(path.join(ROOT, 'src', 'inference'));
  assert.ok(queue.length > 0);
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const violations = [];
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    const code = codeOf(fs.readFileSync(file, 'utf8'));
    const relative = path.relative(ROOT, file);
    for (const match of code.matchAll(IMPORT_SPECIFIER)) {
      const spec = match[1] ?? match[2] ?? match[3] ?? '';
      if (NETWORK_SPECIFIER.test(spec)) violations.push(`${relative} يستوردُ ${spec}`);
      if (!spec.startsWith('.')) continue;
      let resolved = path.resolve(path.dirname(file), spec);
      if (!fs.existsSync(resolved) && resolved.endsWith('.mjs')) {
        resolved = resolved.replace(/\.mjs$/u, '.mts');
      }
      assert.ok(fs.existsSync(resolved), `استيرادٌ محلّيٌّ غيرُ محسومٍ في ${relative}: ${spec}`);
      if (path.relative(ROOT, resolved) === path.join('src', 'egress', 'https-transport.mjs')) {
        violations.push(`${relative} يستوردُ ناقلَ الخروجِ مباشرةً`);
      }
      queue.push(resolved);
    }
    if (/\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/u.test(code)) {
      violations.push(`${relative} ينادي الشبكةَ مباشرةً`);
    }
  }
  assert.deepEqual(violations, [], 'لا طريقَ إلى الشبكةِ من الاستدلالِ إلا بوابةُ الخروج');
  assert.ok(
    seen.has(path.join(ROOT, 'src', 'egress', 'egress-gate.mjs')),
    'المُوائمُ يبلغُ بوابةَ الخروجِ في إغلاقِ استيراداتِه',
  );
  const adapter = codeOf(
    fs.readFileSync(path.join(ROOT, 'src/inference/adapters/https.mjs'), 'utf8'),
  );
  assert.ok(adapter.includes('egress.gate.send('), 'نداءُ المزوِّدِ هو `EgressGate.send`');
  assert.ok(
    adapter.includes('EgressGate.isGenuine('),
    'البوابةُ تُقاسُ بعلامتِها الخاصّةِ لا بشكلِها',
  );
});
