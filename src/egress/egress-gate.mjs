/**
 * بوابة الخروج الخارجي — M6.05
 *
 * العيب الذي تعالجه: القدرة `network:egress` كانت **معلَنة** في كتالوج القدرات
 * وفي كتالوج الأفعال (`external-egress` في `config/policies.yaml`) بلا مسارٍ
 * واحدٍ ينفّذها. ومعنى ذلك أن أي وحدة تستدعي `fetch` مباشرة تُخرج بيانات خارج
 * حدود الدولة بلا قرار ولا سجل ولا حدّ معدّل — أي أن الإعلان كان توثيقاً لا حاجزاً.
 *
 * فالبوابة **المسار الوحيد** للخروج: لا تملك الوحدات ناقلاً خاصاً، بل تُمرَّر
 * حِزمتها هنا فتُقاس ثم تُقيَّم ثم تُسجَّل ثم تُنقل. والترتيب مقصود:
 *
 *   1. **الجهة** تُطابَق بسجلٍ معلَن أولاً: جهةٌ مجهولة تُرفض قبل أن يُقرأ محتوى
 *      الحِزمة، فلا يصير الرفض نفسه قناةً تُسرّب حجم البيانات إلى الخارج.
 *   2. **الحجم** يُقاس قبل التفويض: حِزمةٌ فوق الحدّ تُرفض بلا استهلاك حصّة.
 *   3. **حدّ المعدّل** يُحسب على الفاعل في نافذة زمنية: بغيره يصير الخروج
 *      المأذون قناةَ استنزافٍ بطلباتٍ صغيرة متتابعة، كلٌّ منها مأذون.
 *   4. **التفويض** عبر نقطة التفويض وحدها (`external-egress` فعلٌ حسّاس)، فتسري
 *      عليه سياسة منع المصنَّف الحسّاس وسياسة الجهات المعتمدة وحصّة البايتات.
 *   5. **التذكرة تُستهلَك في لحظة النقل** (`verify`) لا قبله بدقائق: إذنٌ مُصدَر
 *      ثم محفوظ لاستخدامٍ لاحق رخصةٌ دائمة، والمطلوب إذنٌ لحظي لمرّة واحدة.
 *   6. **السجل يُكتب في الحالتين**: الرفض يُسجَّل كما يُسجَّل النقل، وإلا صار سجل
 *      الخروج سجلَ النجاح فقط فلا يُرى الاعتداء.
 *
 * حدود معلنة:
 *   - البوابة لا تُشفّر الحمولة ولا تفحص محتواها. **والتصنيفُ لا يُؤخَذُ من المُنادي
 *     وحدَه** (‏`R5-B-05`، `WL-275`): ادّعاؤه يرفعُ ولا يُخفِّضُ. فإن وُصِلَ مُصنِّفٌ
 *     (`classifier`) قُرئَ التصنيفُ المسجَّلُ للمورد وغلبَ الادّعاءَ الأدنى، وموردٌ بلا
 *     تسجيلٍ يُرفَضُ؛ وبلا مُصنِّفٍ لا يَنزلُ الادّعاءُ دونَ `internal`، والمُصنِّفُ
 *     **إلزاميٌّ في الإنتاجِ** عندَ البناءِ. وتصنيفٌ لا يعرفُه السلّمُ يُرفَضُ.
 *   - عدّاد المعدّل في الذاكرة: يُصفَّر بإعادة التشغيل، فهو حدٌّ لعمليةٍ واحدة لا
 *     حدٌّ موزَّع. الحصّة الدائمة مسؤولية دفتر الحصص في نقطة التفويض.
 *   - البوابة لا تمنع وحدةً تستدعي `fetch` بنفسها؛ منعُ ذلك عزلٌ حقيقي (M6.04)
 *     وهو منفَّذٌ في WL-024. الحاجز هنا تنظيميٌّ في الشيفرة لا حاجز نواة.
 */

import { randomUUID } from 'node:crypto';
import { loadClassificationLattice } from '../data/classification.mjs';
import { isProductionRuntime } from '../root-of-trust/production-boot.mjs';
import { reportAwaitingSeal } from '../governance/quarantine.mjs';

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_CALLS_PER_WINDOW = 30;
const DEFAULT_MAX_PAYLOAD_BYTES = 1_048_576;

/** فعل الخروج كما هو معلَن في كتالوج الأفعال؛ يُفوَّض ويُتحقَّق من تذكرته هنا. */
export const EGRESS_ACTION = 'external-egress';

