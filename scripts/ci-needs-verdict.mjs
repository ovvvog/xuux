#!/usr/bin/env node
/**
 * حكمُ وظيفةِ «فحص الجودة الكامل» الجامعةِ في `ci.yml` — `WL-685` (‏قرارُ المالكِ م10 = أ).
 *
 * **علّةُ وجودِه:** نُقِلَت خطوةُ محاكي TPM إلى وظيفةٍ متوازيةٍ (‏`tpm-sim`)، والفحصُ المطلوبُ في
 * حمايةِ الفروعِ اسمٌ واحدٌ: «فحص الجودة الكامل». فصارَ ذلك الاسمُ اسمَ وظيفةِ حكمٍ تحتاجُ الوظائفَ
 * كلَّها، وهذا الملفُّ حكمُها: **كلُّ وظيفةٍ مطلوبةٍ نتيجتُها `success` حرفيّاً، وإلّا سقوط.**
 *
 * - `failure` و`cancelled` (‏ومنه بلوغُ سقفِ 60 د) و`skipped` وغيابُ النتيجةِ — كلُّها سقوط.
 *   فوظيفةٌ تُتخطّى بشرطٍ أُضيفَ لاحقاً لا تمرُّ صامتةً كما تمرُّ وظيفةٌ مطلوبةٌ متخطّاةٌ في الحماية.
 * - وقائمةُ الوظائفِ المتوقَّعةِ (‏`EXPECTED_JOBS`) تُطابَقُ بما في `needs` تطابقاً تامّاً: وظيفةٌ
 *   متوقَّعةٌ غائبةٌ عن `needs`، أو وظيفةٌ في `needs` غيرُ متوقَّعةٍ، سقوطٌ مسمّى — فلا يُحذَفُ اسمٌ
 *   من `needs` ويبقى الحكمُ أخضر.
 *
 * رموزُ الخروجِ: `0` كلُّها ناجحة · `1` حكمٌ راسب · `2` عجزٌ عن الحكم (‏مُدخَلٌ غائبٌ أو فاسد).
 * لا شبكةَ ولا قرصَ ولا تبعيات: يَجري بـNode المثبَّتِ على العدّاءِ بعدَ استنساخٍ متناثرٍ لهذا الملفِّ وحدَه.
 *
 * @module ci-needs-verdict
 */

import { pathToFileURL } from 'node:url';

/**
 * @typedef {{ ok: boolean, code: string, lines: string[] }} NeedsVerdict
 */

/**
 * الحكمُ الخالص.
 *
 * @param {unknown} needs ما يُعيدُه `toJSON(needs)` مُحلَّلاً.
 * @param {readonly string[]} expected أسماءُ الوظائفِ المتوقَّعة.
 * @returns {NeedsVerdict}
 */
export function judgeNeeds(needs, expected) {
  if (!Array.isArray(expected) || expected.length === 0) {
    return { ok: false, code: 'CI_NEEDS_EXPECTED_EMPTY', lines: ['لا وظائفَ متوقَّعةٌ مُعلَنة.'] };
  }
  if (needs === null || typeof needs !== 'object' || Array.isArray(needs)) {
    return { ok: false, code: 'CI_NEEDS_INVALID', lines: ['`needs` ليسَ كائناً.'] };
  }
  const record = /** @type {Record<string, unknown>} */ (needs);
  /** @type {string[]} */
  const lines = [];
  let ok = true;
  const expectedSet = new Set(expected);
  for (const job of expected) {
    const entry = record[job];
    const result =
      entry && typeof entry === 'object' && typeof (/** @type {any} */ (entry).result) === 'string'
        ? /** @type {string} */ (/** @type {any} */ (entry).result)
        : null;
    if (result === null) {
      ok = false;
      lines.push(`✗ ${job}: نتيجةٌ غائبة (‏الوظيفةُ ليست في needs أو بلا result)`);
    } else if (result !== 'success') {
      ok = false;
      lines.push(`✗ ${job}: ${result}`);
    } else {
      lines.push(`✓ ${job}: success`);
    }
  }
  for (const job of Object.keys(record)) {
    if (!expectedSet.has(job)) {
      ok = false;
      lines.push(`✗ ${job}: في needs وغيرُ متوقَّعة — EXPECTED_JOBS و needs افترقا`);
    }
  }
  return { ok, code: ok ? 'CI_NEEDS_ALL_SUCCESS' : 'CI_NEEDS_NOT_ALL_SUCCESS', lines };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
export function main(env) {
  const raw = env.NEEDS_JSON;
  const expected = String(env.EXPECTED_JOBS ?? '')
    .split(/[\s,]+/)
    .filter(Boolean);
  if (typeof raw !== 'string' || raw.trim() === '') {
    console.error('::error::CI_NEEDS_MISSING: NEEDS_JSON غائبٌ — لا حكمَ بلا مُدخَل.');
    return 2;
  }
  /** @type {unknown} */
  let needs;
  try {
    needs = JSON.parse(raw);
  } catch (e) {
    console.error(
      `::error::CI_NEEDS_INVALID: NEEDS_JSON ليسَ JSON: ${/** @type {Error} */ (e).message}`,
    );
    return 2;
  }
  const verdict = judgeNeeds(needs, expected);
  for (const line of verdict.lines) console.log(line);
  if (verdict.code === 'CI_NEEDS_EXPECTED_EMPTY' || verdict.code === 'CI_NEEDS_INVALID') {
    console.error(`::error::${verdict.code}`);
    return 2;
  }
  if (!verdict.ok) {
    console.error(
      `::error::${verdict.code}: «فحص الجودة الكامل» يسقطُ — وظيفةٌ مطلوبةٌ لم تنجحْ (‏التخطّي والإلغاءُ سقوطٌ لا نجاح).`,
    );
    return 1;
  }
  console.log(`${verdict.code}: كلُّ الوظائفِ المطلوبةِ ناجحة (${expected.join(' · ')}).`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.env);
}
