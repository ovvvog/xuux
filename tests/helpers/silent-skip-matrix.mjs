/**
 * ‏`WL-638` — ‏`LIVE-75/RLS-SILENT-SKIP`: مصفوفةٌ **حتميّةٌ** لـUPDATE وDELETE عبرَ انقضاءِ الإيجار، بقاعدةٍ وساعةٍ حقيقيّتين.
 *
 * **لماذا ملفٌّ جديد:** اختباراتُ `WL-620`…`WL-633` تضعُ `pg_sleep(1.5)` داخلَ زنادِ صفٍّ لتعبرَ اللحظة — ترتيبٌ صحيحٌ ما دامَ
 * التأخيرُ أطولَ من الهامش، لكنّه مبنيٌّ على مدّةٍ لا على حدث. هنا لا نومَ داخلَ القاعدةِ إطلاقاً:
 *
 * 1. **البوّابة:** ‏`state.l75m_gate(k)` يطلبُ `pg_advisory_lock_shared(k)` ثمّ يُحرِّرُه فوراً. وصلةُ إدارةٍ (‏superuser) تمسكُ
 *    القفلَ الحصريَّ `k` قبلَ العبارة، فتقفُ العبارةُ **في النقطةِ المسمّاةِ بالضبط** (‏قبلَ الصفوف، أو عندَ صفٍّ بعينِه قبلَ
 *    تطبيقِه، أو بعدَ تطبيقِ الصفوفِ وقبلَ نهايةِ العبارة).
 * 2. **التحقّقُ من الوقوف:** يُقرأُ `pg_stat_activity` حتى تظهرَ جلسةُ العاملِ منتظرةً على `advisory` (‏أو على قفلِ صفٍّ في
 *    سيناريوهاتِ انتظارِ القفل) — حدثٌ يُرصَد، لا مدّةٌ تُفترَض.
 * 3. **الانقضاء:** يُنتظَرُ حتى تتجاوزَ ساعةُ القاعدةِ `expires_at` (‏شرطٌ يُرصَدُ بالاستعلام؛ الوقتُ الحقيقيُّ لا يُختصَر لأنّ
 *    الإيجارَ يُقاسُ بـ`clock_timestamp()`، وأدناه 5 ث بقيدِ 0024).
 * 4. **الإطلاق:** تُحرَّرُ الأقفالُ وتُجمَعُ النتائج. وكلُّ زنادِ صفٍّ يُعلِنُ (‏NOTICE) معرِّفَ صفِّه وساعتَه، والبوّابةُ ساعتَي
 *    دخولِها وخروجِها — فيُثبَتُ أنّ ما قبلَ البوّابةِ جرى داخلَ النافذةِ وما بعدَها خارجَها، لكلِّ سيناريو.
 *
 * كلُّ السيناريوهاتِ تجري معاً على اعتمادٍ واحدٍ بجلساتٍ مختومةٍ متعدّدة (‏`boot(…, { sessions })`) وانقضاءٍ واحد، وكلٌّ على
 * جدولِه (‏3 صفوف) فلا يمرُّ مسحُ سيناريو بصفوفِ غيرِه.
 *
 * **الطفرات** (‏`XUUX_L75M_MUTATION`، محلّيّاً فقط، لا تُضبَطُ في CI): تُطبَّقُ بعدَ RESUME بصلاحيةِ superuser بتعطيلِ مُطلِقاتِ
 * DDL لحظةَ التطبيق — `no-end-guard` (‏إسقاطُ `xf_guard_end` عن كلِّ علاقةٍ محميّة)، `breach-false` (‏`window_breach` تُعيدُ
 * false كما قبلَ 0037: تخطٍّ صامت)، `no-guards` (‏كلاهما)، `no-start-guard` (‏إسقاطُ `xf_guard` عن كلِّ علاقةٍ محميّة).
 *
 * ليسَ ملفَّ اختبار؛ يُسجِّلُ شيئاً فقط بنداءِ `defineSilentSkipMatrix`.
 */

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import pg from 'pg';

import { harness, l75Until, t_note } from './fence-harness.mjs';
import { databaseUrl, skipWithoutDatabase } from './pg.mjs';

/** @typedef {'UPDATE' | 'DELETE'} MatrixOp */

const MUTATIONS = new Set(['', 'no-end-guard', 'breach-false', 'no-guards', 'no-start-guard']);
const MUTATION = String(process.env.XUUX_L75M_MUTATION ?? '');

/** مصدرُ الرفض بلا اعتمادٍ على لغةِ الخادم: الرمز، و`routine` في C، ونصُّ رسالتَي السياجِ الثابتتَين (‏عربيّتان في الهجرات). */
const BREACH_TEXT = 'الإيجارُ انقضى أثناءَ العبارة';
const GUARD_TEXT = 'الإيجارُ منقضٍ أو غائب';

/**
 * @param {any} e
 * @returns {{ ok: false, code: string, source: string }}
 */
function classify(e) {
  const code = String(e?.code ?? e?.message);
  const message = String(e?.message ?? '');
  let source = 'other';
  if (code === 'XF009' && message.includes(BREACH_TEXT)) source = 'breach';
  else if (code === 'XF009' && message.includes(GUARD_TEXT)) source = 'guard';
  else if (code === '42501' && e?.routine === 'ExecWithCheckOptions') source = 'with-check';
  else if (code === '42501') source = 'privilege';
  const out = { ok: /** @type {false} */ (false), code, source };
  Object.defineProperty(out, 'message', { value: message, enumerable: false });
  return out;
}

/**
 * @param {pg.Client} c @param {string} sql @param {unknown[]} [p]
 * @returns {Promise<{ ok: true, command: string, rowCount: number | null } | { ok: false, code: string, source: string }>}
 */
const run = (c, sql, p = []) =>
  c
    .query(sql, p)
    .then(
      (r) => ({ ok: /** @type {true} */ (true), command: r.command, rowCount: r.rowCount }),
      classify,
    );

