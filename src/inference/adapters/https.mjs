/**
 * مُوائمُ مزوّدٍ عبرَ `https` — سدادُ `D-11` (الشوطُ الثاني: نداءُ مزوّدٍ حقيقيٌّ).
 *
 * **العيبُ الذي يُغلقه هذا الملفُّ** كان مُعلَناً بنصِّه في
 * `docs/INFERENCE.md §5.1`: «لا مُوائمَ مزوّدٍ حقيقيٍّ في المستودعِ. لا نداءَ
 * شبكةٍ إلى أيِّ مزوّدٍ». فبوابةُ الاستدلالِ وعقدُ المُوائمِ كانا مقيسَينِ على
 * مُنفِّذٍ **داخليٍّ حتميٍّ** وحدَه، ومُنفِّذٌ لا يفتحُ مِقبساً لا يُقاسُ عليه
 * سلوكُ الشبكةِ: لا تحقُّقُ شهادةٍ، ولا مفتاحٌ يُقرأُ من بيئةٍ، ولا ردٌّ يُرفَضُ
 * لأنّه ليس ما وعدَ به المزوّدُ، ولا جسمٌ بلا سقفٍ يُستنزَفُ به المُخزَنُ.
 *
 * **ستّةُ حدودٍ لا تُخفَّفُ:**
 *   1. **لا سرَّ في المستودعِ ولا في الإعلانِ.** المفتاحُ يُقرأُ عندَ **كلِّ
 *      نداءٍ** من `process.env[declaration.apiKeyEnv]`، فلا نسخةَ منه محفوظةٌ في
 *      كائنِ المُوائمِ تعيشُ ما عاشتِ العمليّةُ ولا تُبدَّلُ إن بُدِّلَ المفتاحُ.
 *      وغيابُه رفضٌ مُسمّىً (`KEY_ABSENT`) لا نداءٌ بلا ترويسةِ تفويضٍ.
 *   2. **لا نقلَ بلا تعميةٍ مُتحقَّقٍ منها.** خياراتُ العميلِ من
 *      `secureClientOptions` في `src/transport/tls.mjs` وحدَها — نفسُ الموضعِ
 *      الذي سُدَّ به `D-12`، فلا مقياسانِ للتعميةِ في الدولةِ (‏ومنذُ `WL-686` تُنادى
 *      في ناقلِ بوابةِ الخروجِ `src/egress/https-transport.mjs`). ولا يُذكَرُ
 *      `rejectUnauthorized` في هذا الملفِّ أصلاً، فلا سبيلَ إلى إسقاطِه هنا.
 *      وعنوانٌ غيرُ `https:` يُرفَضُ قبلَ النداءِ، وعنوانٌ يحمِلُ اسماً وكلمةَ
 *      مرورٍ في نفسِه يُرفَضُ لأنّ ذلك سرٌّ في عنوانٍ يُكتَبُ في السجلّاتِ.
 *   3. **لا سلطةَ في المُوائمِ.** لا سياسةَ ولا مستودعَ ولا قيدَ في السجلِّ ولا
 *      تفويضاً؛ يقرأُ نصّاً ويُعيدُ نصّاً واستهلاكاً، والقرارُ والقيدُ للبوابةِ.
 *   4. **لا بروتوكولَ مُختَرَعاً.** أسماءُ حقولِ الطلبِ ومساراتُ حقولِ الردِّ
 *      **بياناتٌ في الإعلانِ** (`requestFields` و`outputPath` و`usagePaths`)، لا
 *      فروعٌ في الشفرةِ لكلِّ مزوّدٍ؛ فمزوّدٌ جديدٌ إعلانٌ جديدٌ لا تعديلُ شفرةٍ.
 *      وما لا يُطابِقُ الإعلانَ يُرفَضُ (`RESPONSE_UNREADABLE`) ولا يُخمَّنُ.
 *   5. **لا جسمَ بلا سقفٍ.** يُقطَعُ النداءُ عندَ تجاوزِ
 *      `HTTPS_ADAPTER_MAX_RESPONSE_BYTES`، فردٌّ بلا نهايةٍ استنزافُ ذاكرةٍ لا
 *      نداءٌ بطيءٌ. والمُهلةُ من العقدِ (`executorFor`) تُجهِضُ الطلبَ بإشارةٍ.
 *   6. **لا سرَّ في رسالةِ خطأٍ.** كلُّ نصٍّ يُخرَجُ من هذا الملفِّ يمرُّ على
 *      `redact`، فيُحجَبُ المفتاحُ لو ردَّدَه المزوّدُ في جسمِ ردِّه، وتُقتَطَعُ
 *      رسالةُ المزوّدِ عندَ حدٍّ معلومٍ.
 *
 * **وحدٌّ سابعٌ (‏`WL-686`، `WL-673/T1`، G6/`M6.05`): لا خروجَ إلا عبرَ بوابةِ الخروج.**
 *   كان هذا الملفُّ يستوردُ `node:https` ويفتحُ المِقبسَ بنفسِه، فكان نداءُ المزوِّدِ خروجاً
 *   لا يُصرَّحُ ولا يُسجَّلُ في سجلِّ الخروج. فصارَ المُوائمُ **لا يملكُ ناقلاً**: يبني جسمَ
 *   الطلبِ وترويساتِه ثمّ يُسلِّمُهما إلى `EgressGate.send` بجهةٍ مسجَّلةٍ (‏افتراضُها معرِّفُ
 *   المُوائم)، والبوابةُ تُطابِقُ الجهةَ وتقيسُ وتُفوِّضُ وتُسجِّلُ ثمّ تنقلُ بناقلِها
 *   (‏`src/egress/https-transport.mjs`). ومُوائمٌ يُبنى بلا بوابةٍ حقيقيّةٍ (‏`instanceof
 *   EgressGate`) يُرفَضُ عندَ البناءِ **في كلِّ وضعٍ، والإنتاجُ منه**
 *   (‏`EGRESS_GATE_REQUIRED`) — فلا مسارَ بديلٌ يُفتَحُ إن غابت. ولا ذكرَ لـ`node:https`
 *   ولا `fetch` في `src/inference` كلِّه، والحاجزُ (‏`I13`) يحرسُ ذلك.
 *
 * **حدٌّ مُعلَنٌ صريحٌ:** المُوائمُ يفحصُ **شكلَ** ما يعودُ لا **صدقَه**، كما
 * أعلنَ العقدُ. ومطابقةُ الاستهلاكِ بفاتورةِ المزوّدِ ليست في المستودعِ ولا
 * تُدَّعى. ولا مزوّدَ مُعلَناً في `config/` بعدُ: هذا الملفُّ **مُوائمٌ يُنادى بإعلانٍ
 * يُمرَّرُ إليه**، وربطُه بوثيقةِ مزوّدينَ وسقفٍ من `config/quotas.yaml` هو
 * الشوطُ الثالثُ المُعلَنُ في `docs/INFERENCE.md §5.2`.
 */