export const EGRESS_ERRORS = Object.freeze({
  DEPENDENCY_MISSING: 'EGRESS_DEPENDENCY_MISSING',
  DESTINATION_UNKNOWN: 'EGRESS_DESTINATION_UNKNOWN',
  PAYLOAD_TOO_LARGE: 'EGRESS_PAYLOAD_TOO_LARGE',
  RATE_LIMIT_EXCEEDED: 'EGRESS_RATE_LIMIT_EXCEEDED',
  NOT_AUTHORIZED: 'EGRESS_NOT_AUTHORIZED',
  TICKET_INVALID: 'EGRESS_TICKET_INVALID',
  TRANSPORT_FAILED: 'EGRESS_TRANSPORT_FAILED',
  CLASSIFICATION_UNKNOWN: 'EGRESS_CLASSIFICATION_UNKNOWN',
  CLASSIFICATION_UNRECORDED: 'EGRESS_CLASSIFICATION_UNRECORDED',
  CLASSIFIER_REQUIRED_IN_PRODUCTION: 'EGRESS_CLASSIFIER_REQUIRED_IN_PRODUCTION',
  CLASSIFICATION_SEALED: 'EGRESS_CLASSIFICATION_SEALED',
  REQUEST_INVALID: 'EGRESS_REQUEST_INVALID',
});

/**
 * مصدرُ التصنيفِ المسجَّلِ للمورد (‏`R5-B-05`). يُعيدُ التصنيفَ كما سُجِّلَ أو `null`
 * إن لم يُسجَّلِ المورد.
 * @typedef {{ classificationOf: (resourceId: string) => string | null | Promise<string | null> }} EgressClassifier
 */

/** أدنى ما يُقبَلُ من ادّعاءٍ بلا مصدرٍ يؤكِّدُه: المُنادي لا يُعلِنُ ما يملكُه عامّاً. */
const UNCONFIRMED_FLOOR = 'internal';

/** خطأ مُسمّى: البوابات والأتمتة تقرأ الرمز، والنص العربي للقارئ البشري. */
export class EgressError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [detail]
   */
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'EgressError';
    /** @type {string} */
    this.code = code;
    /** @type {Record<string, unknown>} */
    this.detail = detail;
  }
}

/**
 * @typedef {object} EgressDestination
 * @property {string} id معرّف الجهة كما تقرؤه السياسة في `context.destination`.
 * @property {string} uri العنوان المعلَن للجهة.
 * @property {string} purpose الغرض المعلَن؛ يُسجَّل مع كل نقل.
 * @property {string} [caFile] **مسارُ** جهةِ الإصدارِ الموثوقةِ لهذه الجهة (‏`WL-686`/S-5): جذرُ الثقةِ
 *   مربوطٌ بالجهةِ المسجَّلةِ لا يختارُه المُنادي.
 */

/**
 * @typedef {object} EgressRequest
 * @property {import('../policy/model.mjs').PolicyActor} actor
 * @property {string} destination
 * @property {string | Uint8Array} payload
 * @property {string} [classification] تصنيف البيانات: `public` أو `internal` أو `sensitive` أو `secret`.
 * @property {string} [resourceId] معرّف المورد المُخرَج؛ يُبنى منه مفتاح المورد.
 * @property {Record<string, unknown>} [context] سياق إضافي يُدمج في طلب التفويض.
 * @property {{ headers?: Record<string, string> } & Record<string, unknown>} [envelope] ظرفُ النقل
 *   (‏`WL-686`): ما يلزمُ الناقلَ وليس بياناتٍ — يُمرَّرُ إلى الناقلِ كما هو ولا يُكتَبُ في السجلّ.
 *   **وترويساتُه تُقاسُ مع الحمولة** لأنّها تخرجُ معها: ظرفٌ لا يُقاسُ قناةُ إخراجٍ بلا حدّ.
 */

/** حقولُ الظرفِ المعروفةُ وحدَها (‏`WL-686`/R-3)؛ وغيرُها رفضٌ لا تمريرٌ صامت. */
const ENVELOPE_FIELDS = new Set(['headers', 'expectedUri', 'caFile', 'signal', 'maxResponseBytes']);

/**
 * قيمةُ خاصّيّةٍ ذاتيّةٍ **بياناتٍ لا مُحصِّلاً** (‏R-3): المُحصِّلُ يُعيدُ قيمةً عندَ القياسِ وأخرى عندَ النقل.
 * @param {object} obj
 * @param {PropertyKey} key
 * @returns {{ ok: true, value: unknown } | { ok: false }}
 */
