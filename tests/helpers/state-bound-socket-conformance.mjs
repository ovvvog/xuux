// tests/helpers/state-bound-socket-conformance.mjs
//
// `WL-673` (‏`R3-A-01`/`EXT-6`): عقدُ المقبسِ المربوطِ بالحالةِ **مستقلّاً عن المصدر**.
// أيُّ موائمٍ إنتاجيٍّ يُكتَبُ بعدَ قرارِ المالكِ (‏W-B أو W-A أو W-C أو L أو HSM أو Q) يجبُ أن
// يمرَّ بهذا الفحصِ قبلَ أن يُذكَرَ اسمُه في `SUPPORTED_FRESHNESS_BACKENDS`. الفحصُ يُرجِعُ قائمةَ
// مخالفاتٍ مسمّاةٍ لا يرفعُ — كي يُقاسَ على موائماتٍ مكسورةٍ عمداً (‏طفرات) أنّه يكشفُها.
//
// **ما لا يفعلُه:** لا يثبتُ أنّ مصدراً بعينِه يقاومُ الاسترجاعَ على عتادٍ حقيقيّ. ذاك قياسُ
// المستوى 3/4 في `docs/decisions/RISK-0054-freshness-source-decision.md` §8. هذا شرطٌ لازمٌ لا كافٍ.

import { createHash } from 'node:crypto';
import {
  FreshnessAdvanceError,
  isStateBoundFreshnessSocket,
} from '../../src/root-of-trust/freshness-socket.mjs';

/**
 * @typedef {import('../../src/root-of-trust/freshness-socket.mjs').StateBoundReading} Reading
 * @typedef {import('../../src/root-of-trust/freshness-socket.mjs').StateBoundFreshnessSocket} Socket
 * @typedef {{ open(): Promise<Socket>, reopen?: () => Promise<Socket> }} SocketFactory
 *   ‏`open` يُنشئُ مرجعاً جديداً على حالِ البدء؛ و`reopen` (‏إن وُجدَ) يفتحُ **المرجعَ نفسَه** من
 *   جديد كما بعدَ إعادةِ تشغيلِ العمليّة — وغيابُه يعني أنّ الموائمَ لا يدّعي الدوام.
 */

/**
 * @param {Socket} socket
 * @param {Reading} from
 * @param {Reading} to
 * @returns {Promise<{ ok: Reading } | { code: string } | { unknown: string }>}
 */