import fs from 'node:fs';
import process from 'node:process';

import { EgressError, EgressGate } from '../../egress/egress-gate.mjs';

import {
  ADAPTER_ERRORS,
  InferenceAdapterError,
  assertAdapterDeclaration,
  executorFor,
  isEnvName,
  looksLikeSecret,
} from './contract.mjs';

/**
 * سقفُ جسمِ الردِّ: ما فوقَه استنزافُ ذاكرةٍ لا ردُّ نموذجٍ. يُمرَّرُ إلى ناقلِ الخروجِ في الظرف،
 * والناقلُ لا يرفعُه فوقَ سقفِه الصلب (‏`EGRESS_HTTPS_MAX_RESPONSE_BYTES`). ولا يستوردُ المُوائمُ
 * الناقلَ أصلاً: لا طريقَ من `src/inference` إلى `node:https` ولو بالواسطة (‏`I13`).
 */
export const HTTPS_ADAPTER_MAX_RESPONSE_BYTES = 1_048_576;

/** مُهلةٌ افتراضيّةٌ لنداءِ شبكةٍ؛ تُعلَنُ في الإعلانِ ويُفحَصُ سقفُها في العقدِ. */
export const HTTPS_ADAPTER_DEFAULT_TIMEOUT_MS = 30_000;

/** أقصى ما يُقتَطَعُ من رسالةِ المزوّدِ في رفضٍ؛ فسجلٌّ يُغرَقُ بردٍّ سجلٌّ لا يُقرأُ. */
export const HTTPS_ADAPTER_MAX_REFUSAL_EXCERPT = 200;

/** ما يُكتَبُ مكانَ المفتاحِ إن ظهرَ في نصٍّ يُخرَجُ. */
export const REDACTION_MARK = '⟨مفتاحٌ مَحجوبٌ⟩';

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [detail]
 * @returns {never}
 */
function refuse(code, message, detail = {}) {
  throw new InferenceAdapterError(code, message, detail);
}

/**
 * ترويساتٌ لا تُعلَنُ ثابتةً (‏`WL-686`/S-3)، ومثلُها كلُّ `proxy-*`. تُطابِقُ قائمةَ ناقلِ الخروجِ
 * (‏`EGRESS_HTTPS_FORBIDDEN_HEADERS`) ولا تُستورَدُ منه: الحاجزُ `I13` يمنعُ استيرادَ الناقلِ هنا.
 */
/** رمزُ اسمِ الترويسةِ بحسبِ RFC 9110 §5.6.2 — لا مسافةَ ولا `:` ولا سطرَ جديد. */
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

const FORBIDDEN_STATIC_HEADERS = Object.freeze([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'expect',
]);

/**
 * حجبُ المفتاحِ من نصٍّ يُخرَجُ. **لا يُستثنى منه نصٌّ**: رسالةُ المزوّدِ قد
 * تُعيدُ ما أُرسِلَ إليها، ورسالةُ خطأِ مِقبسٍ قد تحمِلُ العنوانَ بكاملِه.
 *
 * @param {string} text
 * @param {string} secret
 * @returns {string}
 */