function ownDataValue(obj, key) {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (d === undefined || !('value' in d)) return { ok: false };
  return { ok: true, value: d.value };
}

/**
 * لقطةٌ واحدةٌ للحمولةِ والظرف (‏`WL-686`/R-3، زمنُ الفحصِ وزمنُ الاستعمال): ما يُقاسُ ويُخصَمُ ويُسجَّلُ هو
 * **نفسُه** ما يُنقَل. الحمولةُ نصٌّ أو `Uint8Array` يُنسَخُ إلى `Buffer`؛ وغيرُهما (‏كائنٌ بـ`toString` متقلِّب) رفض.
 * والظرفُ نسخةٌ بلا نموذجٍ مجمَّدةٌ من خاصّيّاتٍ ذاتيّةٍ بياناتٍ لا مُحصِّلات، وترويساتُه نصوصٌ ذاتيّة.
 * @param {unknown} payload
 * @param {unknown} envelope
 * @returns {{ ok: true, payload: string | Buffer, envelope: Record<string, unknown> | undefined } | { ok: false, reason: string }}
 */
function snapshotOutgoing(payload, envelope) {
  /** @type {string | Buffer} */
  let body;
  if (typeof payload === 'string') body = payload;
  else if (payload instanceof Uint8Array) body = Buffer.from(payload);
  else
    return {
      ok: false,
      reason: 'الحمولةُ ليست نصّاً ولا Uint8Array؛ ما يُقاسُ يجبُ أن يكونَ ما يُنقَل.',
    };
  if (envelope === undefined) return { ok: true, payload: body, envelope: undefined };
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
    return { ok: false, reason: 'الظرفُ ليس كائناً.' };
  }
  /** @type {Record<string, unknown>} */
  const copy = Object.create(null);
  for (const key of Reflect.ownKeys(envelope)) {
    if (typeof key !== 'string' || !ENVELOPE_FIELDS.has(key)) {
      return { ok: false, reason: `حقلٌ غيرُ معروفٍ في الظرف: ${String(key)}` };
    }
    const read = ownDataValue(envelope, key);
    if (!read.ok) return { ok: false, reason: `حقلُ الظرفِ ${key} مُحصِّلٌ لا قيمة.` };
    if (read.value === undefined) continue;
    if (key === 'headers') {
      const headers = read.value;
      if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
        return { ok: false, reason: 'ترويساتُ الظرفِ ليست كائناً.' };
      }
      /** @type {Record<string, string>} */
      const h = Object.create(null);
      for (const name of Reflect.ownKeys(headers)) {
        const v = typeof name === 'string' ? ownDataValue(headers, name) : { ok: false };
        if (!v.ok || typeof (/** @type {{ value: unknown }} */ (v).value) !== 'string') {
          return { ok: false, reason: `ترويسةٌ ليست نصّاً ذاتيّاً: ${String(name)}` };
        }
        h[/** @type {string} */ (name)] = /** @type {string} */ (
          /** @type {{ value: unknown }} */ (v).value
        );
      }
      copy.headers = Object.freeze(h);
    } else if (key === 'signal') {
      if (!(read.value instanceof globalThis.AbortSignal))
        return { ok: false, reason: 'إشارةُ الظرفِ ليست AbortSignal.' };
      copy.signal = read.value;
    } else if (key === 'maxResponseBytes') {
      if (typeof read.value !== 'number') return { ok: false, reason: 'حدُّ الردِّ ليس عدداً.' };
      copy.maxResponseBytes = read.value;
    } else {
      if (typeof read.value !== 'string')
        return { ok: false, reason: `حقلُ الظرفِ ${key} ليس نصّاً.` };
      copy[key] = read.value;
    }
  }
  return { ok: true, payload: body, envelope: Object.freeze(copy) };
}

export class EgressGate {
  /** علامةٌ خاصّةٌ لا تُزوَّر (‏`WL-686`/S-1): `Object.create(EgressGate.prototype)` لا يحملُها. */
  #genuine = true;

  /** @type {Map<string, EgressDestination>} سجلُّ الجهاتِ — خاصٌّ لا يُعادُ توجيهُه بعدَ البناء. */
  #destinations = new Map();