/**
 * عنصرٌ موجودٌ حتماً (‏noUncheckedIndexedAccess) — غيابُه خطأُ إعدادٍ صريح.
 * @template T @param {readonly T[]} a @param {number} i @returns {T}
 */
const at = (a, i) => {
  const v = a[i];
  if (v === undefined) throw new Error(`L75M: لا عنصرَ عندَ ${i}`);
  return v;
};

const R1 = { id: 1, v: 'r1' };
const R2 = { id: 2, v: 'r2' };
const R3 = { id: 3, v: 'r3' };
const ORIGINAL = [R1, R2, R3];

/**
 * السيناريوهات (‏لكلِّ عمليّة). ‏`gate`: ‏`stmt` بعدَ `xf_guard` وقبلَ أيِّ صفّ؛ ‏`row:N` في BEFORE ROW للصفِّ N (‏بعدَ أن اجتازَ
 * USING وقبلَ تطبيقِه)؛ ‏`after:N` في AFTER ROW للصفِّ N (‏بعدَ تطبيقِ كلِّ الصفوفِ وقبلَ `xf_guard_end`). ‏`lock`: وصلةُ إدارةٍ
 * تمسكُ الصفَّ 2 بـFOR UPDATE فينتظرُه العامل؛ ‏`hold` تلتزمُ بلا تغيير، و`modify` تُغيِّرُه ثمّ تلتزم (‏EvalPlanQual).
 */
const SCENARIOS = /** @type {const} */ ([
  {
    id: 'S1',
    matched: 3,
    what: 'الإيجارُ صالحٌ عندَ البدءِ وينقضي قبلَ معالجةِ أيِّ صفّ',
    gate: 'stmt',
    where: 'true',
  },
  {
    id: 'S2',
    matched: 3,
    what: 'صفوفٌ متعدّدة: الأوّلُ يُعالَجُ داخلَ النافذةِ والثاني بعدَ الانقضاء (‏والثالثُ بعدَه)',
    gate: 'row:2',
    where: 'true',
  },
  {
    id: 'S3',
    matched: 3,
    what: 'صفوفٌ متعدّدة: آخرُ صفٍّ وحدَه يُعالَجُ بعدَ الانقضاء (‏لا صفَّ بعدَه يُفحَص)',
    gate: 'row:3',
    where: 'true',
  },
  {
    id: 'S4',
    matched: 3,
    what: 'كلُّ الصفوفِ طُبِّقت داخلَ النافذةِ والعبارةُ تنتهي بعدَ الانقضاء',
    gate: 'after:1',
    where: 'true',
  },
  {
    id: 'S5',
    matched: 3,
    what: 'الانقضاءُ أثناءَ انتظارِ قفلِ صفٍّ (‏المُمسِكُ يلتزمُ بلا تغيير)',
    lock: 'hold',
    where: 'true',
  },
  {
    id: 'S6',
    matched: 3,
    what: 'الانقضاءُ أثناءَ انتظارِ قفلِ صفٍّ (‏المُمسِكُ يُغيِّرُ الصفَّ ⇒ EvalPlanQual)',
    lock: 'modify',
    where: 'true',
  },
  {
    id: 'S5N',
    matched: 3,
    what: 'كـS5 على جدولٍ بلا زنادِ صفّ (‏مسارُ ExecUpdate/ExecDelete المباشر: القفلُ في table_tuple_*)',
    lock: 'hold',
    bare: true,
    where: 'true',
  },
  {
    id: 'S6N',
    matched: 3,
    what: 'كـS6 على جدولٍ بلا زنادِ صفّ (‏EvalPlanQual في المسارِ المباشر)',
    lock: 'modify',
    bare: true,
    where: 'true',
  },
  {
    id: 'S7',
    matched: 3,
    what: 'العبارةُ اكتملت داخلَ النافذةِ والانقضاءُ قبلَ COMMIT',
    late: 'commit',
    where: 'true',
  },
  {
    id: 'S8',
    matched: 2,
    what: 'التراجعُ: عبارةٌ سابقةٌ ناجحةٌ في المعاملةِ نفسِها تسقطُ مع العبارةِ المرفوضة',
    late: 'rollback',
    gate: 'stmt',
    where: 'id >= 2',
  },
  {
    id: 'S9',
    matched: 2,
    what: 'نقطةُ حفظ: العاملُ يلتقطُ الرفضَ بـROLLBACK TO SAVEPOINT ثمّ يلتزمُ ما قبلَها',
    late: 'savepoint',
    gate: 'stmt',
    where: 'id >= 2',
  },
  {
    id: 'S10',
    matched: 0,
    what: 'لا صفوف: عبارةٌ لا تطابقُ شيئاً تبدأُ داخلَ النافذةِ وتنتهي بعدَ الانقضاء',
    gate: 'stmt',
    where: 'id < 0',
  },
  {
    id: 'S11',
    matched: 3,
    what: 'صفوفٌ غيرُ مسموحٍ بتعديلِها: جدولٌ للعاملِ عليه SELECT وحدَه (‏داخلَ النافذة)',
    ro: true,
    where: 'true',
  },
  {
    id: 'S12',
    matched: 3,
    what: 'معاملةٌ فُتِحت داخلَ النافذةِ وعبارتُها الأولى بعدَ الانقضاء (‏transaction_timestamp داخلَ النافذة)',
    late: 'stmt',
    where: 'true',
  },
]);

/**
 * التوقّعُ لكلِّ سيناريو ولكلِّ عمليّة، معلَّلاً. ‏`final`: ‏`orig` (‏لا تغيير) أو وصفٌ صريح.
 * @type {Record<MatrixOp, Record<string, { result: any, commit: string, final: Array<{ id: number, v: string }>, why: string }>>}
 */