export function redact(text, secret) {
  if (secret === '') return text;
  return text.split(secret).join(REDACTION_MARK);
}

/**
 * قراءةُ قيمةٍ من ردٍّ بمسارٍ مُعلَنٍ. **ولا تخميناً**: ما ليس على المسارِ غيرُ
 * موجودٍ، فلا يُبحَثُ عنه في حقلٍ آخرَ يُشبِهُه.
 *
 * @param {unknown} source
 * @param {ReadonlyArray<string | number>} route
 * @returns {unknown}
 */
export function pluck(source, route) {
  /** @type {unknown} */
  let cursor = source;
  for (const step of route) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = /** @type {Record<string | number, unknown>} */ (cursor)[step];
  }
  return cursor;
}

/**
 * @param {unknown} candidate
 * @param {string} field
 * @returns {ReadonlyArray<string | number>}
 */
function assertRoute(candidate, field) {
  if (!Array.isArray(candidate) || candidate.length === 0) {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `«${field}» يجبُ أن يكونَ مساراً غيرَ فارغٍ إلى حقلٍ في ردِّ المزوّدِ؛ ومُوائمٌ لا يعرفُ أينَ يقرأُ مُخرَجَه يُخمِّنُ.`,
      { field },
    );
  }
  for (const step of candidate) {
    if (typeof step !== 'string' && !Number.isInteger(step)) {
      refuse(
        ADAPTER_ERRORS.DECLARATION_INVALID,
        `«${field}» يحمِلُ خطوةً ليست نصّاً ولا عدداً صحيحاً؛ ومسارٌ مُشوَّهٌ يقرأُ من غيرِ موضعِه.`,
        { field },
      );
    }
  }
  return Object.freeze([.../** @type {Array<string | number>} */ (candidate)]);
}

/**
 * @typedef {object} HttpsAdapterOptions
 * @property {string} id معرّفُ المُوائمِ كما يُقيَّدُ في السجلِّ
 * @property {string} provider جهةُ التنفيذِ كما تُعلَنُ في سجلِّ النماذجِ
 * @property {string} endpoint عنوانُ `https` كاملاً
 * @property {string} apiKeyEnv **اسمُ** متغيّرِ بيئةِ المفتاحِ لا قيمتُه
 * @property {number} [timeoutMs]
 * @property {string | null} [caFileEnv] اسمُ متغيّرٍ يحمِلُ **مسارَ** شهادةِ جهةِ إصدارٍ
 * @property {string} [authHeader] ترويسةُ التفويضِ؛ الافتراضُ `authorization`
 * @property {string} [authScheme] بادئةُ الترويسةِ؛ الافتراضُ `Bearer`
 * @property {Record<string, string>} [headers] ترويساتٌ ثابتةٌ غيرُ سرّيّةٍ
 * @property {{ model?: string, input?: string, purpose?: string }} [requestFields] أسماءُ حقولِ الطلبِ عندَ المزوّدِ
 * @property {Record<string, unknown>} [requestExtras] حقولٌ ثابتةٌ تُضافُ إلى الطلبِ
 * @property {ReadonlyArray<string | number>} outputPath مسارُ المُخرَجِ في الردِّ
 * @property {{ inputTokens?: ReadonlyArray<string | number>, outputTokens?: ReadonlyArray<string | number>, totalTokens?: ReadonlyArray<string | number>, cost?: ReadonlyArray<string | number> }} [usagePaths]
 * @property {ReadonlyArray<string | number> | null} [modelPath] مسارُ النموذجِ في الردِّ إن أعلنَه المزوّدُ
 * @property {NodeJS.ProcessEnv} [env]
 * @property {HttpsAdapterEgress} egress بوابةُ الخروجِ وفاعلُه وجهتُه — **إلزاميٌّ** (‏`WL-686`)
 */

/**
 * ربطُ المُوائمِ ببوابةِ الخروج (‏`WL-686`). لا جهةَ ولا فاعلَ افتراضيّاً يُختلَق: الجهةُ
 * افتراضُها معرِّفُ المُوائمِ ويجبُ أن تكونَ **مسجَّلةً في البوابة**، والفاعلُ يُسمّيه مَن
 * يُركِّب (‏م1/م7 للمالك).
 * @typedef {object} HttpsAdapterEgress
 * @property {EgressGate} gate بوابةُ خروجٍ حقيقيّة
 * @property {import('../../policy/model.mjs').PolicyActor} actor الفاعلُ الذي يُفوَّضُ خروجُه
 * @property {string} [destination] معرِّفُ الجهةِ المسجَّلة؛ الافتراضُ معرِّفُ المُوائم
 * @property {string} [classification] تصنيفُ ما يخرج؛ الافتراضُ `internal` (‏والبوابةُ ترفعُه بمُصنِّفِها)
 * @property {string} [resourceId] معرِّفُ المورد المُخرَج للمُصنِّف؛ الافتراضُ الجهة
 */

