// @ts-nocheck
// WL-665 — `LIVE-26`: سجلُّ الوكلاءِ في النظامِ الإنتاجيِّ المُقلَعِ يدومُ عبرَ إعادةِ التشغيل،
// يُعادُ من السجلِّ المختومِ (‏`agentsFromSealedLog`) قبلَ أيِّ طلب. قبلَه كانَ مستودعاً في
// الذاكرةِ فيُرَدُّ كلُّ وكيلٍ سابقٍ `IDENTITY_UNKNOWN` (‏مقيسٌ في `WL-305`).
//
// (‏التجهيزُ منسوخٌ من `wl-305-quarantine-restart.test.mjs` كي يبقى الملفُّ قائماً بنفسِه.)

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
  sign as softwareSign,
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { createProductionSystem } from '../../src/production/entrypoint.mjs';
import { InMemoryFreshnessSocket, fingerprint } from '../../src/root-of-trust/index.mjs';
import { agentsFromSealedLog } from '../../src/root-of-trust/production-runtime.mjs';
import { registerTestKing, royalKeyEnv } from '../helpers/royal-halt-command.mjs';

/** `LIVE-24`: مفتاحٌ ملكيٌّ مستقلٌّ عن مفتاحِ المرساةِ في التوكن. */
const ROYAL_KEY = royalKeyEnv();

/** مقبسُ حداثةٍ للاختبارِ بلا علامةِ testFixture — يَلفُّ InMemoryFreshnessSocket. */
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

function fixedKeys() {
  return {
    king: registerTestKing(generateKeyPairSync('ed25519')),
    aeadKey: randomBytes(32),
    ledgerPair: registerTestKing(generateKeyPairSync('ed25519')),
  };
}

function rig({ freshnessSocket = null, keys, env: extraEnv = {} } = {}) {
  const k = keys ?? fixedKeys();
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
    ...extraEnv,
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
  const boot = (root) =>
    createProductionSystem(
      env,
      { root, freshnessSocket, clock: testClock },
      {
        openSource: async () => ({
          source: stableToken(k.king, k.aeadKey, k.ledgerPair),
          close: async () => undefined,
        }),
      },
    );
  return { boot, keys: k, env };
}

function tmpRoot() {
  return registerTmpRoot(mkdtempSync(join(tmpdir(), 'xuux-wl665-')));
}

/** @typedef {Awaited<ReturnType<typeof createProductionSystem>>} ProductionSystem */
/** @typedef {(system: ProductionSystem, shared: { id: string }) => Promise<void>} Step */

/**
 * يُقلِعُ النظامَ الإنتاجيَّ على جذرٍ واحدٍ مرّاتٍ متتالية.
 * @param {Step[]} steps
 */
