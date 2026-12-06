// WL-688 — M-1 من المراجعةِ الأمنيّةِ لـ#698 (‏`docs/reviews/WL-688/security.md`): وصلُ `LIVE-80` في نقطةِ الدخول
// كان بلا اختبارٍ يشغّلُ `scripts/production-entry.mjs` نفسَه، فبقيَت ثلاثُ طفراتٍ حيّة (‏M9 إعلانٌ مجهولٌ لا يخرج،
// وM10 `factorSecrets` لا يُمرَّر، وM11 خطأُ الدليلِ لا يخرج). هذا الملفُّ اختبارٌ وحدَه — لا يمسُّ blob محمياً.
//
//   ① `XUUX_FACTOR_SECRETS` بقيمةٍ مجهولة ⇒ رمزُ 1 «is not supported» قبلَ حاجزِ الحداثة (‏يقتلُ M9).
//   ② `credential-dir` بلا `CREDENTIALS_DIRECTORY` ⇒ رمزُ 1 `FACTOR_CREDENTIALS_DIR_MISSING` قبلَ الحداثة (‏يقتلُ M11).
//   ③ `credential-dir` بدليلٍ نسبيّ ⇒ رمزُ 1 `FACTOR_CREDENTIALS_DIR_UNSAFE`.
//   ④ M10 لا يُقاسُ بعمليّةٍ قبلَ ف6 (‏لا مصدرَ حداثةٍ مدعوم): تأكيدٌ ساكنٌ مؤقّتٌ أنّ المتغيّرَ يُمرَّرُ إلى
//      `createProductionSystem` — بأفضلِ جهد، ويُستبدَلُ باختبارِ عمليّةٍ عندَ ف6. والفجوةُ مسجَّلةٌ في سجلِّ الدَّين.
//
// التشغيل: node --test tests/door/production-entry-factor-secrets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../../scripts/production-entry.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));

/** @param {Record<string, string>} env */
function runEntry(env) {
  const r = spawnSync(process.execPath, [ENTRY], {
    cwd: REPO,
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** @param {string} out */
function assertRefusedBeforeFreshness(out) {
  assert.doesNotMatch(out, /XUUX_FRESHNESS_BACKEND/u, out);
  assert.doesNotMatch(out, /Production system initialized/u, out);
  assert.doesNotMatch(out, /Door:/u, out);
}

test('WL-688 ①: إعلانُ أسرارِ العاملِ المجهولُ ⇒ رمزُ 1 قبلَ حاجزِ الحداثة', () => {
  for (const source of ['env', 'file', 'memory', 'CREDENTIAL-DIR', ' ']) {
    const r = runEntry({ STATE_ENV: 'production', XUUX_FACTOR_SECRETS: source });
    assert.equal(r.status, 1, `${source}: ${r.out}`);
    assert.match(r.out, /XUUX_FACTOR_SECRETS=".*" is not supported/u, `${source}: ${r.out}`);
    assert.match(r.out, /Supported: credential-dir/u, r.out);
    assertRefusedBeforeFreshness(r.out);
  }
});

test('WL-688 ②: credential-dir بلا CREDENTIALS_DIRECTORY ⇒ رمزُ 1 FACTOR_CREDENTIALS_DIR_MISSING', () => {
  const r = runEntry({ STATE_ENV: 'production', XUUX_FACTOR_SECRETS: 'credential-dir' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FACTOR_CREDENTIALS_DIR_MISSING/u, r.out);
  assertRefusedBeforeFreshness(r.out);
});

test('WL-688 ③: credential-dir بدليلٍ نسبيّ ⇒ رمزُ 1 FACTOR_CREDENTIALS_DIR_UNSAFE', () => {
  const r = runEntry({
    STATE_ENV: 'production',
    XUUX_FACTOR_SECRETS: 'credential-dir',
    CREDENTIALS_DIRECTORY: 'relative/creds',
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FACTOR_CREDENTIALS_DIR_UNSAFE/u, r.out);
  assertRefusedBeforeFreshness(r.out);
});

test('WL-688 ④ (‏ساكنٌ مؤقّتٌ حتّى ف6): factorSecrets المبنيُّ يُمرَّرُ إلى createProductionSystem', () => {
  const src = readFileSync(ENTRY, 'utf8');
  const call = src.match(/createProductionSystem\(env,\s*\{([^}]*)\}\s*\)/u);
  assert.ok(call, 'نداءُ createProductionSystem غيرُ موجود');
  assert.match(call[1] ?? '', /(^|[\s,])factorSecrets\s*(,|$)/mu, call[1]);
  assert.match(src, /factorSecrets = createCredentialDirFactorSecrets\(/u);
});