const EXPECT = {
  UPDATE: {
    S1: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'USING على الصفِّ الأوّلِ بعدَ الانقضاء ⇒ window_breach',
    },
    S2: {
      result: { ok: false, code: '42501', source: 'with-check' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'الصفُّ 2 اجتازَ USING داخلَ النافذة، وWITH CHECK على صفِّه الجديدِ يُقيَّمُ بعدَ BEFORE ROW (‏بعدَ الانقضاء)',
    },
    S3: {
      result: { ok: false, code: '42501', source: 'with-check' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'كـS2 للصفِّ الأخير: WITH CHECK يرفضُه، لا يُعتمَدُ على صفٍّ لاحق',
    },
    S4: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'كلُّ الفحوصِ داخلَ النافذة؛ xf_guard_end (‏guard_write بعدَ العبارة) يرى الانقضاء',
    },
    S5: {
      result: { ok: false, code: '42501', source: 'with-check' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'مع زنادِ BEFORE ROW يُقفَلُ الصفُّ 2 في GetTupleForTrigger قبلَ الزنادِ وقبلَ WITH CHECK، فيُقيَّمُ WITH CHECK بعدَ الانتظار (‏بعدَ الانقضاء) ⇒ 42501',
    },
    S6: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: [R1, { id: 2, v: 'admin' }, R3],
      why: 'EvalPlanQual يُعيدُ تقييمَ USING على النسخةِ الجديدةِ بعدَ الانقضاء ⇒ window_breach؛ تغييرُ المُمسِكِ وحدَه يبقى',
    },
    S5N: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'بلا زنادِ صفّ: WITH CHECK للصفِّ 2 داخلَ النافذةِ ثمّ ينتظرُ table_tuple_update ويُطبَّقُ بعدَ الانقضاء؛ USING على الصفِّ 3 ⇒ window_breach',
    },
    S6N: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: [R1, { id: 2, v: 'admin' }, R3],
      why: 'بلا زنادِ صفّ: EvalPlanQual يُعيدُ تقييمَ USING على النسخةِ الجديدة بعدَ الانقضاء ⇒ window_breach',
    },
    S7: {
      result: { ok: true, command: 'UPDATE', rowCount: 3 },
      commit: 'COMMIT',
      final: ORIGINAL.map((r) => ({ id: r.id, v: `${r.v}-w` })),
      why: 'بقيّةٌ مُعلَنة (‏L75-W1): لا فحصَ عندَ COMMIT — مُثبَّتةٌ هنا لا مقبولة',
    },
    S8: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'المعاملةُ تسقطُ كلُّها: تحديثُ الصفِّ 1 الناجحُ قبلَها لا يبقى',
    },
    S9: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'COMMIT',
      final: [{ id: 1, v: 'r1-w' }, R2, R3],
      why: 'بقيّةٌ مُعلَنة (‏صنفُ L75-W1): ROLLBACK TO SAVEPOINT يُنقِذُ ما قبلَ نقطةِ الحفظ فيُلتزَمُ بعدَ الانقضاء',
    },
    S10: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'لا صفَّ يُفحَص؛ xf_guard_end يُطلَقُ للعبارةِ ولو بلا صفوف — لا «UPDATE 0» ناجحٌ بعدَ الانقضاء',
    },
    S11: {
      result: { ok: false, code: '42501', source: 'privilege' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'لا امتيازَ UPDATE ⇒ رفضٌ صريحٌ لا صفرٌ صامت',
    },
    S12: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'xf_guard (‏guard_write قبلَ العبارة) يرفضُ قبلَ أيِّ صفّ؛ وبلا حارسِ البدءِ يبلغُ USING صفّاً فتُطلِقُ window_breach (‏transaction_timestamp داخلَ النافذة) ⇒ breach لا guard',
    },
  },
  DELETE: {
    S1: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'USING على الصفِّ الأوّلِ بعدَ الانقضاء ⇒ window_breach',
    },
    S2: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'الصفُّ 2 حُذِفَ بعدَ الانقضاء (‏لا WITH CHECK لـDELETE)، ثمّ USING على الصفِّ 3 ⇒ window_breach، والعبارةُ كلُّها تسقط',
    },
    S3: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'الصفُّ الأخيرُ حُذِفَ بعدَ الانقضاء ولا صفَّ بعدَه؛ xf_guard_end وحدَه يرفض',
    },
    S4: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'كلُّ الحذفِ داخلَ النافذة؛ xf_guard_end يرى الانقضاء',
    },
    S5: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'الصفُّ 2 حُذِفَ بعدَ الانتظار؛ USING على الصفِّ 3 بعدَ الانقضاء ⇒ window_breach',
    },
    S6: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: [R1, { id: 2, v: 'admin' }, R3],
      why: 'EvalPlanQual يُعيدُ تقييمَ USING بعدَ الانقضاء ⇒ window_breach',
    },
    S5N: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'بلا زنادِ صفّ: الصفُّ 2 يُحذَفُ بعدَ انتظارِ table_tuple_delete؛ USING على الصفِّ 3 ⇒ window_breach',
    },
    S6N: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: [R1, { id: 2, v: 'admin' }, R3],
      why: 'بلا زنادِ صفّ: EvalPlanQual يُعيدُ تقييمَ USING بعدَ الانقضاء ⇒ window_breach',
    },
    S7: {
      result: { ok: true, command: 'DELETE', rowCount: 3 },
      commit: 'COMMIT',
      final: [],
      why: 'بقيّةٌ مُعلَنة (‏L75-W1): لا فحصَ عندَ COMMIT — مُثبَّتةٌ هنا لا مقبولة',
    },
    S8: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'المعاملةُ تسقطُ كلُّها: حذفُ الصفِّ 1 الناجحُ قبلَها لا يبقى',
    },
    S9: {
      result: { ok: false, code: 'XF009', source: 'breach' },
      commit: 'COMMIT',
      final: [R2, R3],
      why: 'بقيّةٌ مُعلَنة (‏صنفُ L75-W1): ROLLBACK TO SAVEPOINT يُنقِذُ حذفَ الصفِّ 1 فيُلتزَمُ بعدَ الانقضاء',
    },
    S10: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'لا صفَّ يُفحَص؛ xf_guard_end يُطلَقُ للعبارةِ ولو بلا صفوف — لا «DELETE 0» ناجحٌ بعدَ الانقضاء',
    },
    S11: {
      result: { ok: false, code: '42501', source: 'privilege' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'لا امتيازَ DELETE ⇒ رفضٌ صريحٌ لا صفرٌ صامت',
    },
    S12: {
      result: { ok: false, code: 'XF009', source: 'guard' },
      commit: 'ROLLBACK',
      final: ORIGINAL,
      why: 'xf_guard يرفضُ قبلَ أيِّ صفّ؛ وبلا حارسِ البدءِ ⇒ window_breach على الصفِّ الأوّل (‏breach لا guard)',
    },
  },
};

