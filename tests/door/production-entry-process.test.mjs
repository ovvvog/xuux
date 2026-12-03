// WL-672 — `LIVE-79`: نقطةُ الدخولِ الإنتاجيّةُ **نفسُها** عمليّةً منفصلة (‏`scripts/production-entry.mjs`).
//
// هذا الاختبارُ يقيسُ ما يحدثُ اليومَ لا ما نتمنّاه: المُشغِّلُ يخرجُ مغلقاً قبلَ `createProductionSystem`
// لأنّ `SUPPORTED_FRESHNESS_BACKENDS` فارغة (‏قرارُ `R3-A-01`/`EXT-6` للمالك). وهو يصحُّ حرفيّاً قبلَ
// تطبيقِ فرقِ `docs/owner-approvals/WL-668-production-entry-door.patch` وبعدَه — فإن طُبِّقَ الفرقُ بإذنٍ
// بقيَ هذا الاختبارُ حارساً على أنّ البابَ لا يُفتَحُ قبلَ حاجزِ الحداثة، وأنّ وضعاً مجهولاً للبابِ لا
// يتجاوزُ الحاجز. لا قاعدةَ بيانات، ولا مادّةَ TLS، ولا مصدرَ حداثةٍ وهميّ.
//
//   ① بلا `NODE_ENV`/`STATE_ENV=production` ⇒ رمزُ 1 برسالةِ البيئة.
//   ② إنتاجٌ بلا `XUUX_FRESHNESS_BACKEND` ⇒ رمزُ 1 «not set»، ولا «Door:» ولا «initialized».
//   ③ أيُّ قيمةٍ (‏`memory`/`postgres`/`tpm-nv`) ⇒ «is not supported» — لا قيمةَ تُقبَلُ اليومَ.
//   ④ `XUUX_PRODUCTION_DOOR=mutual-tls` أو وضعٌ مجهولٌ لا يُغيِّرُ ③: الحاجزُ قبلَ البابِ.
//
// التشغيل: node --test tests/door/production-entry-process.test.mjs (‏بعدَ `npm run build`).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../../scripts/production-entry.mjs', import.meta.url));

/**
 * @param {Record<string, string>} env بيئةٌ نظيفةٌ (‏لا يُورَثُ `process.env` كي لا يتسرّبَ إليها شيء).
 */
function runEntry(env) {
  const r = spawnSync(process.execPath, [ENTRY], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: r.status, signal: r.signal, out: `${r.stdout}\n${r.stderr}` };
}

/**
 * لا شيءَ بعدَ الحاجز: لا نظامٌ ولا بابٌ ولا منفذ.
 * @param {string} out
 */
function assertRefusedBeforeSystem(out) {
  assert.doesNotMatch(out, /Production system initialized/u, out);
  assert.doesNotMatch(out, /Door:/u, out);
}

test('WL-672 ①: بلا بيئةِ إنتاجٍ مُعلَنة ⇒ رمزُ 1 قبلَ أيِّ شيء', () => {
  const r = runEntry({});
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /requires NODE_ENV=production or STATE_ENV=production/u);
  assertRefusedBeforeSystem(r.out);
});

test('WL-672 ②: إنتاجٌ بلا XUUX_FRESHNESS_BACKEND ⇒ رمزُ 1 «not set» قبلَ النظام', () => {
  for (const env of [{ NODE_ENV: 'production' }, { STATE_ENV: 'production' }]) {
    const r = runEntry(env);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /XUUX_FRESHNESS_BACKEND not set/u, r.out);
    assert.match(r.out, /refused closed/u, r.out);
    assertRefusedBeforeSystem(r.out);
  }
});

test('WL-672 ③: لا قيمةَ لمصدرِ الحداثةِ مقبولةٌ اليومَ (‏R3-A-01 مفتوح) — ولا ذاكرة', () => {
  for (const backend of ['memory', 'in-memory', 'postgres', 'tpm-nv', 'file', ' ']) {
    const r = runEntry({ STATE_ENV: 'production', XUUX_FRESHNESS_BACKEND: backend });
    assert.equal(r.status, 1, `${backend}: ${r.out}`);
    assert.match(r.out, /is not supported/u, `${backend}: ${r.out}`);
    assert.match(r.out, /Supported backends: \(none in this environment\)/u, r.out);
    assertRefusedBeforeSystem(r.out);
  }
});

test('WL-672 ④: وضعُ البابِ — معلَناً أو مجهولاً — لا يتجاوزُ حاجزَ الحداثة', () => {
  for (const door of ['mutual-tls', 'plain', 'open', '']) {
    for (const backend of [undefined, 'postgres']) {
      /** @type {Record<string, string>} */
      const env = { STATE_ENV: 'production', XUUX_PRODUCTION_DOOR: door };
      if (backend !== undefined) env.XUUX_FRESHNESS_BACKEND = backend;
      const r = runEntry(env);
      assert.equal(r.status, 1, `${door}/${backend}: ${r.out}`);
      assert.match(r.out, backend === undefined ? /not set/u : /is not supported/u, r.out);
      assertRefusedBeforeSystem(r.out);
    }
  }
});
