// @ts-nocheck
// WL-668 — `LIVE-79`: بابُ الإنتاج. يُقلِعُ **النظامَ الإنتاجيَّ نفسَه** (‏`createProductionSystem`)
// بتوكنٍ محقونٍ (‏تجهيزُ `wl-665-agent-registry-restart.test.mjs`) ثمّ يفتحُ البابَ عليه، ويقيسُ:
//
//   ① قراءةُ مشهدٍ عبرَ TLS بشهادةِ عميلٍ وإثباتِ حيازة — والمشهدُ من سجلِّ الوكلاءِ **الإنتاجيِّ** نفسِه.
//   ② بلا شهادةِ عميلٍ تُرفَضُ المصافحةُ قبلَ أيِّ HTTP.
//   ③ بلا مادّةِ TLS / بلا جهةِ إصدارٍ / بلا عنوانٍ / بلا منفذٍ / بلا مصدرِ مشاهد ⇒ فشلٌ مغلقٌ برمزٍ، ولا منفذَ.
//   ④ مغلقٌ بالافتراض، ووضعٌ مجهولٌ يُرفَض.
//   ⑤ مفتاحٌ خاصٌّ في موضعِ العامِّ يُرفَض؛ وإعادةُ التشغيلِ لا تُكرِّرُ تسجيلَ المستهلِك.
//   ⑥ طفرةٌ تُسقِطُ التركيبَ (‏مشهدُ `agents` من غيرِ السجلِّ الإنتاجيِّ) تُفشِلُ ①.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign as softwareSign,
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { issueMaterial } from '../helpers/tls-material.mjs';
import { createProductionSystem } from '../../src/production/entrypoint.mjs';
import { InMemoryFreshnessSocket, fingerprint } from '../../src/root-of-trust/index.mjs';
import { registerTestKing, royalKeyEnv } from '../helpers/royal-halt-command.mjs';
import { createMemoryRepositories } from '../../src/persistence/composition.mjs';
import { createPoPClient } from '../../src/api/pop-client.mjs';
import { WIRE_HEADERS } from '../../src/transport/wire-headers.mjs';
import {
  PRODUCTION_DOOR_ERRORS,
  openProductionDoor,
  productionDoorMode,
  resolveDoorRepositories,
} from '../../src/door/production-door.mjs';

const ROYAL_KEY = royalKeyEnv();

class TestFreshnessSocket {
  constructor(initial = 0n, anchorPrefix = 'test') {
    this.inner = new InMemoryFreshnessSocket(initial, anchorPrefix);
  }
  read() {
    return this.inner.read();
  }
  bump() {
    return this.inner.bump();
  }
  advance() {
    return this.inner.advance();
  }
  failNext() {
    return this.inner.failNext();
  }
}

function stableToken(king, aeadKey, ledgerPair) {
  const aad = Buffer.from('xuux-event');
  const ed = new Map([
    ['06', king],
    ['07', ledgerPair],
  ]);
  return {
    describe: () => ({ kind: 'pkcs11-hsm', canExport: false, tokenSerial: 'DEADBEEFCAFE0001' }),
    getAeadKey: async (keyId) => {
      if (keyId !== '05') throw new Error('KEY_NOT_FOUND');
      return {
        keyId,
        encrypt: async (plaintext) => {
          const iv = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', aeadKey, iv);
          cipher.setAAD(aad);
          return {
            ciphertext: Buffer.concat([cipher.update(plaintext), cipher.final()]),
            iv,
            tag: cipher.getAuthTag(),
          };
        },
        decrypt: async (ciphertext, iv, tag) => {
          const decipher = createDecipheriv('aes-256-gcm', aeadKey, iv);
          decipher.setAAD(aad);
          decipher.setAuthTag(tag);
          return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        },
      };
    },
    getSigningKey: async (keyId) => {
      const pair = ed.get(keyId);
      if (!pair) throw new Error('KEY_NOT_FOUND');
      return {
        keyId,
        sign: async (message) => softwareSign(null, message, pair.privateKey),
        exportPublicPem: async () => pair.publicKey.export({ type: 'spki', format: 'pem' }),
      };
    },
  };
}

