// @ts-nocheck — حزامُ `WL-348` نفسُه (‏`production-sovereign-rig.mjs`) بلا أنواع.
// `WL-688` — اختبارُ معيارِ `LIVE-80` (‏قرارُ المالكِ م3 = B، وم2 = ن1؛ `WL-681` §4.5 و§10.3):
// «الديوانُ الإنتاجيُّ يقبلُ مصادقةً صحيحةً ويرفضُ غيرَها بالمصدرِ المختار».
//
// المصدرُ هنا هو المزوِّدُ الإنتاجيُّ نفسُه (‏`createCredentialDirFactorSecrets`) مبنيّاً **كما تبنيه نقطةُ الدخول**
// (‏`scripts/production-entry.mjs`: `allowedNames` = `factorRef` لأجهزةِ السياسة)، فوقَ دليلِ اعتمادٍ بشكلِ
// `$CREDENTIALS_DIRECTORY` الذي يكتبُه systemd (‏`LoadCredential=`/`LoadCredentialEncrypted=`): دليلٌ لا يكتبُ فيه
// غيرُ مالكِه، وملفٌّ ‏0400 لكلِّ مرجع. والنظامُ `createProductionSystem` نفسُه بحزامِ `WL-348`.
//
// **السرُّ مولَّدٌ في زمنِ الاختبارِ عشوائيّاً في دليلٍ مؤقّت — ليس سرّاً إنتاجيّاً.** توليدُ السرِّ الحقيقيِّ
// وتسجيلُه وتدويرُه على جهازِ المالكِ تحتَ سيطرتِه (‏م3) ولا يقيسُها هذا الاختبار.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createCredentialDirFactorSecrets } from '../../src/authn/factor-secrets-credential-dir.mjs';
import {
  AUTHN_POLICY,
  TestFreshnessSocket,
  boot,
  fixedKeys,
  session,
  tmpRoot,
} from '../helpers/production-sovereign-rig.mjs';

const REFS = AUTHN_POLICY.devices.map((d) => d.factorRef);

/** دليلُ اعتمادٍ بشكلِ systemd: ‏0700، وملفٌّ ‏0400 لكلِّ مرجع. */
function credentialsDir(root, secret) {
  const dir = join(root, 'credentials');
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const ref of REFS) writeSecret(dir, ref, secret);
  return dir;
}

/** استبدالٌ ذرّيٌّ (‏مؤقّتٌ ثمّ rename) كما يفعلُ التدويرُ — بلا إعادةِ تشغيل. */
function writeSecret(dir, ref, secret) {
  const tmp = join(dir, `.${ref}.tmp`);
  writeFileSync(tmp, secret, { mode: 0o400 });
  chmodSync(tmp, 0o400);
  renameSync(tmp, join(dir, ref));
}

const freshSecret = () => randomBytes(32).toString('hex');

/** مزوِّدُ الأسرارِ كما تبنيه نقطةُ الدخول. */
const providerFor = (dir) => createCredentialDirFactorSecrets({ dir, allowedNames: REFS });

async function bootWith(tag, secret) {
  const root = tmpRoot();
  const dir = credentialsDir(root, secret);
  const keys = { ...fixedKeys(), socket: new TestFreshnessSocket(0n, tag) };
  const system = await boot(root, { keys, factorSecrets: providerFor(dir) });
  return { system, dir };
}

const refusedWith = (code) => (error) => {
  assert.equal(error?.code, code, String(error?.message ?? error));
  return true;
};

describe('WL-688 — معيارُ LIVE-80: مصدرُ B (‏دليلُ الاعتماد) موصولٌ بالمصادقةِ الإنتاجيّة', () => {
  test('① السرُّ الصحيحُ من الدليلِ يفتحُ جلسةً سياديّة، وسرٌّ آخرُ يُرَدُّ AUTHN_FACTOR_INVALID', async () => {
    const secret = freshSecret();
    const { system } = await bootWith('live80-1', secret);
    try {
      const { opened } = await session(system, secret);
      assert.equal(typeof opened?.token, 'string');
      assert.ok(opened.token.length > 0, 'لم تُفتَحْ جلسةٌ بالسرِّ الصحيح.');
      await assert.rejects(session(system, freshSecret()), refusedWith('AUTHN_FACTOR_INVALID'));
    } finally {
      await system.close();
    }
  });

  test('② التدويرُ استبدالُ ملفٍّ بلا إعادةِ تشغيل: القديمُ يُرَدُّ والجديدُ يُقبَل', async () => {
    const oldSecret = freshSecret();
    const { system, dir } = await bootWith('live80-2', oldSecret);
    try {
      const rotated = freshSecret();
      for (const ref of REFS) writeSecret(dir, ref, rotated);
      await assert.rejects(session(system, oldSecret), refusedWith('AUTHN_FACTOR_INVALID'));
      const { opened } = await session(system, rotated);
      assert.ok(
        typeof opened?.token === 'string' && opened.token.length > 0,
        'السرُّ المدوَّرُ لم يُقبَل.',
      );
    } finally {
      await system.close();
    }
  });

  test('③ ملفٌّ أوسعُ صلاحيّةً من 0400 أو غائبٌ يُرَدُّ AUTHN_SECRET_MISSING ولا تظهرُ المادّةُ في الرسالة', async () => {
    const secret = freshSecret();
    const { system, dir } = await bootWith('live80-3', secret);
    try {
      for (const ref of REFS) chmodSync(join(dir, ref), 0o640);
      await assert.rejects(session(system, secret), (error) => {
        assert.equal(error?.code, 'AUTHN_SECRET_MISSING', String(error?.message));
        assert.match(String(error.message), /FACTOR_SECRET_MODE_TOO_WIDE/u);
        assert.ok(!String(error.message).includes(secret), 'المادّةُ ظهرت في رسالةِ الرفض.');
        return true;
      });
      for (const ref of REFS) rmSync(join(dir, ref), { force: true });
      await assert.rejects(session(system, secret), (error) => {
        assert.equal(error?.code, 'AUTHN_SECRET_MISSING', String(error?.message));
        assert.match(String(error.message), /FACTOR_SECRET_ABSENT/u);
        return true;
      });
    } finally {
      await system.close();
    }
  });
});