async function lifecycle(steps) {
  const root = tmpRoot();
  const socket = new TestFreshnessSocket(0n, 'wl665');
  const { boot } = rig({ freshnessSocket: socket });
  const shared = { id: '' };
  try {
    for (const step of steps) {
      const system = await boot(root);
      try {
        await step(system, shared);
      } finally {
        await system.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** @type {Step} */
const registerAndQuarantine = async (system, shared) => {
  const agent = await system.chain.registry.register({
    name: 'q665',
    role: 'role:king',
    kind: 'service',
    owner: 'crown',
  });
  shared.id = agent.id;
  shared.certificate = agent.certificate;
  const before = await system.chain.identityGate.verify(agent.id);
  assert.equal(before.ok, true, before.reason);
  await system.chain.registry.transition(agent.id, 'quarantined', 'بصمةُ نموذجٍ لا تطابق');
};

describe('WL-665 — LIVE-26: سجلُّ الوكلاءِ يدومُ عبرَ إعادةِ تشغيلِ النظامِ الإنتاجيّ', () => {
  test('A1 — وكيلٌ مسجَّلٌ يبقى بهويّتِه وشهادتِه بعدَ إعادةِ التشغيل، والبوابةُ تقبلُه', async () => {
    await lifecycle([
      async (system, shared) => {
        const agent = await system.chain.registry.register({ name: 'a1', role: 'role:king' });
        shared.id = agent.id;
        shared.certificate = agent.certificate;
      },
      async (system, shared) => {
        const agent = await system.chain.registry.get(shared.id);
        assert.notEqual(agent, null, 'الوكيلُ مُحيَ بإعادةِ التشغيل');
        assert.equal(agent.name, 'a1');
        assert.equal(agent.role, 'role:king');
        assert.equal(agent.state, 'active');
        assert.deepEqual(agent.certificate, shared.certificate);
        const verdict = await system.chain.identityGate.verify(shared.id);
        assert.equal(verdict.ok, true, verdict.reason);
        assert.equal((await system.chain.registry.list()).length, 1);
      },
    ]);
  });

  test('A2 — محجورٌ قبلَ إعادةِ التشغيلِ يبقى محجوراً بسببِه، والبوابةُ تردُّه IDENTITY_NOT_ACTIVE لا IDENTITY_UNKNOWN', async () => {
    await lifecycle([
      registerAndQuarantine,
      async (system, shared) => {
        const agent = await system.chain.registry.get(shared.id);
        assert.notEqual(agent, null);
        assert.equal(agent.state, 'quarantined');
        assert.equal(agent.stateReason, 'بصمةُ نموذجٍ لا تطابق');
        assert.equal(agent.kind, 'service');
        const verdict = await system.chain.identityGate.verify(shared.id);
        assert.equal(verdict.ok, false);
        assert.equal(verdict.code, 'IDENTITY_NOT_ACTIVE');
      },
    ]);
  });

  test('A3 — إعادتان متتاليتان لا تُكرِّرانِ الوكيلَ، والإخراجُ بعدَ الإعادةِ يدومُ بدورِه', async () => {
    await lifecycle([
      registerAndQuarantine,
      async (system, shared) => {
        assert.equal((await system.chain.registry.list()).length, 1);
        await system.chain.registry.transition(shared.id, 'active');
      },
      async (system, shared) => {
        assert.equal((await system.chain.registry.list()).length, 1);
        const agent = await system.chain.registry.get(shared.id);
        assert.equal(agent.state, 'active');
        assert.equal(agent.stateReason, null);
        assert.equal((await system.chain.identityGate.verify(shared.id)).ok, true);
      },
    ]);
  });

  test('A4 — الملغى يبقى ملغى بعدَ إعادةِ التشغيل، وشهادتُه مسحوبةٌ', async () => {
    await lifecycle([
      async (system, shared) => {
        const agent = await system.chain.registry.register({ name: 'a4', role: 'role:king' });
        shared.id = agent.id;
        await system.chain.registry.transition(agent.id, 'revoked', 'إلغاءٌ نهائيّ');
      },
      async (system, shared) => {
        const agent = await system.chain.registry.get(shared.id);
        assert.equal(agent.state, 'revoked');
        await assert.rejects(
          system.chain.registry.transition(shared.id, 'active'),
          /REVOKED_AGENT_IMMUTABLE/u,
        );
        assert.equal(system.chain.authority.isValid(agent.certificate), false);
      },
    ]);
  });
});

/** سجلٌّ غيرُ مختومٍ يكفي لقراءةِ الشاهد: `agentsFromSealedLog` يقرأُ `data` حينئذٍ. */
const plainLog = (events) => ({
  sealed: false,
  events: events.map((e, i) => ({ id: `e${i}`, ...e })),
});
const registered = (id, extra = {}) => ({
  type: 'agent.registered',
  actor: 'crown',
  data: {
    id,
    role: 'role:king',
    capabilities: [],
    name: 'n-' + id,
    owner: 'crown',
    kind: 'autonomous',
    certificate: { id: 'cert-' + id, subject: id },
    ...extra,
  },
});

describe('WL-665 — الشاهدُ مُغلَقٌ لا متساهل', () => {
  test('W1 — الترتيبُ: آخرُ انتقالٍ هو الحالة', async () => {
    const out = await agentsFromSealedLog(
      plainLog([
        registered('a'),
        { type: 'agent.quarantined', actor: 'crown', data: { id: 'a', reason: 'r1' } },
        { type: 'agent.active', actor: 'crown', data: { id: 'a' } },
        { type: 'agent.suspended', actor: 'crown', data: { id: 'a', reason: 'r2' } },
        { type: 'agent.registry.unrelated', actor: 'x', data: {} },
      ]),
    );
    assert.equal(out.length, 1);
    assert.equal(out[0].state, 'suspended');
    assert.equal(out[0].reason, 'r2');
  });

  for (const [name, events] of [
    ['تسجيلٌ بلا شهادةٍ (‏قيدُ ما قبلَ WL-665)', [registered('a', { certificate: undefined })]],
    ['تسجيلٌ مكرَّرٌ للمعرّفِ نفسِه', [registered('a'), registered('a')]],
    ['نوعٌ غيرُ معلن', [registered('a', { kind: 'ghost' })]],
    ['انتقالٌ لوكيلٍ لم يُسجَّل', [{ type: 'agent.active', actor: 'crown', data: { id: 'zz' } }]],
    [
      'حجرٌ بلا سبب',
      [registered('a'), { type: 'agent.quarantined', actor: 'crown', data: { id: 'a' } }],
    ],
    [
      'ملغى يعودُ نشطاً',
      [
        registered('a'),
        { type: 'agent.revoked', actor: 'crown', data: { id: 'a', reason: 'r' } },
        { type: 'agent.active', actor: 'crown', data: { id: 'a' } },
      ],
    ],
  ]) {
    test(`W2 — ${name} ⇒ PRODUCTION_AGENT_WITNESS_UNREADABLE`, async () => {
      await assert.rejects(agentsFromSealedLog(plainLog(events)), (error) => {
        assert.equal(error.code, 'PRODUCTION_AGENT_WITNESS_UNREADABLE');
        return true;
      });
    });
  }

  test('W3 — جسمٌ مختومٌ لا يُفَكُّ ⇒ رفضٌ لا إطلاق', async () => {
    const log = {
      sealed: true,
      events: [{ id: 'e0', type: 'agent.registered', actor: 'crown' }],
      openEvent: async () => {
        throw new Error('AEAD');
      },
    };
    await assert.rejects(agentsFromSealedLog(log), (error) => {
      assert.equal(error.code, 'PRODUCTION_AGENT_WITNESS_UNREADABLE');
      return true;
    });
  });
});