  // R-1 (‏`WL-686`، إعادةُ المراجعةِ الأمنيّة): **كلُّ** اعتماديّةٍ وحالةٍ خاصّة. `Object.freeze(this)` سطحيٌّ؛
  // فحقلٌ عامٌّ يحملُ كائناً (‏نقطةَ التفويضِ أو السجلَّ أو خريطةَ المحاولات) كانَ يُبدَّلُ ما بداخلِه بعدَ البناء
  // فيخرجُ من بوابةٍ حقيقيّةٍ بلا تفويضٍ ولا حصّةٍ ولا أثر. والحقلُ الخاصُّ لا يبلغُه من يحملُ البوابة.
  /** @type {EgressClassifier | null} */ #classifier;
  /** @type {import('../data/classification.mjs').ClassificationLattice} */ #lattice;
  /** @type {import('../policy/enforcement-point.mjs').EnforcementPoint} */ #enforcementPoint;
  /** @type {{ append: (type: string, actor: string, payload: object) => unknown }} */ #log;
  /** @type {{ append: (type: string, actor: string, payload: object) => unknown }} سجلُّ قيدِ المحاولة: `appendSealed` إن وُجِد وإلا `append` (‏`WL-691`/B1) */ #attemptLog;
  /** @type {(record: { destination: EgressDestination, bytes: number, payload: string | Uint8Array, envelope?: Record<string, unknown> }) => Promise<unknown>} */ #transport;
  /** @type {import('../governance/quarantine.mjs').QuarantineReporter | null} */ #quarantine;
  /** @type {number} */ #callsPerWindow;
  /** @type {number} */ #windowMs;
  /** @type {number} */ #maxPayloadBytes;
  /** @type {() => Date} */ #now;
  /** @type {Map<string, number[]>} أوقاتُ المحاولاتِ لكلِّ فاعلٍ داخلَ النافذة */
  #attempts = new Map();

  /**
   * هل هذا الكائنُ بوابةٌ بنتْها هذه الوحدةُ فعلاً؟ (‏`WL-686`/S-1). `instanceof` يقرأُ سلسلةَ النموذجِ
   * وحدَها فيَعبُرُه كائنٌ مُحاكٍ؛ والعلامةُ الخاصّةُ لا يحملُها إلا ما مرَّ بالمُنشئ.
   * @param {unknown} candidate
   * @returns {candidate is EgressGate}
   */
  static isGenuine(candidate) {
    return typeof candidate === 'object' && candidate !== null && #genuine in candidate;
  }