function rig() {
  const k = {
    king: registerTestKing(generateKeyPairSync('ed25519')),
    aeadKey: randomBytes(32),
    ledgerPair: registerTestKing(generateKeyPairSync('ed25519')),
  };
  const env = {
    NODE_ENV: 'production',
    STATE_ENV: 'production',
    XUUX_ROOT_OF_TRUST_MODE: 'hsm',
    XUUX_PKCS11_MODULE: '/usr/lib/softhsm/libsofthsm2.so',
    XUUX_PKCS11_TOKEN: 'xuux-test',
    XUUX_PKCS11_TOKEN_SERIAL: 'DEADBEEFCAFE0001',
    XUUX_PKCS11_MODULE_SHA256: 'f'.repeat(64),
    XUUX_PKCS11_PIN: 'unused-by-injected-source',
    XUUX_KING_ID: 'king:' + fingerprint(k.king.publicKey).slice(0, 24),
    ...ROYAL_KEY.env,
    XUUX_ROOT_OF_TRUST_PROVISION: '1',
  };
  const testClock = {
    now: () => Date.now(),
    assertTrusted: () => undefined,
    attestation: () => ({
      atMs: Date.now(),
      radiusMs: 1000,
      ageMs: 0,
      sources: ['ci-test'],
      localSkewMs: 0,
    }),
  };
  const socket = new TestFreshnessSocket(0n, 'wl668');
  const boot = (root) =>
    createProductionSystem(
      env,
      { root, freshnessSocket: socket, clock: testClock },
      {
        openSource: async () => ({
          source: stableToken(k.king, k.aeadKey, k.ledgerPair),
          close: async () => undefined,
        }),
      },
    );
  return { boot };
}

/** شهادةُ عميلٍ موقَّعةٌ من جهةِ الإصدارِ نفسِها (‏`issueMaterial` يتركُ مفتاحَها في `${name}-ca.key`). */
function issueClient(dir, name, caName = name) {
  const key = join(dir, `${name}-client.key`);
  const csr = join(dir, `${name}-client.csr`);
  const cert = join(dir, `${name}-client.crt`);
  const ext = join(dir, `${name}-client.ext`);
  fs.writeFileSync(ext, 'extendedKeyUsage=clientAuth\n');
  const openssl = (args) => execFileSync('openssl', args, { stdio: 'pipe' });
  openssl([
    'req',
    '-new',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    key,
    '-out',
    csr,
    '-subj',
    `/CN=${name}-client`,
  ]);
  openssl([
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    join(dir, `${caName}-ca.crt`),
    '-CAkey',
    join(dir, `${caName}-ca.key`),
    '-out',
    cert,
    '-days',
    '1',
    '-extfile',
    ext,
  ]);
  return { key, cert };
}

function writeConsumerKeys(dir) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicFile = join(dir, 'reader-public.pem');
  const privateFile = join(dir, 'reader-private.pem');
  fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });
  return { publicFile, privateFile };
}

