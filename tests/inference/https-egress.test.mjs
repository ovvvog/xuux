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
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { EGRESS_ERRORS, EgressGate } from '../../src/egress/egress-gate.mjs';
import {
  createHttpsEgressTransport,
  EGRESS_HTTPS_ERRORS,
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
  const { gate } = egressBindingFor({ uri: 'https://127.0.0.1:443/v1/infer' });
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

test('النداءُ يمرُّ بالبوابة: ناقلُها ينقلُ إلى العنوانِ المسجَّل، ويُقيَّدُ الخروجُ بلا مفتاح', async () => {
  const server = await provider();
  try {
    const uri = `https://127.0.0.1:${server.port}/v1/infer`;
    const egress = egressBindingFor({ uri });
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
        egressBindingFor({ uri, registered: false }),
        EGRESS_ERRORS.DESTINATION_UNKNOWN,
      ],
      [
        'مسجَّلةٌ بلا سياسةٍ تأذنُ بها',
        egressBindingFor({ uri, destination: 'adapter:unapproved-provider' }),
        EGRESS_ERRORS.NOT_AUTHORIZED,
      ],
      [
        'فاعلٌ غيرُ مأذونٍ بالخروج',
        egressBindingFor({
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
    const elsewhere = egressBindingFor({ uri: `https://127.0.0.1:${server.port}/other` });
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
  assert.ok(adapter.includes('instanceof EgressGate'), 'البوابةُ تُقاسُ بنوعِها لا بشكلِها');
});