  /**
   * @param {{ enforcementPoint?: import('../policy/enforcement-point.mjs').EnforcementPoint, log?: { append: (type: string, actor: string, payload: object) => unknown }, transport?: (record: { destination: EgressDestination, bytes: number, payload: string | Uint8Array, envelope?: Record<string, unknown> }) => Promise<unknown>, destinations?: readonly EgressDestination[], quarantine?: import('../governance/quarantine.mjs').QuarantineReporter | null, classifier?: EgressClassifier | null, lattice?: import('../data/classification.mjs').ClassificationLattice, env?: NodeJS.ProcessEnv, callsPerWindow?: number, windowMs?: number, maxPayloadBytes?: number, now?: () => Date }} [deps]
   */
  constructor({
    enforcementPoint,
    log,
    transport,
    destinations = [],
    quarantine = null,
    classifier = null,
    lattice,
    env = process.env,
    callsPerWindow = DEFAULT_CALLS_PER_WINDOW,
    windowMs = DEFAULT_WINDOW_MS,
    maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES,
    now,
  } = {}) {
    if (!enforcementPoint || !log || typeof transport !== 'function') {
      throw new EgressError(
        EGRESS_ERRORS.DEPENDENCY_MISSING,
        'بوابة الخروج تحتاج نقطة تفويض وسجلاً وناقلاً: بوابةٌ بلا أحدها تسمح بالخروج بلا قرار أو بلا أثر.',
      );
    }
    // R5-B-05: بلا مُصنِّفٍ يَصيرُ التصنيفُ قولَ المُنادي، فلا يُبنى ذلك في الإنتاج.
    // والإنتاجُ من البيئةِ المحقونةِ ومن العمليّةِ معاً — الحقنُ لا يُطفِئُ حدّاً.
    if (
      classifier === null &&
      (isProductionRuntime(env) || (env !== process.env && isProductionRuntime(process.env)))
    ) {
      throw new EgressError(
        EGRESS_ERRORS.CLASSIFIER_REQUIRED_IN_PRODUCTION,
        'بوابة الخروج في الإنتاج تحتاج مُصنِّفاً يقرأ التصنيف المسجَّل للمورد؛ بغيره يُخرَجُ الحسّاسُ بإعلانه عامّاً.',
      );
    }
    this.#classifier = classifier;
    this.#lattice = lattice ?? loadClassificationLattice();
    this.#enforcementPoint = enforcementPoint;
    // B1 (‏إعادةُ مراجعةِ WL-691 على `1c29bb40`): مصرِفُ الختمِ (‏`createSealedEventSink`) يُرجِعُ `append` بعدَ
    // الإدراجِ في طابورِه لا بعدَ الختم، فقيدُ المحاولةِ عبرَه لا يسبقُ النقلَ دواماً، وفشلُ ختمِه لا يظهرُ إلا
    // عندَ `drain`. فسجلٌّ له `drain` بلا `appendSealed` يُرفَضُ عندَ البناء؛ وسجلٌّ له `appendSealed` يُختَمُ
    // قيدُ محاولتِه به ويُنتظَر. **حدٌّ معلَن (‏N-2):** الكشفُ بشكلِ السجلّ؛ محوِّلٌ مؤجَّلٌ بلا `drain` ولا `appendSealed`
    // لا يُكشَف — ولا يوجدُ في `src/` اليوم، ويُراجَعُ عندَ تركيبِ `LIVE-81`.
    const sealedLog = /** @type {{ drain?: unknown, appendSealed?: unknown }} */ (log);
    if (typeof sealedLog.drain === 'function' && typeof sealedLog.appendSealed !== 'function') {
      throw new EgressError(
        EGRESS_ERRORS.DEPENDENCY_MISSING,
        'سجلُّ بوابةِ الخروجِ مصرِفٌ مؤجَّلُ الختم (‏`drain` بلا `appendSealed`): قيدُ المحاولةِ عبرَه لا يدومُ قبلَ النقل. مرِّرْ `sealedAudit(log)` (‏يُختَمُ به قيدُ المحاولةِ ويُنتظَر، والخاتمتانِ مرتَّبتانِ بعدَه) أو سجلّاً متزامناً؛ والسجلُّ المختومُ الخامُ يرفضُ `append` المتزامنَ عندَ الخاتمةِ بعدَ النقل.',
      );
    }
    this.#log = log;
    const appendSealed = sealedLog.appendSealed;
    this.#attemptLog =
      typeof appendSealed === 'function'
        ? {
            append: (
              /** @type {string} */ type,
              /** @type {string} */ actor,
              /** @type {object} */ payload,
            ) =>
              /** @type {(type: string, actor: string, payload: object) => unknown} */ (
                appendSealed
              ).call(log, type, actor, payload),
          }
        : log;
    this.#transport = transport;
    this.#quarantine = quarantine;
    this.#callsPerWindow = callsPerWindow;
    this.#windowMs = windowMs;
    this.#maxPayloadBytes = maxPayloadBytes;
    this.#now = now ?? (() => new Date());
    for (const destination of destinations) {
      // نسخةٌ مجمَّدةٌ لا مرجعُ المُنادي: تعديلُ القائمةِ بعدَ البناءِ لا يُعيدُ توجيهَ جهةٍ مأذونة.
      // R-6: نسخةٌ بلا نموذج — حقلٌ غائبٌ (‏`caFile`) لا يُقرأُ من `Object.prototype` ملوَّثاً.
      this.#destinations.set(
        destination.id,
        Object.freeze(Object.assign(Object.create(null), destination)),
      );
    }
    // S-1 (‏`WL-686`): لا ناقلَ ولا نقطةَ تفويضٍ ولا سجلَّ يُستبدَلُ بعدَ البناء، ولا `send` خاصٌّ يُلصَقُ بالنسخة.
    Object.freeze(this);
  }

  /**
   * عنوانُ جهةٍ مسجَّلةٍ للقراءةِ وحدَها (‏`WL-686`/L2): يُتيحُ للمُنادي أن يرفضَ مخالفةَ العنوانِ
   * **قبلَ** التفويضِ (‏فلا تُخصَمُ حصّةٌ ولا تُستهلَكُ تذكرةٌ لخروجٍ لن يقع). والجهةُ غيرُ المسجَّلةِ
   * `undefined` — ورفضُها يبقى للبوابةِ نفسِها في `send` بسجلِّه.
   * @param {string} id
   * @returns {string | undefined}
   */
  destinationUri(id) {
    return this.#destinations.get(id)?.uri;
  }

  /**
   * جذرُ الثقةِ المربوطُ بجهةٍ مسجَّلةٍ للقراءةِ وحدَها (‏`WL-686`/S-5): يُتيحُ للمُنادي أن يرفضَ ظرفاً يُعلِنُ
   * جهةَ إصدارٍ غيرَ المربوطةِ **قبلَ** التفويض، كما يفعلُ بالعنوان. والناقلُ يرفضُه كذلك دفاعاً ثانياً.
   * @param {string} id
   * @returns {string | undefined}
   */
  destinationCaFile(id) {
    return this.#destinations.get(id)?.caFile;
  }

  /**
   * يقيس الحمولة بالبايت لا بالمحارف: المحرف العربي بايتان أو ثلاثة، وقياسه
   * محرفاً يجعل الحدّ المعلَن أكبر من الحقيقة.
   * @param {string | Uint8Array} payload
   * @returns {number}
   */
  static sizeOf(payload) {
    if (payload instanceof Uint8Array) return payload.byteLength;
    return Buffer.byteLength(String(payload ?? ''), 'utf8');
  }

  /**
   * حجمُ ترويساتِ الظرفِ بالبايت (‏`WL-686`): الاسمُ والقيمةُ معاً، لأنّ كليهما يخرج.
   * @param {EgressRequest['envelope']} envelope
   * @returns {number}
   */
  static envelopeSizeOf(envelope) {
    const headers = envelope?.headers;
    if (headers === undefined || headers === null) return 0;
    let total = 0;
    for (const [key, value] of Object.entries(headers)) {
      total += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(String(value ?? ''), 'utf8');
    }
    return total;
  }

  /**
   * يسجّل محاولة ويعيد عددها في النافذة الجارية.
   * @param {string} actorId
   * @returns {number}
   */
  #countAttempt(actorId) {
    const nowMs = this.#now().getTime();
    const cutoff = nowMs - this.#windowMs;
    const previous = (this.#attempts.get(actorId) ?? []).filter((at) => at > cutoff);
    previous.push(nowMs);
    this.#attempts.set(actorId, previous);
    return previous.length;
  }

  /**
   * يرفض ويسجّل ويُبلّغ الحجر. الرفض حدثٌ في السجل لا استثناءٌ صامت.
   * @param {string} code
   * @param {string} message
   * @param {{ actorId: string, destination: string, bytes: number, classification: string, attemptId?: string, afterAttempt?: boolean }} facts
   * `LIVE-27` / `R10-F-04` (‏`WL-309`): الإشارةُ تُنتظَرُ حتّى يُختَمَ قيدُها (‏`reportAwaitingSeal`)
   * قبلَ رفعِ الرفض، فلا يُرَدُّ الإبلاغُ على الحاجبِ الإنتاجيِّ ولا يحلُّ محلَّ الرفضِ الأصليّ.
   * يُعيدُ الخطأَ المُسمّى ولا يرميه، والمُنادي يرميه (‏`throw await this.#refuse(…)`)، كي يبقى
   * الرفضُ `throw` ظاهراً في موضعِه ويُضيِّقُ النوعَ بعدَه.
   * @returns {Promise<EgressError>}
   */
  async #refuse(code, message, facts) {
    this.#log.append('egress.refused', facts.actorId, { code, reason: message, ...facts });
    if (this.#quarantine !== null) {
      await reportAwaitingSeal(this.#quarantine, {
        kind: 'egress-refused',
        subject: facts.actorId,
        detail: { code, destination: facts.destination, bytes: facts.bytes },
      });
    }
    return new EgressError(code, message, facts);
  }

  /**
   * R5-B-05: التصنيفُ الفعليُّ **أعلى الاثنين** — ادّعاءُ المُنادي والمسجَّلُ للمورد —
   * لا ادّعاءُ المُنادي وحدَه. فالادّعاءُ يرفعُ ولا يُخفِّضُ: `sensitive` مسجَّلٌ
   * يُعلَنُ `public` يبقى `sensitive`. وبلا مُصنِّفٍ لا ينزلُ الادّعاءُ دونَ
   * `internal`. ويُعادُ النصُّ **بهجائِه** (‏`secret` يبقى `secret`) لأنّ السياسةَ
   * تُطابِقُ الهجاءَ؛ والرتبةُ من السلّمِ بمترادفاتِه.
   * @param {string} claimed
   * @param {string} resourceId
   * @param {{ actorId: string, destination: string, bytes: number, classification: string }} facts
   * @returns {Promise<string>}
   */
  async #effectiveClassification(claimed, resourceId, facts) {
    const claimedRank = this.#lattice.rank(claimed);
    if (claimedRank < 0) {
      throw await this.#refuse(
        EGRESS_ERRORS.CLASSIFICATION_UNKNOWN,
        `التصنيف «${claimed}» غير معروف في سلّم التصنيف؛ مجهولٌ لا يُقرأ عامّاً.`,
        facts,
      );
    }
    /** @type {string} */
    let baseline = UNCONFIRMED_FLOOR;
    if (this.#classifier !== null) {
      const recorded = await this.#classifier.classificationOf(resourceId);
      if (recorded === null || recorded === undefined) {
        throw await this.#refuse(
          EGRESS_ERRORS.CLASSIFICATION_UNRECORDED,
          `المورد «${resourceId}» بلا تصنيفٍ مسجَّل؛ لا يُخرَجُ ما لا يُعرَف تصنيفُه بقول المُنادي.`,
          facts,
        );
      }
      if (this.#lattice.rank(recorded) < 0) {
        throw await this.#refuse(
          EGRESS_ERRORS.CLASSIFICATION_UNKNOWN,
          `التصنيف المسجَّل «${String(recorded)}» للمورد «${resourceId}» غير معروف في سلّم التصنيف.`,
          facts,
        );
      }
      baseline = /** @type {string} */ (recorded);
    }
    return claimedRank >= this.#lattice.rank(baseline) ? claimed : baseline;
  }

  /**
   * المسار الوحيد للخروج الخارجي.
   * @param {EgressRequest} request
   * @returns {Promise<{ bytes: number, destination: string, policyId: string | null, result: unknown }>}
   */
  async send(request) {
    // R-3: كلُّ حقلٍ من الطلبِ يُقرأُ **مرّةً واحدة**، والحمولةُ والظرفُ لقطةٌ يُقاسُ منها ويُنقَلُ هي.
    const {
      actor: requestActor,
      destination: destinationId,
      classification: requestClassification,
      resourceId: requestResourceId,
      context: requestContext,
      payload: rawPayload,
      envelope: rawEnvelope,
    } = request;
    const actor = /** @type {{ id?: unknown }} */ (requestActor ?? {});
    const actorId = typeof actor.id === 'string' ? actor.id : 'unknown';
    const claimed = requestClassification ?? UNCONFIRMED_FLOOR;
    const snapshot = snapshotOutgoing(rawPayload, rawEnvelope);
    if (!snapshot.ok) {
      throw await this.#refuse(EGRESS_ERRORS.REQUEST_INVALID, snapshot.reason, {
        actorId,
        destination: String(destinationId),
        bytes: 0,
        classification: String(claimed),
      });
    }
    const { payload, envelope } = snapshot;
    const bytes = EgressGate.sizeOf(payload) + EgressGate.envelopeSizeOf(envelope);
    const facts = { actorId, destination: destinationId, bytes, classification: claimed };

    const destination = this.#destinations.get(destinationId);
    if (destination === undefined) {
      throw await this.#refuse(
        EGRESS_ERRORS.DESTINATION_UNKNOWN,
        `الجهة «${destinationId}» غير معلَنة في سجل الجهات؛ الخروج إلى جهة غير معلَنة ممنوع ولو كان الفاعل مأذوناً بالخروج.`,
        facts,
      );
    }
    if (bytes > this.#maxPayloadBytes) {
      throw await this.#refuse(
        EGRESS_ERRORS.PAYLOAD_TOO_LARGE,
        `الحمولة ${bytes} بايت وحدّ الحِزمة ${this.#maxPayloadBytes}؛ حِزمةٌ فوق الحدّ تُرفض قبل التفويض فلا تُخصم حصّة على مرفوض.`,
        facts,
      );
    }
    const attempts = this.#countAttempt(actorId);
    if (attempts > this.#callsPerWindow) {
      throw await this.#refuse(
        EGRESS_ERRORS.RATE_LIMIT_EXCEEDED,
        `تجاوز الفاعل ${actorId} حدّ المعدّل: ${attempts} محاولة في ${this.#windowMs} مللي ثانية والحدّ ${this.#callsPerWindow}.`,
        facts,
      );
    }

    const resourceId = requestResourceId ?? destination.id;
    const classification = await this.#effectiveClassification(claimed, resourceId, facts);
    facts.classification = classification;
    const policyRequest = {
      actor: requestActor,
      action: EGRESS_ACTION,
      resource: { type: 'data', id: resourceId, classification },
      context: { ...(requestContext ?? {}), destination: destination.id, bytes },
    };
    // قناةُ القياسِ منفصلةٌ عن السياقِ (‏`R6-A-02`): `bytes` هنا هو الحجمُ الذي
    // قاسته البوابةُ من الحمولةِ نفسِها، فيُخصمُ من `egress-bytes` بالبايتِ كما
    // أُعلنَ الحدُّ. وإبقاؤه في السياقِ للسياساتِ لا يجعلُه مصدرَ الخصمِ: سياقٌ
    // يملكُه المُنادي لا يُخصمُ منه.
    const { decision, token } = await this.#enforcementPoint.authorize(policyRequest, {
      measured: { bytes },
    });
    if (!decision.allowed) {
      throw await this.#refuse(
        EGRESS_ERRORS.NOT_AUTHORIZED,
        `التفويض رفض الخروج برمز ${decision.code}: ${decision.reason}`,
        facts,
      );
    }

    // R5-B-05: المرتبةُ المختومةُ (‏`sovereign`) لا تخرجُ ولو أذِنَت السياسة. فسياسةُ
    // `pol:deny-egress-of-sensitive` تُطابِقُ الهجاءَ `sensitive`/`secret` لا الاسمَ
    // القانونيَّ `sovereign`، فتصنيفٌ مسجَّلٌ باسمِه القانونيِّ كانَ يَعبُرُها. والفحصُ
    // بعدَ القرارِ لا قبلَه ليبقى رفضُ السياسةِ هو المرئيَّ حيثُ تَرفُض.
    if (this.#lattice.isSealed(classification)) {
      throw await this.#refuse(
        EGRESS_ERRORS.CLASSIFICATION_SEALED,
        `التصنيف «${classification}» مرتبةٌ مختومة؛ لا تخرج خارج الحدود بأي إذنٍ تشغيلي.`,
        facts,
      );
    }

    // التذكرة تُستهلَك هنا، بعد القرار وقبل النقل بسطرٍ واحد.
    try {
      this.#enforcementPoint.verify(token ?? undefined, {
        actorId,
        action: EGRESS_ACTION,
        resourceKey: `data:${resourceId}`,
      });
    } catch (error) {
      throw await this.#refuse(
        EGRESS_ERRORS.TICKET_INVALID,
        `تذكرة القرار غير مقبولة: ${error instanceof Error ? error.message : String(error)}`,
        facts,
      );
    }

    // ‏`EGRESS-R9`/`EGRESS-R5` (‏`WL-691`): قيدُ محاولةٍ يُكتَبُ **قبلَ** النقل. فإن رمى السجلُّ هنا لا يخرجُ
    // بايتٌ (‏مغلقٌ عندَ الفشل)، وكلُّ بايتٍ خرجَ له قيدٌ يسبقُه ولو فشلَ ما بعدَه. ومعرِّفُ المحاولةِ يربطُ
    // القيدَ بخاتمتِه: `egress.sent` أو `egress.refused` بـ`afterAttempt: true` (‏ربّما وصلَ الطلبُ إلى الجهة).
    // M1/B1 (‏مراجعة WL-691): يُنتظَرُ القيد. يحمي السجلَّ الذي يرمي متزامناً، والذي يُرجِعُ وعداً لا يُحسَمُ إلا
    // بعدَ الدوام (‏`appendSealed` المختوم)؛ ووعدٌ مرفوضٌ يوقفُ النقل. ومصرِفُ الختمِ المؤجَّلُ مرفوضٌ عندَ البناء.
    const attemptId = randomUUID();
    await this.#attemptLog.append('egress.attempted', actorId, {
      attemptId,
      destination: destination.id,
      uri: destination.uri,
      purpose: destination.purpose,
      bytes,
      classification,
      policyId: decision.policyId,
    });

    let result;
    try {
      result = await this.#transport({
        destination,
        bytes,
        payload,
        ...(envelope === undefined ? {} : { envelope }),
      });
    } catch (error) {
      throw await this.#refuse(
        EGRESS_ERRORS.TRANSPORT_FAILED,
        `فشل النقل إلى ${destination.id}: ${error instanceof Error ? error.message : String(error)}`,
        { ...facts, attemptId, afterAttempt: true },
      );
    }

    this.#log.append('egress.sent', actorId, {
      attemptId,
      destination: destination.id,
      uri: destination.uri,
      purpose: destination.purpose,
      bytes,
      classification,
      policyId: decision.policyId,
      attemptsInWindow: attempts,
    });
    return { bytes, destination: destination.id, policyId: decision.policyId, result };
  }
}

// S-1 (‏`WL-686`): لا يُستبدَلُ `send` ولا `isGenuine` على النموذجِ أو الصنفِ بعدَ التحميل.
Object.freeze(EgressGate.prototype);
Object.freeze(EgressGate);

/**
 * ينشئ بوابة الخروج.
 * @param {ConstructorParameters<typeof EgressGate>[0]} deps
 * @returns {EgressGate}
 */
export function createEgressGate(deps) {
  return new EgressGate(deps);
}