/**
 * يُنشئُ مُوائمَ مزوّدٍ عبرَ `https` بإعلانٍ يُفحَصُ قبلَ أن يُنادى.
 *
 * @param {HttpsAdapterOptions} options
 * @returns {{ declaration: import('./contract.mjs').AdapterDeclaration, endpoint: URL, invoke: (call: { model: { id: string, purpose: string }, purpose: string, input: string, signal: AbortSignal }) => Promise<unknown> }}
 */
export function createHttpsAdapter(options) {
  if (options === null || typeof options !== 'object') {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      'مُوائمُ الشبكةِ بلا خياراتٍ؛ ولا نداءَ إلى عنوانٍ مجهولٍ بمفتاحٍ مجهولٍ.',
    );
  }
  const timeoutMs = options.timeoutMs ?? HTTPS_ADAPTER_DEFAULT_TIMEOUT_MS;
  const declaration = assertAdapterDeclaration({
    id: options.id,
    provider: options.provider,
    transport: 'https',
    network: 'https-only',
    apiKeyEnv: options.apiKeyEnv,
    timeoutMs,
  });
  if (declaration.apiKeyEnv === null) {
    refuse(
      ADAPTER_ERRORS.KEY_ABSENT,
      'مُوائمُ شبكةٍ بلا «apiKeyEnv»؛ ونداءٌ إلى مزوّدٍ بلا ترويسةِ تفويضٍ نداءٌ يُرَدُّ أو — وهو الأسوأُ — يُقبَلُ بلا هويّةٍ.',
    );
  }
  /** @type {URL} */
  let endpoint;
  try {
    endpoint = new URL(options.endpoint);
  } catch {
    refuse(
      ADAPTER_ERRORS.ENDPOINT_INSECURE,
      'عنوانُ المزوّدِ ليس عنواناً صالحاً؛ ولا يُبنى نداءٌ على نصٍّ لا يُحلَّلُ.',
      { field: 'endpoint' },
    );
  }
  if (endpoint.protocol !== 'https:') {
    refuse(
      ADAPTER_ERRORS.ENDPOINT_INSECURE,
      `عنوانُ المزوّدِ يُعلنُ «${endpoint.protocol}» لا «https:»؛ ومفتاحٌ يُرسَلُ بلا تعميةٍ مفتاحٌ مقروءٌ على الطريقِ.`,
      { protocol: endpoint.protocol },
    );
  }
  if (endpoint.username !== '' || endpoint.password !== '') {
    refuse(
      ADAPTER_ERRORS.SECRET_INLINE,
      'عنوانُ المزوّدِ يحمِلُ اسماً أو كلمةَ مرورٍ في نفسِه؛ والعنوانُ يُكتَبُ في السجلّاتِ وتقاريرِ العَطَبِ، فسرٌّ فيه سرٌّ مُذاعٌ.',
      { field: 'endpoint' },
    );
  }
  const egress = assertEgressBinding(options.egress, declaration.id);
  const caFileEnv = options.caFileEnv ?? null;
  if (caFileEnv !== null && !isEnvName(caFileEnv)) {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      '«caFileEnv» يجبُ أن يكونَ اسمَ متغيّرِ بيئةٍ يحمِلُ **مسارَ** شهادةٍ لا الشهادةَ نفسَها.',
      { field: 'caFileEnv' },
    );
  }
  const headers = Object.freeze({ ...(options.headers ?? {}) });
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== 'string') {
      refuse(
        ADAPTER_ERRORS.DECLARATION_INVALID,
        `الترويسةُ الثابتةُ «${key}» ليست نصّاً؛ ولا تُرسَلُ إلى مزوّدٍ قيمةٌ لا يُعرَفُ شكلُها.`,
        { header: key },
      );
    }
    if (looksLikeSecret(value)) {
      refuse(
        ADAPTER_ERRORS.SECRET_INLINE,
        `الترويسةُ الثابتةُ «${key}» تحمِلُ قيمةً تُشبِهُ مفتاحاً؛ والمفاتيحُ من البيئةِ وحدَها.`,
        { header: key },
      );
    }
    // `WL-686`/S-3: ما يُغيِّرُ المضيفَ أو هويّةَ TLS أو تأطيرَ الطلبِ لا يُعلَنُ ثابتاً. وناقلُ الخروجِ
    // يرفضُه كذلك (‏`EGRESS_HTTPS_HEADER_FORBIDDEN`) — وهذا رفضٌ مبكّرٌ عندَ الإعلانِ لا بديلٌ عنه.
    const lowered = key.toLowerCase();
    if (FORBIDDEN_STATIC_HEADERS.includes(lowered) || lowered.startsWith('proxy-')) {
      refuse(
        ADAPTER_ERRORS.DECLARATION_INVALID,
        `الترويسةُ الثابتةُ «${key}» محظورة: المضيفُ وهويّةُ TLS وتأطيرُ الطلبِ من الجهةِ المسجَّلةِ في بوابةِ الخروجِ وحدَها.`,
        { header: key },
      );
    }
    if (key.toLowerCase() === 'authorization') {
      refuse(
        ADAPTER_ERRORS.SECRET_INLINE,
        'ترويسةُ التفويضِ لا تُعلَنُ ثابتةً؛ فهي تُبنى عندَ النداءِ من متغيّرِ البيئةِ المُعلَنِ.',
        { header: key },
      );
    }
  }
  const requestExtras = Object.freeze({ ...(options.requestExtras ?? {}) });
  for (const [key, value] of Object.entries(requestExtras)) {
    if (typeof value === 'string' && looksLikeSecret(value)) {
      refuse(
        ADAPTER_ERRORS.SECRET_INLINE,
        `حقلُ الطلبِ الثابتُ «${key}» يحمِلُ قيمةً تُشبِهُ مفتاحاً؛ والسرُّ في إعلانٍ سرٌّ في المستودعِ.`,
        { field: key },
      );
    }
  }
  const fields = Object.freeze({
    model: options.requestFields?.model ?? 'model',
    input: options.requestFields?.input ?? 'input',
    purpose: options.requestFields?.purpose ?? null,
  });
  const outputPath = assertRoute(options.outputPath, 'outputPath');
  const modelPath =
    options.modelPath === undefined || options.modelPath === null
      ? null
      : assertRoute(options.modelPath, 'modelPath');
  /** @type {Record<string, ReadonlyArray<string | number>>} */
  const usagePaths = {};
  for (const [key, route] of Object.entries(options.usagePaths ?? {})) {
    if (route === undefined) continue;
    usagePaths[key] = assertRoute(route, `usagePaths.${key}`);
  }
  const env = options.env ?? process.env;
  // R-7 (‏`WL-686`، إعادةُ المراجعةِ الأمنيّة): اسمُ ترويسةِ التفويضِ ومخطَّطُه يُفحَصانِ عندَ الإعلانِ كالترويساتِ
  // الثابتة — فـ`authHeader: 'host'` كان يُحوِّلُ المفتاحَ إلى ترويسةِ مضيفٍ لا يرفضُها إلا الناقل.
  const authHeader = String(options.authHeader ?? 'authorization').toLowerCase();
  if (
    !HEADER_TOKEN.test(authHeader) ||
    FORBIDDEN_STATIC_HEADERS.includes(authHeader) ||
    authHeader.startsWith('proxy-')
  ) {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `ترويسةُ التفويضِ «${authHeader}» ليست اسمَ ترويسةٍ صالحاً أو هي محظورة: المضيفُ وهويّةُ TLS وتأطيرُ الطلبِ من الجهةِ المسجَّلة.`,
      { header: authHeader },
    );
  }
  const authScheme = options.authScheme ?? 'Bearer';
  if (typeof authScheme !== 'string' || !(authScheme === '' || HEADER_TOKEN.test(authScheme))) {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      'مخطَّطُ التفويضِ ليس رمزاً صالحاً (‏`token` بحسبِ RFC 9110)؛ ولا تُحقَنُ به ترويسةٌ أو سطر.',
      { field: 'authScheme' },
    );
  }
  const apiKeyEnv = declaration.apiKeyEnv;

  return {
    declaration,
    endpoint,
    /**
     * @param {{ model: { id: string, purpose: string }, purpose: string, input: string, signal: AbortSignal }} call
     * @returns {Promise<unknown>}
     */
    invoke({ model, purpose, input, signal }) {
      // المفتاحُ يُقرأُ **الآنَ** لا عندَ الإنشاءِ: نسخةٌ محفوظةٌ في كائنٍ تعيشُ
      // ما عاشتِ العمليّةُ، ولا تُبدَّلُ إن بُدِّلَ المفتاحُ في البيئةِ.
      const key = env[apiKeyEnv];
      if (typeof key !== 'string' || key.trim() === '') {
        refuse(
          ADAPTER_ERRORS.KEY_ABSENT,
          `متغيّرُ البيئةِ «${apiKeyEnv}» غيرُ مُعلَنٍ أو فارغٌ؛ ولا نداءَ بلا مفتاحٍ — والاسمُ وحدَه يُذكَرُ هنا، لا قيمتُه.`,
          { apiKeyEnv, adapterId: declaration.id },
        );
      }
      const secret = key.trim();
      if (!/^[\x21-\x7e]+$/u.test(secret)) {
        refuse(
          ADAPTER_ERRORS.KEY_INVALID,
          `قيمةُ متغيّرِ البيئةِ «${apiKeyEnv}» فيها محرفٌ خارجَ ASCII المرئيّ؛ ولا يُرسَلُ مفتاحٌ يكسرُ الترويسة — والاسمُ وحدَه يُذكَرُ هنا، لا قيمتُه.`,
          { apiKeyEnv, adapterId: declaration.id },
        );
      }
      /** @type {Record<string, unknown>} */
      const payload = {
        ...requestExtras,
        [fields.model]: model.id,
        [fields.input]: input,
        ...(fields.purpose === null ? {} : { [fields.purpose]: purpose }),
      };
      const body = Buffer.from(JSON.stringify(payload), 'utf8');
      // `WL-686`: المُوائمُ لا يملكُ ناقلاً. الجسمُ والترويساتُ يُسلَّمانِ إلى بوابةِ الخروجِ
      // بجهةٍ مسجَّلة، والبوابةُ تُفوِّضُ وتُسجِّلُ ثمّ تنقلُ بناقلِها — والعنوانُ الذي يُنقَلُ
      // إليه هو المسجَّلُ للجهةِ، ويُطابَقُ بعنوانِ الإعلانِ قبلَ فتحِ مِقبس.
      // والتعميةُ في الناقلِ من موضعِها الواحدِ (‏`secureClientOptions`)؛ ومن هنا **مسارُ**
      // جهةِ الإصدارِ وحدَه.
      const caFile = caFileEnv === null ? undefined : readCaPath(env, caFileEnv);
      return sendThroughGate(egress, {
        adapterId: declaration.id,
        provider: declaration.provider,
        purpose,
        modelId: model.id,
        body,
        secret,
        envelope: {
          headers: {
            ...headers,
            accept: 'application/json',
            'content-type': 'application/json',
            [authHeader]: `${authScheme} ${secret}`,
          },
          expectedUri: endpoint.href,
          ...(caFile === undefined ? {} : { caFile }),
          signal,
          maxResponseBytes: HTTPS_ADAPTER_MAX_RESPONSE_BYTES,
        },
      }).then((response) => {
        if (response.overflow) {
          throw new InferenceAdapterError(
            ADAPTER_ERRORS.RESPONSE_TOO_LARGE,
            `ردُّ المزوّدِ تجاوزَ ${HTTPS_ADAPTER_MAX_RESPONSE_BYTES} بايتاً فقُطِعَ النداءُ؛ وردٌّ بلا سقفٍ استنزافُ ذاكرةٍ لا بطءٌ.`,
            { adapterId: declaration.id, limit: HTTPS_ADAPTER_MAX_RESPONSE_BYTES },
          );
        }
        const { status, text } = response;
        if (status < 200 || status >= 300) {
          throw new InferenceAdapterError(
            ADAPTER_ERRORS.PROVIDER_REFUSED,
            `المزوّدُ «${declaration.provider}» ردَّ بالحالةِ ${status}: ${redact(text.slice(0, HTTPS_ADAPTER_MAX_REFUSAL_EXCERPT), secret)}`,
            { adapterId: declaration.id, status },
          );
        }
        /** @type {unknown} */
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          throw new InferenceAdapterError(
            ADAPTER_ERRORS.RESPONSE_UNREADABLE,
            `ردُّ المزوّدِ ليس JSON صالحاً: ${redact(/** @type {Error} */ (error).message, secret)}`,
            { adapterId: declaration.id },
          );
        }
        const output = pluck(parsed, outputPath);
        if (typeof output !== 'string') {
          throw new InferenceAdapterError(
            ADAPTER_ERRORS.RESPONSE_UNREADABLE,
            `مُخرَجُ المزوّدِ ليس نصّاً على المسارِ المُعلَنِ «${outputPath.join('.')}»؛ ولا يُخمَّنُ موضعُ المُخرَجِ في حقلٍ آخرَ يُشبِهُه.`,
            { adapterId: declaration.id, outputPath: outputPath.join('.') },
          );
        }
        /** @type {Record<string, unknown>} */
        const usage = {};
        for (const [name, route] of Object.entries(usagePaths)) {
          const value = pluck(parsed, route);
          if (value !== undefined) usage[name] = value;
        }
        const reported = modelPath === null ? undefined : pluck(parsed, modelPath);
        return {
          output,
          usage,
          // نموذجُ المزوّدِ كما أعلنَه هو **لا** كما وجَّهَ السجلُّ: العقدُ
          // يُقابِلُ الاثنينِ ويَرفعُ `MODEL_MISMATCH` إن افترقا، ومُوائمٌ
          // يُعيدُ ما وُجِّهَ إليه دائماً يُخفي تبديلَ المزوّدِ للنموذجِ.
          ...(typeof reported === 'string' ? { modelId: reported } : {}),
        };
      });
    },
  };
}