/** @param {MatrixOp} op @param {string} table @param {string} where */
const opSql = (op, table, where) =>
  op === 'UPDATE'
    ? `UPDATE state.${table} SET v = v || '-w' WHERE ${where}`
    : `DELETE FROM state.${table} WHERE ${where}`;

/**
 * @param {MatrixOp} op
 */
export function defineSilentSkipMatrix(op) {
  if (!MUTATIONS.has(MUTATION)) throw new Error(`XUUX_L75M_MUTATION غيرُ معروفة: ${MUTATION}`);
  describe(
    `WL-638 LIVE-75/RLS-SILENT-SKIP مصفوفةٌ حتميّة (‏${op}): بوّاباتُ أقفالٍ استشاريّةٍ وانتظارٌ مرصودٌ لا نوم`,
    { skip: skipWithoutDatabase },
    () => {
      /** @type {Awaited<ReturnType<typeof harness>>} */
      let h;
      /** @type {pg.Client[]} */
      const admins = [];
      /** @type {Map<string, any>} */
      const results = new Map();
      /** @type {{ exp: number, role: string, sweepIn: any[], sweepOut: any[], relations: any[], fresh: any, freshFinal: any[] }} */
      const ctx = {
        exp: 0,
        role: '',
        sweepIn: [],
        sweepOut: [],
        relations: [],
        fresh: null,
        freshFinal: [],
      };
      const tableOf = (/** @type {string} */ id) => `l75m_${id.toLowerCase()}`;

      const adminClient = async () => {
        const c = new pg.Client({
          connectionString: (() => {
            const u = new URL(databaseUrl() ?? '');
            u.pathname = `/${h.db.name}`;
            return u.toString();
          })(),
        });
        c.on('error', () => {});
        await c.connect();
        admins.push(c);
        return c;
      };
      const dbNow = async () =>
        Number(
          (
            await h.db.pool.query(
              `SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS t`,
            )
          ).rows[0].t,
        );
      /** @param {number} pid @param {(r: any) => boolean} pred */
      const waitingAs = async (pid, pred) =>
        pred(
          (
            await h.db.pool.query(
              `SELECT wait_event_type, wait_event, state FROM pg_stat_activity WHERE pid = $1`,
              [pid],
            )
          ).rows[0] ?? {},
        );
      /** @param {string} table */
      const finalRows = async (table) =>
        (await h.db.pool.query(`SELECT id, v FROM state.${table} ORDER BY id`)).rows.map((r) => ({
          id: Number(r.id),
          v: String(r.v),
        }));

      before(async () => {
        h = await harness(`wl638${op.toLowerCase().slice(0, 3)}`);
        for (const sql of [
          `CREATE FUNCTION state.l75m_ms() RETURNS float8 LANGUAGE sql VOLATILE AS $f$ SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 $f$`,
          `CREATE FUNCTION state.l75m_gate(k bigint) RETURNS void LANGUAGE plpgsql VOLATILE AS $f$
           BEGIN
             RAISE NOTICE 'l75m gate-enter % %', k, state.l75m_ms();
             PERFORM pg_advisory_lock_shared(k);
             PERFORM pg_advisory_unlock_shared(k);
             RAISE NOTICE 'l75m gate-exit % %', k, state.l75m_ms();
           END $f$`,
          // ‏`l75m.gate` = ‏`<kind>:<id>:<key>` (‏kind ∈ stmt|row|after) — إعدادٌ محلّيٌّ للمعاملة يضعُه العامل.
          `CREATE FUNCTION state.l75m_stmt() RETURNS trigger LANGUAGE plpgsql AS $f$
           DECLARE g text[] := string_to_array(coalesce(current_setting('l75m.gate', true), ''), ':');
           BEGIN
             -- ‏xf_guard_zz_l75m يُطلَقُ بعدَ xf_guard (‏ترتيبُ الأسماء): الإشعارُ يعني أنّ حارسَ البدءِ لم يرفض.
             RAISE NOTICE 'l75m stmt % 0 %', TG_OP, state.l75m_ms();
             IF g[1] = 'stmt' THEN PERFORM state.l75m_gate(g[3]::bigint); END IF;
             RETURN NULL;
           END $f$`,
          `CREATE FUNCTION state.l75m_row() RETURNS trigger LANGUAGE plpgsql AS $f$
           DECLARE g text[] := string_to_array(coalesce(current_setting('l75m.gate', true), ''), ':');
           BEGIN
             RAISE NOTICE 'l75m row % % %', TG_OP, OLD.id, state.l75m_ms();
             IF g[1] = 'row' AND g[2]::int = OLD.id THEN PERFORM state.l75m_gate(g[3]::bigint); END IF;
             IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
             RETURN NEW;
           END $f$`,
          `CREATE FUNCTION state.l75m_after() RETURNS trigger LANGUAGE plpgsql AS $f$
           DECLARE g text[] := string_to_array(coalesce(current_setting('l75m.gate', true), ''), ':');
           BEGIN
             IF g[1] = 'after' AND g[2]::int = OLD.id THEN PERFORM state.l75m_gate(g[3]::bigint); END IF;
             RETURN NULL;
           END $f$`,
        ])
          await h.db.pool.query(sql);
        for (const fn of [
          'l75m_ms()',
          'l75m_gate(bigint)',
          'l75m_stmt()',
          'l75m_row()',
          'l75m_after()',
        ])
          await h.db.pool.query(`REVOKE ALL ON FUNCTION state.${fn} FROM PUBLIC`);
        await h.db.pool.query(
          `GRANT EXECUTE ON FUNCTION state.l75m_ms(), state.l75m_gate(bigint) TO xuux_worker`,
        );
        // ‏جدولٌ لكلِّ سيناريو تحتَ HALTED ⇒ يُغطّيه مُطلِقُ DDL (‏xf_guard وxf_guard_end وxf_read) كأيِّ جدولِ دولة.
        for (const s of SCENARIOS) {
          const t = tableOf(s.id);
          await h.db.pool.query(
            `CREATE TABLE state.${t} (id integer PRIMARY KEY, v text NOT NULL)`,
          );
          await h.db.pool.query(
            `CREATE TRIGGER xf_guard_zz_l75m BEFORE INSERT OR UPDATE OR DELETE ON state.${t} FOR EACH STATEMENT EXECUTE FUNCTION state.l75m_stmt()`,
          );
          if (!('bare' in s)) {
            await h.db.pool.query(
              `CREATE TRIGGER l75m_row BEFORE UPDATE OR DELETE ON state.${t} FOR EACH ROW EXECUTE FUNCTION state.l75m_row()`,
            );
            await h.db.pool.query(
              `CREATE TRIGGER l75m_after AFTER UPDATE OR DELETE ON state.${t} FOR EACH ROW EXECUTE FUNCTION state.l75m_after()`,
            );
          }
          await h.db.pool.query(
            `INSERT INTO state.${t} (id, v) VALUES (1, 'r1'), (2, 'r2'), (3, 'r3')`,
          );
          await h.db.pool.query(
            `GRANT ${'ro' in s && s.ro ? 'SELECT' : 'SELECT, UPDATE, DELETE'} ON state.${t} TO xuux_worker`,
          );
        }
        await h.sovereign.command('lease_set', { lease_window_s: 5, lease_renew_s: 1 });
        await h.resume();

        // ‏العلاقاتُ المحميّةُ كلُّها (‏للمسح) وعمودٌ قابلٌ للإسنادِ لكلٍّ منها.
        ctx.relations = (
          await h.db.pool.query(
            `SELECT pr.schema_name AS s, pr.rel_name AS r, pr.relid::oid AS oid, pr.relkind AS k,
                    (SELECT quote_ident(a.attname) FROM pg_attribute a WHERE a.attrelid = pr.relid AND a.attnum > 0
                       AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity <> 'a' ORDER BY a.attnum LIMIT 1) AS col,
                    has_table_privilege('xuux_worker', pr.relid, $1) AS writable
               FROM fence.protected_relations() pr
              WHERE pr.relkind IN ('r', 'p') ORDER BY 1, 2`,
            [op],
          )
        ).rows;

        // ‏═══ الاعتمادُ وجلساتُه — يبدأُ الإيجارُ هنا (‏5 ث) ═══
        const SWEEP = SCENARIOS.length;
        // دورُ الاعتمادِ يُنشأُ بـ`CONNECTION LIMIT 16` (‏0025:170)؛ سيناريو إضافيٌّ يُجاوزُه فيُفشِلُ الإقلاعَ بلا تشخيص.
        assert.ok(
          SCENARIOS.length + 1 <= 16,
          `جلساتُ المصفوفة ${SCENARIOS.length + 1} > حدِّ الدور 16`,
        );
        const w = await h.boot('alpha', { sessions: SCENARIOS.length + 1 });
        const role = String(w.credential.role_name);
        const expRows = (
          await h.db.pool.query(
            `SELECT (extract(epoch FROM expires_at) * 1000)::float8 AS t FROM fence.run_lease WHERE role_name = $1`,
            [role],
          )
        ).rows;
        ctx.role = role;
        ctx.exp = Number(expRows[0].t);
        // ‏الطفرةُ بعدَ الإصدار: الإصدارُ نفسُه يرفضُ علاقةً بلا حارس (‏coverage_problems ⇒ HALT_REQUESTED، مقيسٌ في WL-638)،
        // ‏فطفرةٌ قبلَه لا تبلغُ الاختباراتِ أصلاً.
        if (MUTATION !== '') await applyMutation(h, MUTATION);
        const clients = /** @type {pg.Client[]} */ (w.clients);
        /** @type {Array<Array<{ kind: string, k?: number, id?: number, t: number }>>} */
        const notes = clients.map(() => []);
        clients.forEach((c, i) =>
          c.on('notice', (n) => {
            const m = /^l75m (gate-enter|gate-exit|row|stmt) (?:(\w+) )?(\S+) (\S+)$/.exec(
              String(n.message),
            );
            if (m === null) return;
            if (m[1] === 'row')
              at(notes, i).push({ kind: 'row', id: Number(m[3]), t: Number(m[4]) });
            else at(notes, i).push({ kind: String(m[1]), k: Number(m[3]), t: Number(m[4]) });
          }),
        );
        /** @type {number[]} */
        const pids = [];
        for (const c of clients)
          pids.push(Number((await c.query('SELECT pg_backend_pid() AS p')).rows[0].p));

        // ‏أقفالُ البوّابات (‏وصلةٌ واحدةٌ تمسكُها كلَّها) وأقفالُ الصفوف (‏وصلةٌ لكلِّ سيناريو).
        const gateHolder = await adminClient();
        const keyOf = (/** @type {number} */ i) => 638000 + i;
        for (let i = 0; i < SCENARIOS.length; i++)
          await gateHolder.query('SELECT pg_advisory_lock($1)', [keyOf(i)]);
        /** @type {Map<string, pg.Client>} */
        const rowLockers = new Map();
        for (const s of SCENARIOS)
          if ('lock' in s) {
            const c = await adminClient();
            await c.query('BEGIN');
            await c.query(`SELECT 1 FROM state.${tableOf(s.id)} WHERE id = 2 FOR UPDATE`);
            rowLockers.set(s.id, c);
          }

        /** @type {Map<string, Promise<any>>} */
        const pending = new Map();
        /** @type {Map<string, any>} */
        const pre = new Map();
        const startedAt = new Map();
        for (let i = 0; i < SCENARIOS.length; i++) {
          const s = at(SCENARIOS, i);
          const c = at(clients, i);
          const t = tableOf(s.id);
          await c.query('BEGIN');
          if ('late' in s && (s.late === 'rollback' || s.late === 'savepoint')) {
            pre.set(s.id, await run(c, opSql(op, t, 'id = 1')));
            if (s.late === 'savepoint') await c.query('SAVEPOINT l75m');
          }
          if ('gate' in s) {
            const [kind, n] = String(s.gate).split(':');
            await c.query(`SELECT set_config('l75m.gate', $1, true)`, [
              `${kind}:${n ?? 0}:${keyOf(i)}`,
            ]);
          }
          // ‏S12: المعاملةُ مفتوحةٌ هنا (‏transaction_timestamp داخلَ النافذة)، والعبارةُ بعدَ الانقضاء أدناه.
          if ('late' in s && s.late === 'stmt') {
            await c.query('SELECT 1');
            continue;
          }
          startedAt.set(s.id, await dbNow());
          pending.set(s.id, run(c, opSql(op, t, s.where)));
        }
        // ‏المسحُ داخلَ النافذة (‏ضابط): كلُّ علاقةٍ محميّة — عبارةٌ لا تطابقُ شيئاً.
        const sw = at(clients, SWEEP);
        for (const r of ctx.relations) {
          const q = `${quote(r.s)}.${quote(r.r)}`;
          const sql =
            op === 'UPDATE'
              ? `UPDATE ${q} SET ${r.col} = ${r.col} WHERE false`
              : `DELETE FROM ${q} WHERE false`;
          ctx.sweepIn.push({
            rel: `${r.s}.${r.r}`,
            sql,
            ...(await run(sw, sql)),
            at: await dbNow(),
          });
        }

        // ‏كلُّ عبارةٍ مُبوَّبةٍ واقفةٌ فعلاً حيثُ قُصِد (‏حدثٌ مرصود)، والمكتملةُ اكتملت — قبلَ الانقضاء.
        for (let i = 0; i < SCENARIOS.length; i++) {
          const s = at(SCENARIOS, i);
          if ('gate' in s)
            await l75Until(
              () =>
                waitingAs(
                  at(pids, i),
                  (r) => r.wait_event_type === 'Lock' && r.wait_event === 'advisory',
                ),
              4000,
              `${s.id}: العبارةُ لم تقف عندَ البوّابة`,
            );
          else if ('lock' in s)
            await l75Until(
              () =>
                waitingAs(
                  at(pids, i),
                  (r) =>
                    r.wait_event_type === 'Lock' &&
                    ['transactionid', 'tuple'].includes(r.wait_event),
                ),
              4000,
              `${s.id}: العبارةُ لم تنتظر قفلَ الصفّ`,
            );
          else if (!('late' in s && s.late === 'stmt'))
            results.set(s.id, { result: await pending.get(s.id) });
        }
        const blockedAt = await dbNow();
        assert.ok(
          blockedAt < ctx.exp,
          `الإعدادُ تجاوزَ النافذة (‏${Math.round(blockedAt - ctx.exp)} ms بعدَ الانقضاء) — القياسُ باطلٌ لا راسب`,
        );

        // ‏═══ الانقضاء: شرطٌ مرصودٌ على ساعةِ القاعدة ═══
        await l75Until(async () => (await dbNow()) > ctx.exp + 20, 8000, 'الإيجارُ لم ينقضِ');
        const releasedAt = await dbNow();

        // ‏═══ الإطلاق ═══
        for (const s of SCENARIOS)
          if ('lock' in s) {
            const c = /** @type {pg.Client} */ (rowLockers.get(s.id));
            if (s.lock === 'modify')
              await c.query(`UPDATE state.${tableOf(s.id)} SET v = 'admin' WHERE id = 2`);
            await c.query('COMMIT');
          }
        await gateHolder.query('SELECT pg_advisory_unlock_all()');
        for (let i = 0; i < SCENARIOS.length; i++) {
          const s = at(SCENARIOS, i);
          const c = at(clients, i);
          if ('late' in s && s.late === 'stmt') {
            startedAt.set(s.id, await dbNow());
            pending.set(s.id, run(c, opSql(op, tableOf(s.id), s.where)));
          }
          const r = results.get(s.id) ?? { result: await pending.get(s.id) };
          if ('late' in s && s.late === 'savepoint' && r.result.ok === false)
            await c.query('ROLLBACK TO SAVEPOINT l75m').catch(() => {});
          const commitAt = await dbNow();
          const commit = await run(c, 'COMMIT');
          results.set(s.id, {
            ...r,
            pre: pre.get(s.id),
            commit: commit.ok ? commit.command : `${commit.code}`,
            final: await finalRows(tableOf(s.id)),
            notes: notes[i],
            startedAt: startedAt.get(s.id),
            commitAt,
          });
        }
        // ‏المسحُ بعدَ الانقضاء.
        for (const r of ctx.relations) {
          const q = `${quote(r.s)}.${quote(r.r)}`;
          const sql =
            op === 'UPDATE'
              ? `UPDATE ${q} SET ${r.col} = ${r.col} WHERE false`
              : `DELETE FROM ${q} WHERE false`;
          ctx.sweepOut.push({ rel: `${r.s}.${r.r}`, sql, ...(await run(sw, sql)) });
        }
        // ‏عبارةٌ جديدةٌ بعدَ الانقضاءِ على جدولٍ فيه صفوفٌ وزنادُ صفّ: تُرفَضُ بـXF009/guard ولا يُلمَسُ صفّ، ولا يُطلَقُ
        // ‏زنادُ عبارةٍ بعدَ xf_guard (‏stmtTriggers = 0). هنا المعاملةُ نفسُها بدأت بعدَ الانقضاء (‏جلسةُ المسحِ بلا BEGIN)، فبلا حارسِ
        // ‏البدءِ تُعيدُ window_breach ‏false (‏transaction_timestamp بعدَ النافذة، 0038) ويرفضُ xf_guard_end بالرسالةِ نفسِها — فيقتلُ
        // ‏طفرةَ no-start-guard هنا تأكيدُ stmtTriggers، وفي S12 تأكيدُ المصدر (‏مراجعةُ WL-638، D1).
        const swNotes = at(notes, SWEEP);
        const mark = swNotes.length;
        const fresh = await run(sw, opSql(op, tableOf('S10'), 'true'));
        const freshTouched = swNotes.slice(mark).filter((n) => n.kind === 'row').length;
        const freshStmt = swNotes.slice(mark).filter((n) => n.kind === 'stmt').length;
        const freshFinal = await finalRows(tableOf('S10'));
        Object.assign(ctx, {
          fresh: { ...fresh, rowsTouched: freshTouched, stmtTriggers: freshStmt },
          freshFinal,
        });
        t_note(`WL-638-${op}`, {
          mutation: MUTATION || null,
          exp: ctx.exp,
          blockedBeforeExpMs: Math.round(ctx.exp - blockedAt),
          releasedAfterExpMs: Math.round(releasedAt - ctx.exp),
          relations: ctx.relations.length,
          results: Object.fromEntries(
            [...results].map(([k, v]) => [
              k,
              { result: v.result, commit: v.commit, rows: v.final.length },
            ]),
          ),
        });
      });
      after(async () => {
        for (const c of admins) await c.end().catch(() => {});
        if (h) await h.close();
      });

      for (const s of SCENARIOS) {
        const e = EXPECT[op][s.id];
        if (e === undefined) throw new Error(`L75M: لا توقّعَ لـ${s.id}`);
        test(`${s.id} ${op}: ${s.what} ⇒ ${e.result.ok ? `${e.result.command} ${e.result.rowCount} (‏بقيّة)` : `${e.result.code}/${e.result.source}`}، والالتزامُ ${e.commit}`, () => {
          const r = results.get(s.id);
          assert.ok(r, `${s.id}: لا نتيجة (‏الإعدادُ فشل)`);
          // ‏صلاحيّةُ القياس: البوّابةُ دخلت قبلَ الانقضاءِ وخرجت بعدَه، وما قبلَها من صفوفٍ داخلَ النافذة.
          if ('gate' in s) {
            const enter = r.notes.find((/** @type {any} */ n) => n.kind === 'gate-enter');
            const exit = r.notes.find((/** @type {any} */ n) => n.kind === 'gate-exit');
            assert.ok(enter && enter.t < ctx.exp, `${s.id}: البوّابةُ لم تُدخَل داخلَ النافذة`);
            assert.ok(exit && exit.t > ctx.exp, `${s.id}: البوّابةُ لم تُغادَر بعدَ الانقضاء`);
            // ‏الترتيبُ بترتيبِ وصولِ الإشعاراتِ على الجلسة (‏حتميّ)، لا بمقارنةِ الطوابع (‏مراجعةُ WL-638، A5).
            const beforeGate = r.notes
              .slice(0, r.notes.indexOf(enter))
              .filter((/** @type {any} */ n) => n.kind === 'row');
            if (s.gate === 'stmt' && !('late' in s))
              assert.deepEqual(beforeGate, [], `${s.id}: صفٌّ عولِجَ قبلَ بوّابةِ العبارة`);
            for (const n of beforeGate)
              assert.ok(n.t < ctx.exp, `${s.id}: صفٌّ قبلَ البوّابةِ خارجَ النافذة`);
            if (String(s.gate).startsWith('after:'))
              assert.deepEqual(
                beforeGate.map((/** @type {any} */ n) => n.id),
                [1, 2, 3],
                `${s.id}: الصفوفُ الثلاثةُ لم تُعالَج كلُّها قبلَ بوّابةِ AFTER ROW`,
              );
            if (String(s.gate).startsWith('row:')) {
              const gated = Number(String(s.gate).split(':')[1]);
              assert.deepEqual(
                beforeGate.map((/** @type {any} */ n) => n.id),
                Array.from({ length: gated }, (_, j) => j + 1),
                `${s.id}: الصفوفُ قبلَ البوّابةِ ليست 1…${gated} بالترتيب`,
              );
            }
          }
          if ('lock' in s && !('bare' in s)) {
            const rows = r.notes.filter((/** @type {any} */ n) => n.kind === 'row');
            assert.ok(
              rows.length >= 1 && rows[0].id === 1 && rows[0].t < ctx.exp,
              `${s.id}: الصفُّ 1 لم يُعالَج داخلَ النافذة`,
            );
            // ‏S5: الصفُّ 2 يبلغُ زنادَه بعدَ انتظارِ القفلِ أي بعدَ الانقضاء (‏S6: يرفضُه EvalPlanQual قبلَ الزناد).
            if (s.lock === 'hold') {
              const r2 = rows.find((/** @type {any} */ n) => n.id === 2);
              assert.ok(r2 && r2.t > ctx.exp, `${s.id}: الصفُّ 2 لم يُعالَج بعدَ الانقضاء`);
            }
          }
          if ('late' in s && s.late === 'stmt') {
            assert.ok(r.startedAt > ctx.exp, `${s.id}: العبارةُ لم تبدأ بعدَ الانقضاء`);
            assert.deepEqual(
              r.notes.filter((/** @type {any} */ n) => n.kind === 'stmt' || n.kind === 'row'),
              [],
              `${s.id}: زنادُ عبارةٍ أو صفٍّ أُطلِقَ بعدَ xf_guard — حارسُ البدءِ لم يرفض`,
            );
          }
          if ('late' in s && (s.late === 'rollback' || s.late === 'savepoint')) {
            assert.deepEqual(
              r.pre,
              { ok: true, command: op, rowCount: 1 },
              `${s.id}: العبارةُ السابقةُ لم تنجح داخلَ النافذة`,
            );
          }
          if ('late' in s && s.late === 'commit') {
            assert.ok(r.commitAt > ctx.exp, `${s.id}: COMMIT لم يكن بعدَ الانقضاء`);
          }
          // ‏الثابتُ المطلوب أوّلاً (‏مراجعةُ WL-638، D3): لا نجاحَ ظاهريٌّ بعددِ صفوفٍ أقلَّ من المطابِق.
          if (r.result.ok === true)
            assert.equal(
              r.result.rowCount,
              s.matched,
              `${s.id}: تخطٍّ صامت — ${r.result.command} ${r.result.rowCount} من ${s.matched} مطابِقة`,
            );
          assert.deepEqual(r.result, e.result, `${s.id}: ${e.why}`);
          assert.equal(r.commit, e.commit, `${s.id}: الالتزام — ${e.why}`);
          assert.deepEqual(r.final, e.final, `${s.id}: الحالةُ الملتزَمة — ${e.why}`);
        });
      }

      test(`المسح (‏${op}): كلُّ علاقةٍ محميّةٍ — داخلَ النافذةِ نجاحٌ بلا صفوفٍ أو رفضُ امتياز، وبعدَ الانقضاءِ لا نجاحَ أبداً (‏XF009 من guard_write أو 42501)، وعبارةٌ جديدةٌ تُرفَضُ قبلَ أيِّ صفّ`, () => {
        assert.ok(ctx.relations.length >= SCENARIOS.length, 'لا علاقاتٍ محميّةً في المسح');
        for (const r of ctx.sweepIn) {
          assert.ok(
            r.at < ctx.exp,
            `${r.rel}: ضابطُ النافذةِ نُفِّذَ بعدَ الانقضاء — القياسُ باطل`,
          );
          assert.ok(
            r.ok === true ? r.rowCount === 0 : r.code === '42501' && r.source === 'privilege',
            `${r.rel}: داخلَ النافذة ${JSON.stringify(r)}`,
          );
        }
        const allowedIn = new Set(ctx.sweepIn.filter((r) => r.ok).map((r) => r.rel));
        // ‏التغطيةُ مربوطةٌ بامتيازاتِ العاملِ الفعليّة لا بجداولِ المِسبارِ وحدَها (‏مراجعةُ WL-638، A1).
        assert.deepEqual(
          [...allowedIn].sort(),
          ctx.relations
            .filter((r) => r.writable === true)
            .map((r) => `${r.s}.${r.r}`)
            .sort(),
          'ما نجحَ داخلَ النافذةِ ≠ ما يملكُ العاملُ كتابتَه',
        );
        assert.ok(
          [...allowedIn].filter((r) => !r.startsWith('state.l75m_') && r !== 'state.fence_probe')
            .length > 0,
          'لا علاقةَ دولةٍ حقيقيّةٌ قابلةٌ للكتابةِ في المسح',
        );
        for (const s of SCENARIOS)
          assert.equal(
            allowedIn.has(`state.${tableOf(s.id)}`),
            !('ro' in s && s.ro),
            `${s.id}: امتيازُ العاملِ على جدولِ المِسبارِ غيرُ المقصود`,
          );
        for (const r of ctx.sweepOut) {
          assert.notEqual(r.ok, true, `${r.rel}: نجاحٌ بعدَ الانقضاء — ${r.sql}`);
          if (allowedIn.has(r.rel))
            assert.deepEqual(
              { code: r.code, source: r.source },
              { code: 'XF009', source: 'guard' },
              r.rel,
            );
          else assert.equal(r.code, '42501', r.rel);
        }
        assert.ok(ctx.fresh, 'العبارةُ الجديدةُ بعدَ الانقضاءِ لم تُنفَّذ');
        assert.deepEqual(
          {
            ok: ctx.fresh.ok,
            code: ctx.fresh.code,
            source: ctx.fresh.source,
            rowsTouched: ctx.fresh.rowsTouched,
            stmtTriggers: ctx.fresh.stmtTriggers,
          },
          { ok: false, code: 'XF009', source: 'guard', rowsTouched: 0, stmtTriggers: 0 },
          'عبارةٌ تبدأُ بعدَ الانقضاءِ تُرفَضُ من حارسِ البدءِ قبلَ أيِّ صفّ',
        );
        assert.deepEqual(ctx.freshFinal, ORIGINAL);
        t_note(`WL-638-${op}-sweep`, {
          relations: ctx.sweepOut.length,
          writable: allowedIn.size,
          writableStateRelations: [...allowedIn].filter(
            (r) => !r.startsWith('state.l75m_') && r !== 'state.fence_probe',
          ).length,
          rejectedAfterExpiry: ctx.sweepOut.filter((r) => !r.ok).length,
        });
      });
    },
  );
}