async function attempt(socket, from, to) {
  try {
    return { ok: await socket.advanceState(from, to) };
  } catch (error) {
    if (error instanceof FreshnessAdvanceError) return { code: error.code };
    return { unknown: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * مرساةٌ اختباريّةٌ بصيغةِ تجزئةِ الحالة (‏SHA-256 hex) — الصيغةُ التي يقبلُها كلُّ مرجع؛ والعتادُ
 * قد لا يقبلُ غيرَها (‏مجسُّ NV يرمّزُها في 33 بايتاً).
 * @param {string} label
 */
const A = (label) => createHash('sha256').update(`wl-673:${label}`).digest('hex');

/** @param {Reading} a @param {Reading} b */
const same = (a, b) => a.epoch === b.epoch && a.anchor === b.anchor;

/**
 * يفحصُ العقدَ على موائم. كلُّ بندٍ يبدأُ بمرجعٍ جديد (‏`open`) كي لا يُخفيَ بندٌ عيبَ آخر.
 * @param {SocketFactory} factory
 * @returns {Promise<string[]>} أسماءُ البنودِ المخالَفة (‏فارغةٌ = مطابق)
 */
export async function checkStateBoundContract(factory) {
  /** @type {string[]} */
  const violations = [];
  const fail = (/** @type {string} */ name, /** @type {string} */ detail) =>
    violations.push(`${name}: ${detail}`);

  // C1 — الشكل: مقبسٌ مربوطٌ بالحالةِ بالعَلَمِ والدالّتين، وقراءةٌ بعهدٍ `bigint` ≥ 0 ومرساةٍ غيرِ فارغة.
  {
    const s = await factory.open();
    if (!isStateBoundFreshnessSocket(s)) fail('C1-shape', 'ليس StateBoundFreshnessSocket');
    const r = await s.read();
    if (typeof r.epoch !== 'bigint' || r.epoch < 0n) fail('C1-shape', 'العهدُ ليس bigint ≥ 0');
    if (typeof r.anchor !== 'string' || r.anchor === '') fail('C1-shape', 'المرساةُ فارغة');
  }

  // C2 — التقدّمُ المشروع: من `(e, A)` إلى `(e+1, B)` ينجحُ ويُرجِعُه، والقراءةُ بعدَه هي هو.
  {
    const s = await factory.open();
    const cur = await s.read();
    const next = { epoch: cur.epoch + 1n, anchor: A(`c2-${cur.epoch + 1n}`) };
    const res = await attempt(s, cur, next);
    if (!('ok' in res) || !same(res.ok, next)) fail('C2-advance', JSON.stringify(res, bigintJson));
    else if (!same(await s.read(), next)) fail('C2-advance', 'القراءةُ بعدَ التقدّمِ ليست الهدف');
  }

  // C3 — عدمُ الأثرِ الثاني: النداءُ نفسُه بعدَ نجاحٍ يُرجِعُ الهدفَ ولا يتقدّمُ مرّةً أخرى.
  {
    const s = await factory.open();
    const cur = await s.read();
    const next = { epoch: cur.epoch + 1n, anchor: A('c3') };
    await attempt(s, cur, next);
    const again = await attempt(s, cur, next);
    const after = await s.read();
    if (!('ok' in again) || !same(again.ok, next))
      fail('C3-idempotent', 'التكرارُ لم يُرجِعِ الهدف');
    if (!same(after, next)) fail('C3-idempotent', `تقدّمَ ثانيةً إلى ${after.epoch}`);
  }

  // C4 — انشقاقُ العهدِ نفسِه: `from` بالعهدِ الحاليِّ ومرساةٍ أخرى ⇒ رفضٌ مسمّى، والمرجعُ لم يتغيّر.
  {
    const s = await factory.open();
    const cur = await s.read();
    const res = await attempt(
      s,
      { epoch: cur.epoch, anchor: A(`forged-${cur.anchor}`) },
      { epoch: cur.epoch + 1n, anchor: A('c4') },
    );
    if (!('code' in res) || res.code !== 'FRESHNESS_SAME_EPOCH_FORK')
      fail('C4-fork', JSON.stringify(res, bigintJson));
    if (!same(await s.read(), cur)) fail('C4-fork', 'المرجعُ تغيّرَ بعدَ الرفض');
  }

  // C5 — انتقالٌ قديم: بعدَ التقدّمِ إلى `(e+1, B)` طلبُ `(e → e+1, C)` ⇒ STALE، والمرجعُ باقٍ على B.
  //       هذا جوهرُ مقاومةِ الاسترجاع: لقطةٌ قديمةٌ لا تُكمِلُ مسارَها فوقَ مرجعٍ تقدّم.
  {
    const s = await factory.open();
    const cur = await s.read();
    const b = { epoch: cur.epoch + 1n, anchor: A('c5-b') };
    await attempt(s, cur, b);
    const res = await attempt(s, cur, { epoch: cur.epoch + 1n, anchor: A('c5-c') });
    if (!('code' in res) || res.code !== 'FRESHNESS_STALE_TRANSITION')
      fail('C5-stale', JSON.stringify(res, bigintJson));
    if (!same(await s.read(), b)) fail('C5-stale', 'المرجعُ تغيّرَ بعدَ الرفض');
  }

  // C6 — مرجعٌ متأخّر: `from` أحدثُ من المرجع ⇒ REFERENCE_BEHIND (‏لا «يلحقُ» المرجعُ بما يُدّعى).
  {
    const s = await factory.open();
    const cur = await s.read();
    const res = await attempt(
      s,
      { epoch: cur.epoch + 5n, anchor: A('ahead') },
      { epoch: cur.epoch + 6n, anchor: A('c6') },
    );
    if (!('code' in res) || res.code !== 'FRESHNESS_REFERENCE_BEHIND')
      fail('C6-behind', JSON.stringify(res, bigintJson));
    if (!same(await s.read(), cur)) fail('C6-behind', 'المرجعُ تغيّرَ بعدَ الرفض');
  }

  // C7 — شكلٌ غيرُ صالح: قفزةُ عهدين، أو مرساةٌ فارغة ⇒ INVALID، والمرجعُ لم يتغيّر.
  {
    const s = await factory.open();
    const cur = await s.read();
    for (const to of [
      { epoch: cur.epoch + 2n, anchor: A('skip') },
      { epoch: cur.epoch + 1n, anchor: '' },
    ]) {
      const res = await attempt(s, cur, to);
      if (!('code' in res) || res.code !== 'FRESHNESS_ADVANCE_INVALID')
        fail('C7-invalid', JSON.stringify(res, bigintJson));
    }
    if (!same(await s.read(), cur)) fail('C7-invalid', 'المرجعُ تغيّرَ بعدَ الرفض');
  }

  // C8 — كاتبانِ من العهدِ نفسِه بهدفين مختلفين: يفوزُ واحدٌ بالضبط، والآخرُ رفضٌ مسمّى.
  {
    const s = await factory.open();
    const cur = await s.read();
    const [x, y] = await Promise.all([
      attempt(s, cur, { epoch: cur.epoch + 1n, anchor: A('c8-x') }),
      attempt(s, cur, { epoch: cur.epoch + 1n, anchor: A('c8-y') }),
    ]);
    const wins = [x, y].filter((r) => 'ok' in r).length;
    const named = [x, y].filter((r) => 'code' in r).length;
    if (wins !== 1 || named !== 1) fail('C8-race', `فائزون=${wins} رفضٌ مسمّى=${named}`);
  }

  // C9 — الرتابةُ عبرَ سلسلة: عشرون تقدّماً متتالياً لا يعودُ فيها العهدُ ولا يُفقَدُ واحد.
  {
    const s = await factory.open();
    let cur = await s.read();
    const start = cur.epoch;
    for (let i = 0; i < 20; i += 1) {
      const next = { epoch: cur.epoch + 1n, anchor: A(`c9-${i}`) };
      const res = await attempt(s, cur, next);
      if (!('ok' in res)) {
        fail('C9-monotonic', `توقّفَ عندَ ${i}: ${JSON.stringify(res, bigintJson)}`);
        break;
      }
      cur = await s.read();
    }
    if (cur.epoch !== start + 20n) fail('C9-monotonic', `${start}→${cur.epoch} لا +20`);
  }

  // C10 — الدوام (‏إن ادّعاه الموائم): المرجعُ المفتوحُ من جديدٍ يرى آخرَ تقدّم، ولا يقبلُ القديم.
  if (typeof factory.reopen === 'function') {
    const s = await factory.open();
    const cur = await s.read();
    const next = { epoch: cur.epoch + 1n, anchor: A('c10') };
    await attempt(s, cur, next);
    const t = await factory.reopen();
    if (!same(await t.read(), next)) fail('C10-durable', 'إعادةُ الفتحِ لا ترى آخرَ تقدّم');
    const res = await attempt(t, cur, { epoch: cur.epoch + 1n, anchor: A('c10-old') });
    if (!('code' in res)) fail('C10-durable', 'بعدَ إعادةِ الفتحِ قُبِلَ انتقالٌ قديم');
  }

  return violations;
}

/**
 * هل يُقبَلُ الموائمُ مصدراً إنتاجيّاً؟ شرطٌ على الشكلِ وحدَه — لا يُغني عن قياسِ العتاد.
 * @param {unknown} socket
 * @param {SocketFactory} factory
 * @returns {string[]} أسبابُ الرفض (‏فارغةٌ = مقبولُ الشكل)
 */
export function productionAdmissibility(socket, factory) {
  /** @type {string[]} */
  const reasons = [];
  if (!isStateBoundFreshnessSocket(socket)) reasons.push('not-state-bound');
  const flags = /** @type {Record<string, unknown>} */ (socket ?? {});
  if (flags.testFixture === true) reasons.push('testFixture');
  if (flags.simulationOnly === true) reasons.push('simulationOnly');
  if (typeof factory.reopen !== 'function') reasons.push('not-durable');
  return reasons;
}

/** @param {string} _k @param {unknown} v */
function bigintJson(_k, v) {
  return typeof v === 'bigint' ? `${v}n` : v;
}