/**
 * يفحصُ ربطَ المُوائمِ ببوابةِ الخروجِ عندَ البناء (‏`WL-686`). **الفشلُ مغلقٌ في كلِّ وضع**:
 * مُوائمٌ بلا بوابةٍ حقيقيّةٍ لا يُبنى — لا في الإنتاجِ ولا خارجَه — فلا يبقى مسارٌ ينادي
 * الشبكةَ إن غابت البوابة. وبوابةٌ «تُشبِهُ» البوابةَ (‏كائنٌ بـ`send`) تُرفَضُ كذلك: كائنٌ
 * مُحاكٍ ينقلُ بلا تفويضٍ ولا سجلٍّ هو الثغرةُ نفسُها بثوبٍ آخر.
 *
 * @param {unknown} candidate
 * @param {string} adapterId
 * @returns {{ gate: EgressGate, actor: import('../../policy/model.mjs').PolicyActor, destination: string, classification: string, resourceId: string | undefined }}
 */
function assertEgressBinding(candidate, adapterId) {
  const binding = /** @type {Partial<HttpsAdapterEgress> | null | undefined} */ (candidate);
  // S-1 (‏`WL-686`): `instanceof` وحدَه يَعبُرُه `Object.create(EgressGate.prototype)` بـ`send` مُلصَق،
  // وصنفٌ فرعيٌّ يُعيدُ تعريفَ `send`. فالمقبولُ نسخةٌ حقيقيّةٌ (‏العلامةُ الخاصّة) من الصنفِ نفسِه بلا `send` خاصّ.
  const gate = binding?.gate;
  if (
    binding === null ||
    binding === undefined ||
    !EgressGate.isGenuine(gate) ||
    Object.getPrototypeOf(gate) !== EgressGate.prototype ||
    Object.hasOwn(gate, 'send')
  ) {
    refuse(
      ADAPTER_ERRORS.EGRESS_GATE_REQUIRED,
      `مُوائمُ الشبكةِ «${adapterId}» يُبنى بلا بوابةِ خروجٍ حقيقيّة؛ ونداءُ مزوّدٍ لا يمرُّ بـ\`EgressGate\` خروجٌ بلا تصريحٍ ولا سجلّ (‏G6، \`M6.05\`).`,
      { adapterId },
    );
  }
  const actor = /** @type {{ id?: unknown } | undefined} */ (binding.actor);
  if (actor === undefined || actor === null || typeof actor.id !== 'string' || actor.id === '') {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `مُوائمُ الشبكةِ «${adapterId}» بلا فاعلِ خروجٍ مُسمّى؛ والخروجُ يُفوَّضُ لفاعلٍ لا لمجهول.`,
      { adapterId, field: 'egress.actor' },
    );
  }
  const destination = binding.destination ?? adapterId;
  if (typeof destination !== 'string' || destination === '') {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `جهةُ خروجِ المُوائمِ «${adapterId}» ليست معرِّفاً نصّيّاً.`,
      { adapterId, field: 'egress.destination' },
    );
  }
  return {
    gate: /** @type {EgressGate} */ (binding.gate),
    actor: /** @type {import('../../policy/model.mjs').PolicyActor} */ (binding.actor),
    destination,
    classification: binding.classification ?? 'internal',
    resourceId: binding.resourceId,
  };
}