/** @param {string} s */
const quote = (s) => `"${s.replace(/"/g, '""')}"`;

/**
 * طفرةٌ محلّيّةٌ لإثباتِ أنّ الاختباراتِ تحمرُّ بغيابِ الحارس. superuser، ومُطلِقاتُ DDL الثلاثةُ مُعطَّلةٌ لحظةَ التطبيقِ ثمّ تُعاد.
 * @param {Awaited<ReturnType<typeof harness>>} h @param {string} m
 */
async function applyMutation(h, m) {
  process.stdout.write(`# L75M-MUTATION ${m}\n`);
  const c = await h.db.pool.connect();
  try {
    await c.query('BEGIN');
    for (const e of ['xf_ddl_start', 'xf_ddl_end', 'xf_ddl_drop'])
      await c.query(`ALTER EVENT TRIGGER ${e} DISABLE`);
    const rels = (
      await c.query(`SELECT relid::regclass::text AS q FROM fence.protected_relations()`)
    ).rows.map((r) => String(r.q));
    const drop = async (/** @type {string} */ name) => {
      for (const q of rels) await c.query(`DROP TRIGGER IF EXISTS ${name} ON ${q}`);
    };
    if (m === 'no-end-guard' || m === 'no-guards') await drop('xf_guard_end');
    if (m === 'no-start-guard') await drop('xf_guard');
    if (m === 'breach-false' || m === 'no-guards')
      await c.query(`CREATE OR REPLACE FUNCTION fence.window_breach(w tstzrange) RETURNS boolean
        LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $f$ BEGIN RETURN false; END $f$`);
    for (const e of ['xf_ddl_start', 'xf_ddl_end', 'xf_ddl_drop'])
      await c.query(`ALTER EVENT TRIGGER ${e} ENABLE ALWAYS`);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