/** طلبُ HTTPS بمادّةِ عميلٍ اختياريّة — يُعيدُ `{ status, body }` أو يرفعُ خطأَ المصافحة. */
function request(door, material, { method, path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: door.port,
        method,
        path,
        ca: fs.readFileSync(material.caFile),
        ...(material.client === undefined
          ? {}
          : {
              cert: fs.readFileSync(material.client.cert),
              key: fs.readFileSync(material.client.key),
            }),
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        agent: false,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
          resolve({
            status: res.statusCode,
            body: parsed,
            transport: res.headers['x-state-transport'],
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

/** قراءةٌ كاملةٌ: فتحُ جلسةٍ موقَّعةٍ ثمّ نداءٌ موقَّعٌ — كما يفعلُ `clients/state-reader`. */
async function readAgents(door, material, actorId, privateKeyFile) {
  const pop = createPoPClient({ privateKey: createPrivateKey(fs.readFileSync(privateKeyFile)) });
  const open = pop.signOpen(actorId);
  const opened = await request(door, material, {
    method: 'POST',
    path: '/state/session',
    body: {
      actorId,
      pop: { signature: open.popSignature, timestamp: open.popTimestamp, nonce: open.popNonce },
    },
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const route = {
    method: 'GET',
    path: '/state/agents',
    action: 'read-registry',
    resource: 'registry:agents',
  };
  const proof = pop.signCall({ route, sessionId: opened.body.sessionId, params: {} });
  return request(door, material, {
    method: 'GET',
    path: '/state/agents',
    headers: {
      [WIRE_HEADERS.authorization]: `Bearer ${opened.body.token}`,
      [WIRE_HEADERS.popSignature]: proof.signature ?? proof.popSignature,
      [WIRE_HEADERS.popTimestamp]: proof.timestamp ?? proof.popTimestamp,
      [WIRE_HEADERS.popNonce]: proof.nonce ?? proof.popNonce,
    },
  });
}

function workspace() {
  const dir = registerTmpRoot(mkdtempSync(join(tmpdir(), 'xuux-wl668-')));
  const tls = issueMaterial(dir, 'door');
  const client = issueClient(dir, 'door');
  const keys = writeConsumerKeys(dir);
  const enrollmentFile = join(dir, 'enrollment.json');
  const env = {
    XUUX_PRODUCTION_DOOR: 'mutual-tls',
    XUUX_PRODUCTION_DOOR_HOST: '127.0.0.1',
    STATE_API_PORT: '0',
    STATE_TLS_CERT_FILE: tls.certFile,
    STATE_TLS_KEY_FILE: tls.keyFile,
    STATE_TLS_CA_FILE: tls.caFile,
    STATE_READER_PUBLIC_KEY_FILE: keys.publicFile,
    STATE_READER_ENROLLMENT_FILE: enrollmentFile,
  };
  return { dir, tls, client, keys, enrollmentFile, env };
}

/** يُقلِعُ النظامَ الإنتاجيَّ على جذرٍ واحدٍ مرّاتٍ متتالية. */
async function withSystem(steps) {
  const root = registerTmpRoot(mkdtempSync(join(tmpdir(), 'xuux-wl668-root-')));
  const { boot } = rig();
  try {
    for (const step of steps) {
      const system = await boot(root);
      try {
        await step(system);
      } finally {
        await system.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** هل في المنفذِ مُنصِت؟ (‏لإثباتِ أنّ الفشلَ المغلقَ لم يتركْ باباً نصفَ مفتوح.) */
function listening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
}

async function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe('WL-668 — LIVE-79: بابُ الإنتاجِ على النظامِ الإنتاجيِّ المُقلَع', () => {
  test('① يقرأُ مشهدَ الوكلاءِ عبرَ TLS بشهادةِ عميلٍ — والمشهدُ من السجلِّ الإنتاجيِّ نفسِه', async () => {
    const ws = workspace();
    await withSystem([
      async (system) => {
        const marker = await system.chain.registry.register({
          name: 'wl668-marker',
          role: 'role:king',
        });
        const door = await openProductionDoor({
          system,
          env: ws.env,
          repositories: createMemoryRepositories(),
        });
        try {
          assert.notEqual(door, null);
          const enrollment = JSON.parse(fs.readFileSync(ws.enrollmentFile, 'utf8'));
          assert.equal(enrollment.doorOrigin, `https://127.0.0.1:${door.port}`);
          assert.match(enrollment.actorId, /^agent:/u);
          assert.equal(fs.readFileSync(ws.enrollmentFile, 'utf8').includes('PRIVATE KEY'), false);
          const read = await readAgents(
            door,
            { caFile: ws.tls.caFile, client: ws.client },
            enrollment.actorId,
            ws.keys.privateFile,
          );
          assert.equal(read.status, 200, JSON.stringify(read.body));
          assert.equal(read.transport, 'tls; terminated-here');
          const text = JSON.stringify(read.body.data);
          // ⑥ الطفرة: لو رُكِّبَ مشهدُ `agents` من مستودعٍ غيرِ السجلِّ الإنتاجيِّ لغابَ هذا الوكيل.
          assert.ok(
            text.includes(marker.id),
            `مشهدُ الوكلاءِ لا يحملُ وكيلَ السجلِّ الإنتاجيّ: ${text}`,
          );
          assert.ok(text.includes(enrollment.actorId));
        } finally {
          await door?.close();
        }
      },
    ]);
  });

  test('② بلا شهادةِ عميلٍ تُرفَضُ المصافحةُ قبلَ أيِّ HTTP، وبشهادةٍ من جهةٍ أخرى كذلك', async () => {
    const ws = workspace();
    issueMaterial(ws.dir, 'rogue');
    const rogue = issueClient(ws.dir, 'rogue');
    await withSystem([
      async (system) => {
        const door = await openProductionDoor({
          system,
          env: ws.env,
          repositories: createMemoryRepositories(),
        });
        try {
          await assert.rejects(
            request(door, { caFile: ws.tls.caFile }, { method: 'GET', path: '/state/agents' }),
            (error) => error.code !== undefined,
          );
          await assert.rejects(
            request(
              door,
              { caFile: ws.tls.caFile, client: rogue },
              { method: 'GET', path: '/state/agents' },
            ),
            (error) => error.code !== undefined,
          );
          // وبالشهادةِ الصحيحةِ بلا جلسةٍ: يصلُ HTTP ويُرَدُّ برمزٍ لا ببيانات.
          const bare = await request(
            door,
            { caFile: ws.tls.caFile, client: ws.client },
            { method: 'GET', path: '/state/agents' },
          );
          assert.notEqual(bare.status, 200);
        } finally {
          await door.close();
        }
      },
    ]);
  });

  test('③ فشلٌ مغلقٌ برمزٍ بلا مادّةٍ أو إعداد — ولا يبقى منفذٌ مفتوح', async () => {
    const ws = workspace();
    await withSystem([
      async (system) => {
        const repositories = createMemoryRepositories();
        const port = await freePort();
        const base = { ...ws.env, STATE_API_PORT: String(port) };
        const cases = [
          [{ STATE_TLS_CA_FILE: '' }, PRODUCTION_DOOR_ERRORS.CLIENT_CA_REQUIRED],
          [{ XUUX_PRODUCTION_DOOR_HOST: '' }, PRODUCTION_DOOR_ERRORS.HOST_REQUIRED],
          [{ STATE_API_PORT: '' }, PRODUCTION_DOOR_ERRORS.PORT_INVALID],
          [{ STATE_API_PORT: '70000' }, PRODUCTION_DOOR_ERRORS.PORT_INVALID],
          [{ STATE_TLS_CERT_FILE: '' }, 'TLS_CERT_MISSING'],
          [{ STATE_TLS_KEY_FILE: '' }, 'TLS_KEY_MISSING'],
        ];
        for (const [patch, code] of cases) {
          const env = { ...base, ...patch };
          for (const [k, v] of Object.entries(patch)) if (v === '') delete env[k];
          await assert.rejects(openProductionDoor({ system, env, repositories }), (error) => {
            assert.match(
              String(error.code),
              new RegExp(code, 'u'),
              `${JSON.stringify(patch)} ⇒ ${error.code}`,
            );
            return true;
          });
          assert.equal(
            await listening(port),
            false,
            `منفذٌ بقيَ مفتوحاً بعدَ ${JSON.stringify(patch)}`,
          );
        }
        // بلا مستودعاتٍ مُحقَنةٍ ولا مصدرٍ مُعلَن ⇒ لا سقوطَ إلى ذاكرةٍ فارغة.
        await assert.rejects(openProductionDoor({ system, env: base }), {
          code: PRODUCTION_DOOR_ERRORS.REPOSITORIES_REQUIRED,
        });
        assert.equal(await listening(port), false);
      },
    ]);
  });

  test('③ب لا بابَ بلا نظامٍ إنتاجيٍّ مُقلَع', async () => {
    const ws = workspace();
    await assert.rejects(
      openProductionDoor({ system: null, env: ws.env, repositories: createMemoryRepositories() }),
      { code: PRODUCTION_DOOR_ERRORS.SYSTEM_REQUIRED },
    );
  });

  test('④ مغلقٌ بالافتراض، ووضعٌ مجهولٌ يُرفَضُ لا يُخمَّن', async () => {
    assert.equal(productionDoorMode({}), 'closed');
    assert.equal(productionDoorMode({ XUUX_PRODUCTION_DOOR: '  ' }), 'closed');
    assert.equal(productionDoorMode({ XUUX_PRODUCTION_DOOR: 'mutual-tls' }), 'mutual-tls');
    for (const bad of ['tls', 'plaintext', 'on', '1', 'MUTUAL-TLS']) {
      assert.throws(() => productionDoorMode({ XUUX_PRODUCTION_DOOR: bad }), {
        code: PRODUCTION_DOOR_ERRORS.MODE_UNSUPPORTED,
      });
    }
    // مغلقٌ ⇒ `null` حتى بلا نظام: سلوكُ ما قبلَ البابِ حرفيّاً.
    assert.equal(await openProductionDoor({ system: null, env: {} }), null);
  });

  test('④ب مصدرُ المشاهدِ مُعلَنٌ أو مرفوض', () => {
    assert.throws(() => resolveDoorRepositories({}), {
      code: PRODUCTION_DOOR_ERRORS.REPOSITORIES_REQUIRED,
    });
    assert.throws(() => resolveDoorRepositories({ XUUX_DOOR_REPOSITORIES: 'memory' }), {
      code: PRODUCTION_DOOR_ERRORS.REPOSITORIES_UNSUPPORTED,
    });
    let created = 0;
    const resolved = resolveDoorRepositories(
      { XUUX_DOOR_REPOSITORIES: 'postgres' },
      {
        createPool: () => {
          created += 1;
          return { query: async () => ({ rows: [] }), end: async () => undefined };
        },
      },
    );
    assert.equal(created, 1);
    assert.equal(typeof resolved.repositories, 'object');
    assert.match(resolved.source, /postgres/u);
  });

  test('⑤ مفتاحٌ خاصٌّ في موضعِ العامِّ يُرفَض، ولا منفذَ يبقى', async () => {
    const ws = workspace();
    const port = await freePort();
    await withSystem([
      async (system) => {
        await assert.rejects(
          openProductionDoor({
            system,
            env: {
              ...ws.env,
              STATE_API_PORT: String(port),
              STATE_READER_PUBLIC_KEY_FILE: ws.keys.privateFile,
            },
            repositories: createMemoryRepositories(),
          }),
          { code: PRODUCTION_DOOR_ERRORS.CONSUMER_KEY_PRIVATE },
        );
        assert.equal(await listening(port), false);
        await assert.rejects(
          openProductionDoor({
            system,
            env: { ...ws.env, STATE_READER_PUBLIC_KEY_FILE: join(ws.dir, 'missing.pem') },
            repositories: createMemoryRepositories(),
          }),
          { code: PRODUCTION_DOOR_ERRORS.CONSUMER_KEY_UNREADABLE },
        );
      },
    ]);
  });

  test('⑤ب إعادةُ التشغيلِ لا تُكرِّرُ تسجيلَ المستهلِك، والقراءةُ تعملُ بعدَها بالمعرِّفِ نفسِه', async () => {
    const ws = workspace();
    const seen = [];
    const step = async (system) => {
      const door = await openProductionDoor({
        system,
        env: ws.env,
        repositories: createMemoryRepositories(),
      });
      try {
        seen.push(door.enrolled[0]);
        const enrollment = JSON.parse(fs.readFileSync(ws.enrollmentFile, 'utf8'));
        const read = await readAgents(
          door,
          { caFile: ws.tls.caFile, client: ws.client },
          enrollment.actorId,
          ws.keys.privateFile,
        );
        assert.equal(read.status, 200, JSON.stringify(read.body));
        const readers = (await system.chain.registry.list('active')).filter(
          (a) => a.name === 'state-reader',
        );
        assert.equal(readers.length, 1, 'المستهلِكُ تكرَّرَ في السجلِّ الدائم');
      } finally {
        await door.close();
      }
    };
    await withSystem([step, step]);
    assert.equal(seen[0].reused, false);
    assert.equal(seen[1].reused, true);
    assert.equal(seen[0].actorId, seen[1].actorId);
  });
  // WL-673 — وصلُ الديوانِ بطبقةِ الباب (‏فرقٌ محميٌّ مقترَح؛ يُختبَرُ هنا قبلَ إذنِ المالك).
  test('⑦ مشاهدُ الديوانِ تصلُ طبقةَ البابِ وهو مفتوح، وتعودُ إلى الرفضِ المغلقِ بعدَ إغلاقِه، وكلُّ فتحٍ يَصِلُ من جديد', async () => {
    const ws = workspace();
    const steps = [];
    for (let round = 0; round < 2; round += 1) {
      steps.push(async (system) => {
        const view = () => system.royalConsole.view({ view: 'view:agents' });
        // قبلَ الباب: لا طبقةَ ⇒ الرفضُ المغلقُ نفسُه الذي كان دائماً.
        await assert.rejects(view(), (error) => error.code === 'CONSOLE_GATEWAY_REQUIRED');
        const door = await openProductionDoor({
          system,
          env: ws.env,
          repositories: createMemoryRepositories(),
        });
        try {
          // البابُ مفتوح: الطلبُ بلا رمزِ جلسةٍ **يصلُ** الطبقةَ فتردُّه هي برمزِها — لا «لا طبقة».
          // (‏الطفرة: لو لم يَصِلِ البابُ الديوانَ لبقيَ الرمزُ `CONSOLE_GATEWAY_REQUIRED`.)
          await assert.rejects(view(), (error) => {
            assert.equal(error.code, 'CONSOLE_VIEW_REFUSED', String(error.message));
            assert.equal(error.detail.route, 'state.agents.list');
            assert.equal(typeof error.detail.gatewayCode, 'string');
            assert.notEqual(error.detail.gatewayCode, 'CONSOLE_GATEWAY_REQUIRED');
            return true;
          });
          // ولا تُبدَّلُ طبقةٌ موصولة: من ملكَ مرجعاً إلى الديوانِ لا يضعُ طبقةً مزوَّرةً مكانَها.
          assert.throws(
            () => system.royalConsole.attachGateway({ call: async () => ({ data: 'forged' }) }),
            (error) => error.code === 'CONSOLE_GATEWAY_ATTACHED',
          );
        } finally {
          await door?.close();
        }
        // بعدَ الإغلاق: الفكُّ أعادَ الرفضَ المغلق، فلا يقرأُ الديوانُ من طبقةِ بابٍ مُغلَق.
        await assert.rejects(view(), (error) => error.code === 'CONSOLE_GATEWAY_REQUIRED');
      });
    }
    await withSystem(steps);
  });

  test('⑦ب وصلُ الديوانِ نفسُه: شكلُ الطبقةِ مفروض، والفكُّ القديمُ لا يفكُّ وصلاً أحدث', async () => {
    await withSystem([
      async (system) => {
        const rc = system.royalConsole;
        for (const bad of [null, undefined, {}, { call: 'x' }, 7]) {
          assert.throws(
            () => rc.attachGateway(bad),
            (error) => error.code === 'CONSOLE_GATEWAY_REQUIRED',
            String(bad),
          );
        }
        const calls = [];
        const fake = (tag) => ({
          call: async (req) => {
            calls.push([tag, req.route]);
            return { route: req.route, policyId: null, session: tag, data: tag };
          },
        });
        const detachA = rc.attachGateway(fake('A'));
        const a = await rc.view({ view: 'view:agents' });
        assert.equal(a.data, 'A');
        detachA();
        const detachB = rc.attachGateway(fake('B'));
        detachA(); // فكٌّ قديمٌ مُكرَّر ⇒ بلا أثرٍ على الوصلِ الأحدث.
        const b = await rc.view({ view: 'view:agents' });
        assert.equal(b.data, 'B');
        detachB();
        await assert.rejects(
          rc.view({ view: 'view:agents' }),
          (error) => error.code === 'CONSOLE_GATEWAY_REQUIRED',
        );
        assert.deepEqual(calls, [
          ['A', 'state.agents.list'],
          ['B', 'state.agents.list'],
        ]);
      },
    ]);
  });
});