/**
 * النداءُ الوحيدُ إلى الخارج: `EgressGate.send`. ورفضُ البوابةِ يُعادُ رفضاً مُسمّىً للمُوائمِ
 * **بالرمزِ الأصليِّ في التفصيل**، والمفتاحُ محجوبٌ من كلِّ نصّ.
 *
 * @param {ReturnType<typeof assertEgressBinding>} egress
 * @param {{ adapterId: string, provider: string, purpose: string, modelId: string, body: Buffer, secret: string, envelope: { headers: Record<string, string>, expectedUri: string, caFile?: string, signal: AbortSignal, maxResponseBytes: number } }} call
 * @returns {Promise<{ status: number, text: string, overflow: boolean }>}
 */
async function sendThroughGate(egress, call) {
  // L2 (‏`WL-686`): عنوانٌ مسجَّلٌ يخالفُ عنوانَ الإعلانِ يُرفَضُ **قبلَ** `send` — أي قبلَ التفويضِ وخصمِ
  // الحصّةِ واستهلاكِ التذكرة. والناقلُ يُعيدُ الفحصَ نفسَه دفاعاً ثانياً. والجهةُ غيرُ المسجَّلةِ تُترَكُ
  // للبوابةِ (‏`EGRESS_DESTINATION_UNKNOWN` بسجلِّه).
  const registeredUri = egress.gate.destinationUri(egress.destination);
  if (registeredUri !== undefined && registeredUri !== call.envelope.expectedUri) {
    throw new InferenceAdapterError(
      ADAPTER_ERRORS.EGRESS_DESTINATION_MISMATCH,
      `الجهةُ المسجَّلةُ «${egress.destination}» عنوانُها غيرُ عنوانِ المزوّدِ «${call.provider}» المُعلَن؛ لا يُفوَّضُ خروجٌ إلى جهةٍ ثمّ يُنقَلُ إلى غيرِها.`,
      { adapterId: call.adapterId, destination: egress.destination },
    );
  }
  // S-5 (‏`WL-686`): وجذرُ الثقةِ كذلك — مسارُ جهةِ الإصدارِ في الإعلانِ يطابقُ المربوطَ بالجهةِ المسجَّلةِ
  // قبلَ التفويض؛ فإعدادٌ متنافرٌ لا يَخصِمُ حصّةً لخروجٍ سيرفضُه الناقل (‏`EGRESS_HTTPS_TRUST_MISMATCH`).
  if (
    registeredUri !== undefined &&
    call.envelope.caFile !== undefined &&
    egress.gate.destinationCaFile(egress.destination) !== call.envelope.caFile
  ) {
    throw new InferenceAdapterError(
      ADAPTER_ERRORS.EGRESS_DESTINATION_MISMATCH,
      `جهةُ الإصدارِ في إعلانِ المزوّدِ «${call.provider}» ليست المربوطةَ بالجهةِ المسجَّلةِ «${egress.destination}»؛ ولا يختارُ الإعلانُ مَن يُصدَّق.`,
      { adapterId: call.adapterId, destination: egress.destination, field: 'caFile' },
    );
  }
  /** @type {{ result: unknown }} */
  let sent;
  try {
    sent = await egress.gate.send({
      actor: egress.actor,
      destination: egress.destination,
      payload: call.body,
      classification: egress.classification,
      ...(egress.resourceId === undefined ? {} : { resourceId: egress.resourceId }),
      context: { channel: 'inference', adapterId: call.adapterId, purpose: call.purpose },
      envelope: call.envelope,
    });
  } catch (error) {
    if (error instanceof EgressError) {
      const transport = error.code === 'EGRESS_TRANSPORT_FAILED';
      throw new InferenceAdapterError(
        transport ? ADAPTER_ERRORS.TRANSPORT_FAILED : ADAPTER_ERRORS.EGRESS_REFUSED,
        transport
          ? `نداءُ المزوّدِ فشلَ في النقلِ: ${redact(error.message, call.secret)}`
          : `بوابةُ الخروجِ رفضت نداءَ المزوّدِ «${call.provider}» برمزِ ${error.code}: ${redact(error.message, call.secret)}`,
        { adapterId: call.adapterId, egressCode: error.code, destination: egress.destination },
      );
    }
    const failure = /** @type {Error} */ (error);
    throw new InferenceAdapterError(
      ADAPTER_ERRORS.TRANSPORT_FAILED,
      `نداءُ المزوّدِ فشلَ في النقلِ: ${redact(String(failure?.message ?? failure), call.secret)}`,
      { adapterId: call.adapterId, cause: redact(String(failure?.name ?? 'Error'), call.secret) },
    );
  }
  const result = /** @type {{ status?: unknown, text?: unknown, overflow?: unknown } | null} */ (
    sent.result
  );
  if (
    result === null ||
    typeof result !== 'object' ||
    typeof result.status !== 'number' ||
    typeof result.text !== 'string'
  ) {
    throw new InferenceAdapterError(
      ADAPTER_ERRORS.TRANSPORT_FAILED,
      'ناقلُ بوابةِ الخروجِ أعادَ ما ليس ردَّ `https` (‏حالةً ونصّاً)؛ والبوابةُ تُركَّبُ بـ`createHttpsEgressTransport`.',
      { adapterId: call.adapterId, destination: egress.destination },
    );
  }
  return { status: result.status, text: result.text, overflow: result.overflow === true };
}

/**
 * مسارُ شهادةِ جهةِ الإصدارِ من متغيّرٍ مُعلَنٍ. **مسارٌ لا شهادةٌ**: نصُّ
 * الشهادةِ في متغيّرِ بيئةٍ يُقرأُ في قائمةِ العمليّاتِ، على نفسِ اصطلاحِ
 * `STATE_TLS_CA_FILE` و`DATABASE_CA_FILE`.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @returns {string}
 */
function readCaPath(env, name) {
  const declared = env[name];
  if (typeof declared !== 'string' || declared.trim() === '') {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `متغيّرُ شهادةِ جهةِ الإصدارِ «${name}» مُعلَنٌ في المُوائمِ وغيرُ موجودٍ في البيئةِ؛ وإعلانٌ لا يُقابِلُه شيءٌ إعلانٌ لا يُحتَجُّ به.`,
      { field: name },
    );
  }
  const file = declared.trim();
  if (!fs.existsSync(file)) {
    refuse(
      ADAPTER_ERRORS.DECLARATION_INVALID,
      `شهادةُ جهةِ الإصدارِ المُعلَنةُ في «${name}» غيرُ موجودةٍ على المسارِ؛ ونداءٌ يَسقُطُ إلى المخزنِ الافتراضيِّ صامتاً نداءٌ لا يُعرَفُ مَن وثَّقَه.`,
      { field: name },
    );
  }
  return file;
}

/**
 * `execute` جاهزٌ لبوابةِ الاستدلالِ: المُوائمُ مُغلَّفاً بعقدِه، فلا طريقَ إلى
 * البوابةِ إلا عبرَ `assertAdapterResult` وبمُهلةٍ تُجهِضُ بإشارةٍ.
 *
 * @param {HttpsAdapterOptions} options
 * @returns {(call: { model: { id: string, purpose: string }, purpose: string, input: string }) => Promise<{ output: string, usage: { inputTokens?: number, outputTokens?: number, totalTokens?: number, cost?: number } }>}
 */
export function httpsExecutor(options) {
  return executorFor(createHttpsAdapter(options));
}
