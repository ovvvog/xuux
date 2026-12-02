// جذر الثقة — الإيقاف الشامل القابل للتحقق (M2.08).
//
// المشكلة التي يحلّها، بدقة: «الإيقاف الشامل» كان قائماً في **ذاكرة العملية**
// وحدها — `CrownGateway.stop()` يرفع علماً في كائنٍ حيّ، و`ExecutionKernel.stop()`
// يُدخل وضعاً آمناً في كائنٍ آخر. ولكل عملية كائناتها، فإيقافُ عملية لا يوقف
// أختها، وإعادةُ التشغيل تمحو الإيقاف نفسه فتستأنف الدولة العمل بلا إذن. أي أن
// «زر الإيقاف» كان زراً محلياً مؤقتاً، وهو بعينه ما ينقضه معيار هذه الخطوة:
// «عدة عمليات، إيقاف واحد، صفر تنفيذ بعده، ثم استئناف سليم».
//
// ما صار الآن:
//   • **توجيه إيقاف واحد مركزي دائم** على القرص، **موقَّع ملكياً**: من لا يملك
//     مفتاح الملك لا يستأنف الدولة. والتوقيع يجعل الإيقاف قراراً سيادياً لا
//     سطراً يكتبه أي حاملِ صلاحية كتابة.
//   • **كل مُنفِّذ يقرأ التوجيه قبل كل فعل** — لا نسخة في الذاكرة ولا ذاكرة
//     مؤقتة بعمر: القراءة من القرص في كل فعل هي ما يجعل الإيقاف فورياً على كل
//     العمليات القائمة. الثمن نداءُ نظامٍ لكل فعل، وهو ثمن مقبول لأن البديل
//     نافذةٌ يُنفَّذ فيها فعلٌ بعد الإيقاف.
//   • **الفشل مغلق (fail-closed)**: توجيهٌ تالف، أو توقيعٌ لا يتحقق، أو توجيهٌ
//     محذوف وقد كان موجوداً، أو عهدٌ متراجع ⇒ **الحالة إيقاف**، لا تشغيل. لأن
//     شبهةَ عبثٍ في زرّ الإيقاف تعني أنه لا يُوثق به، والتشغيل حينها أخطر من
//     التوقف. وهذا تطبيقٌ للمادة 9 من القاعدة الحاكمة.
//   • **العهد لا يتراجع** (`epoch`): كل توجيه يحمل رقم عهدٍ يزيد واحداً، مع
//     عدّاد أعلى مستوى مبلوغ على القرص. فإعادةُ توجيهٍ قديم موقَّع بحالة «تشغيل»
//     — وهو هجوم إعادة إرسال على زرّ الإيقاف — تُرفض بـ`STALE_HALT_DIRECTIVE`.
//   • **التوجيهات مترابطة في سجل تاريخ** (`previousDirectiveHash` + ملف تاريخ
//     مُلحَق): فحذفُ توجيهٍ أو دسُّ آخر من فرعٍ ثانٍ يظهر انكساراً، والتوجيه
//     الحالي يجب أن يكون آخرَ سطرٍ في التاريخ.
//   • **تأكيد إيقاف من كل عقدة**: العقدة تُسجَّل، ثم تُقرّ بالإيقاف في العهد
//     الجاري بملفٍ يُنشأ إنشاءً حصرياً. والاستئناف **يُرفض** ما دامت عقدةٌ حيّة
//     لم تُقرّ — فالإيقاف «قابل للتحقق» بالإقرارات لا بالثقة. وعقدةٌ ماتت لا
//     تمنع الاستئناف: موتُها إقرارٌ بأنها لا تُنفِّذ (ويُعلَن كذلك، لا يُخفى).
//   • **أقل امتياز**: العقدة تحمل **المفتاح العام وحده** فتقرأ وتُقرّ ولا تستطيع
//     إيقافاً ولا استئنافاً (`HALT_SIGNER_REQUIRED`). فمن يملك عقدة لا يملك
//     الدولة.
//
// ما لا يفعله (معلَن، لا مضمر):
//   • **ذرّيته ذرّية نظام ملفات واحد**: عبر آلات يحتاج مخزناً مشتركاً بضمانٍ
//     ذرّي، وهو قرار نشرٍ موضعه M5 لا قرار وحدة. وحتى ذلك الحين «كل عقدة» تعني
//     كل عقدة تشترك في هذا المسار.
//   • **لا يُجهض فعلاً جارياً**: يمنع بدءَ فعلٍ جديد. مقاطعة فعلٍ في منتصفه
//     تحتاج نقاط إجهاض داخل المُعالِجات نفسها، وهي في M5.
//   • **لا يمنع من يملك القرص والمفتاح معاً**، ولا من يعطّل العملية عن القراءة
//     أصلاً (منعُ ذلك يحتاج عزلاً وصلاحيات نظام، وهي في M10).
//   • **لا زمن موثوق**: `at` معلوماتيّ للتدقيق، والقرار كله على العهد لا الوقت.

import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign as signSignature,
  verify as verifySignature,
} from 'node:crypto';
import { dirname, join } from 'node:path';
import { beforeDurableWrite, fsyncDirectoryOrFail } from './commit-barrier.mjs';
import { fingerprint } from './identity.mjs';
import { isProductionRuntime } from './production-boot.mjs';
import { isWellFormedRoyalCommandBody, trustedRoyalVerifierFingerprint } from './royal-command.mjs';

/** لاحقة مجلد الإقرارات: ملفٌ لكل عقدة في كل عهد، وإنشاؤه الحصري هو ذرّيته. */
export const HALT_ACKS_SUFFIX = '.acks';

/** لاحقة مجلد العقد المسجَّلة: من يجب أن يُقرّ حتى يصير الإيقاف متحقَّقاً منه. */
export const HALT_NODES_SUFFIX = '.nodes';

/** لاحقة عدّاد أعلى عهدٍ بُلغ — وهو ما يمنع إعادة توجيهٍ قديم. */
export const HALT_EPOCH_SUFFIX = '.epoch';

/** لاحقة تاريخ التوجيهات المُلحَق: كل توجيه صدر، بترتيب صدوره. */
export const HALT_HISTORY_SUFFIX = '.history';

/**
 * قفلُ الإصدارِ على المساراتِ بلا حاجز (‏`WL-663`/`LIVE-71`): يُنشأُ ذرّياً بـ`link` فلا يُرى
 * نصفَ مكتوب، ويحملُ `pid:nonce`. لا يُستعمَلُ تحتَ الحاجزِ الإنتاجيّ — هناك الحاجزُ يُسلسِلُ
 * المعاملاتِ والكاتبُ الثاني ممنوعٌ (‏`D6`، `HALT_SECONDARY_WRITER_FORBIDDEN`).
 */
export const HALT_ISSUE_LOCK_SUFFIX = '.issue-lock';

/** رابط أول توجيه: لا سابق له، فيُصرَّح بذلك بدل تركه فارغاً. */
export const GENESIS_DIRECTIVE_HASH = 'GENESIS_HALT';

/** حالتا الدولة: تعمل أو موقوفة. ولا حالة ثالثة صامتة. */
export const HaltStates = ['running', 'halted'] as const;

export type HaltState = (typeof HaltStates)[number];

/** المادة التي تُوقَّع. كل ما يُحتجّ به لاحقاً يجب أن يكون داخلها. */
export interface HaltDirectiveBody {
  version: 1;
  /** عهدُ التوجيه، يزيد واحداً في كل إصدار ولا يتراجع أبداً. */
  epoch: number;
  state: HaltState;
  reason: string;
  at: string;
  kingId: string;
  /** إصدار مفتاح الملك الذي وقّع — قيدُ `M2.04`. */
  keyVersion: number;
  /** تجزئة التوجيه السابق، أو `GENESIS_HALT`. */
  previousDirectiveHash: string;
}

/** توجيه مكتمل: مادته، وتجزئتها، وتوقيع الملك عليها. */
export interface HaltDirective extends HaltDirectiveBody {
  hash: string;
  signature: string;
}

/** أعطاب القراءة. كلها تُفضي إلى حالة «موقوف»، فالفشل مغلق لا مفتوح. */
export const HaltProblems = [
  'HALT_DIRECTIVE_MISSING',
  'CORRUPT_HALT_DIRECTIVE',
  'HALT_HASH_MISMATCH',
  'HALT_SIGNATURE_INVALID',
  'HALT_KEY_VERSION_MISMATCH',
  'STALE_HALT_DIRECTIVE',
  'HALT_HISTORY_MISMATCH',
  'HALT_LINK_MISMATCH',
  // `WL-663` (‏`LIVE-72`): سطرٌ مكتملٌ (‏منتهٍ بسطرٍ جديد) لا يُحلَّلُ توجيهاً — لا يُتخطّى صامتاً.
  'CORRUPT_HALT_HISTORY',
  // `WL-663` (‏`LIVE-74`): ملفُّ العهدِ غائبٌ أو أدنى من آخرِ عهدٍ في التاريخ — والكاتبُ
  // الأمينُ يرفعُه **قبلَ** الإلحاق، فلا يكونُ أدنى إلّا بيدٍ أجنبيّة.
  'HALT_EPOCH_MISMATCH',
  // `WL-663` (‏`LIVE-74`): حاجزُ الالتزامِ مُسيَّجٌ (‏كاتبٌ أجنبيٌّ مكشوف) — ما على القرصِ
  // غيرُ موثوقٍ إلى الإقلاعِ التالي، فالقراءةُ مغلقةٌ لا `running`.
  'HALT_BARRIER_FENCED',
] as const;

export type HaltProblem = (typeof HaltProblems)[number];

/** أخطاء العمليات (لا نتائج القراءة)، مثبَّتة نصاً كي تُختبر ولا تُخمَّن. */
export const HaltErrorCodes = [
  'SOVEREIGN_HALT',
  'HALT_NOT_HALTED',
  'HALT_ALREADY_HALTED',
  'HALT_NOT_CONFIRMED',
  'UNKNOWN_HALT_NODE',
  'INVALID_HALT_NODE',
  'HALT_SIGNER_REQUIRED',
  // GPT-F05: لا يُقبل إقرارٌ إلا أن يكون موقَّعاً من مفتاح العقدة المسجَّل،
  // فلا يستطيع الانتقالَ عقدةٌ عن عقدةٍ أخرى، ولا يُقبل إقرارٌ منسوخٌ أو منقضٍ.
  'HALT_NODE_KEY_REQUIRED',
  'HALT_NODE_PROOF_REQUIRED',
  'HALT_NODE_PROOF_INVALID',
  // `UF-03`: مفتاحُ إيقافٍ شاهدُ عهدِه داخلَ ما يُمحى معَه لا يُركَّبُ في الإنتاج.
  'HALT_EPOCH_FLOOR_REQUIRED_IN_PRODUCTION',
  // `M11.04-F07`: ولا يُركَّبُ في الإنتاجِ مفتاحُ إيقافٍ بلا شاهدٍ **خارجَ**
  // البيانِ المختوم؛ فبيانٌ وحدَه شاهدٌ يُسترجَعُ أقدمُ منه بخاتَمٍ صحيح.
  'HALT_SEALED_LOG_REQUIRED_IN_PRODUCTION',
  'HALT_SECONDARY_WRITER_FORBIDDEN',
  'HALT_READ_ONLY',
  // `R5-B-07` (تقرير: R5-B-05): الإيقافُ والاستئنافُ فعلٌ سياديٌّ فلا
  // يصدرُ إلّا بأمرٍ ملكيٍّ موثَّقٍ حينَ المُحقِّقُ موصولٌ، ولا بلا تصريحِ
  // اختبارٍ حينَ لا مُحقِّقَ — فشلٌ مغلقٌ في الحالَينِ.
  'HALT_ROYAL_COMMAND_REQUIRED',
  // `R5-B-07`: وتصريحُ الإيقافِ غيرِ الموقَّعِ للاختباراتِ لا يُركَّبُ في
  // الإنتاجِ أصلًَ — يُرفضُ عندَ التركيبِ لا عندَ أوّلِ نداءٍ متجاوزٍ.
  'HALT_UNSIGNED_HALT_FORBIDDEN_IN_PRODUCTION',
  // `WL-302`: التوقيعُ يُثبِتُ مَن وقّعَ لا أنّ الأمرَ يجوزُ الآن. فبعدَ صحّةِ
  // التوقيعِ يُرفَضُ أمرٌ ناقصُ الصيغةِ، أو صدرَ على عهدٍ غيرِ الحاضرِ (إعادةُ
  // إرسالٍ — ولو بعدَ إعادةِ التشغيلِ)، أو قديمٌ، أو من المستقبلِ، أو بسببٍ غيرِ
  // المختومِ فيه، أو بلا ساعةٍ موثوقةٍ في الإنتاج.
  'HALT_ROYAL_COMMAND_STALE_EPOCH',
  'HALT_ROYAL_COMMAND_EXPIRED',
  'HALT_ROYAL_COMMAND_FROM_FUTURE',
  'HALT_ROYAL_COMMAND_REASON_MISMATCH',
  'HALT_TRUSTED_CLOCK_REQUIRED',
  // `WL-302`: مُحقِّقٌ في الإنتاجِ غيرُ مبنيٍّ بـ`createRoyalCommandVerifier`.
  'HALT_ROYAL_VERIFIER_UNTRUSTED',
  // `WL-663` (‏`LIVE-71`): إصدارٌ آخرُ سبقَ إلى العهدِ أو إلى رأسِ التاريخ — أمرٌ واحدٌ
  // لا يُنتجُ إلّا انتقالاً واحداً، فالمتأخّرُ يُرفَضُ بالاسمِ ولا يُصدِرُ عهداً ثانياً.
  'HALT_ISSUE_CONTENDED',
] as const;

/** أقصى عمرٍ للأمرِ الملكيِّ على مفتاحِ الإيقافِ افتراضاً: خمسُ دقائق. */
export const DEFAULT_ROYAL_COMMAND_MAX_AGE_MS = 5 * 60 * 1000;
/** أقصى تقدُّمٍ مقبولٍ للحظةِ الإصدارِ على الساعةِ الموثوقةِ: ثلاثون ثانية. */
export const DEFAULT_ROYAL_COMMAND_MAX_SKEW_MS = 30 * 1000;

/** ساعةٌ موثوقةٌ بالحدِّ الذي يحتاجُه مفتاحُ الإيقاف: لحظةٌ بالمللي ثانية أو رفض. */
export interface HaltTrustedClock {
  now(): number;
}

export type HaltErrorCode = (typeof HaltErrorCodes)[number];

/** خطأ الإيقاف: رسالته هي رمزه، وتفاصيله في حقول تُقرأ برمجياً لا من نص. */
export class HaltError extends Error {
  code: HaltErrorCode;
  /** سبب الإيقاف المعلَن في التوجيه، حين يكون الرفض بسببه. */
  reason?: string;
  /** عطب القراءة الذي أغلق الباب، إن كان الرفض فشلاً مغلقاً. */
  problem?: HaltProblem;
  epoch?: number;
  /** العقد الحيّة التي لم تُقرّ، حين يكون الرفض بسببها. */
  pending?: string[];
  detail?: string;

  /**
   * @param code - رمز الخطأ
   * @param extra - السبب والعطب والعهد والعقد المعلَّقة وتفصيل برمجي
   */
  constructor(
    code: HaltErrorCode,
    extra: {
      reason?: string;
      problem?: HaltProblem;
      epoch?: number;
      pending?: string[];
      detail?: string;
    } = {},
  ) {
    super(code);
    this.name = 'HaltError';
    this.code = code;
    if (extra.reason !== undefined) this.reason = extra.reason;
    if (extra.problem !== undefined) this.problem = extra.problem;
    if (extra.epoch !== undefined) this.epoch = extra.epoch;
    if (extra.pending !== undefined) this.pending = extra.pending;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

/**
 * أقلّ ما تحتاجه العقدة: تحققٌ ومعرّف. ولا توقيع — وهذا هو أقل الامتياز بعينه:
 * عقدةٌ تقرأ وتُقرّ ولا تستطيع أن تُوقف الدولة ولا أن تستأنفها.
 */
export interface HaltVerifier {
  id: string;
  verify(payload: object, signature: string): boolean;
  /** إن وُجدت، أُخذ منها رقم الإصدار الذي قَبِل التوقيع (هوية متعايشة). */
  verifyingVersion?(payload: object, signature: string): number | null;
  /** إن وُجد، فهو الإصدار الذي يوقّع الآن. */
  activeVersion?: number;
}

/** من يملك إصدار التوجيهات: متحقّقٌ يستطيع التوقيع كذلك. */
export interface HaltSigner extends HaltVerifier {
  sign(payload: object): string;
}

/**
 * موقّعٌ **غيرُ متزامنٍ** للتوجيهات (`WL-092`): مسنودٌ بتوكنِ HSM، فمفتاحُ F06
 * لا يخرجُ منه ولا يوقّعُ متزامناً. ولذلك لم يُوسَّع `HaltSigner` بل أُضيف عقدٌ
 * ثانٍ: لو زُيِّف التزامنُ لكان التوقيعُ من مادةٍ في ذاكرةِ العملية — وهو عينُ
 * ما يمنعُه هذا المسار. و`haltAsync`/`resumeAsync` هما بابُه الوحيد.
 */
export interface HaltAsyncSigner extends HaltVerifier {
  /**
   * يوقّعُ مادةَ التوجيهِ داخلَ التوكن.
   * @param payload - جسمُ التوجيهِ المنضبط
   * @returns التوقيعُ بترميز base64url
   */
  signAsync(payload: object): Promise<string>;
}

/**
 * مفتاح عقدة (GPT-F05): العقدة تحمل المفتاح الخاصّ وتُقدّم العامّ عند التسجيل،
 * وتوقّع إقرارها به. فلا يستطيع أحدٌ أن يُقرّ باسم عقدةٍ لا يملك مفتاحها، ولا
 * يُقبل إقرارٌ منسوخٌ بين عقدتين. مطابقٌ في الترميز لتوقيع الملك: Ed25519،
 * base64url، فوق تمثيلٍ كائنيّ منضبط.
 */
export interface HaltNodeKey {
  /** المفتاح العام بترميز PEM — يُخزَّن في سجل العقدة. */
  publicKeyPem: string;
  /** يوقّع المادة الكائنية المنضبطة ويرجعها base64url. */
  sign(payload: object): string;
}

/**
 * يبني المادة الموقَّعة للإقرار: تجزئة التوجيه + العهد + معرّف العقدة. ربطُ
 * الإقرار بالتوجيه والعهد هو ما يمنع إعادة استخدام إقرارٍ من عهدٍ منقضٍ أو
 * توجيهٍ مُبدَّل. والترتيب مثبَّتٌ بالبناء كي لا تكسر إعادةُ ترتيب الحقول
 * التواقيعَ المحفوظة.
 * @param directiveHash - تجزئة التوجيه الذي يُقرّ به
 * @param epoch - العهد الذي وقع فيه الإيقاف
 * @param nodeId - العقدة المُقرّة
 * @returns المادة المنضبطة الموقَّعة
 */
export function haltAckPayload(directiveHash: string, epoch: number, nodeId: string): object {
  return [directiveHash, epoch, nodeId];
}

/**
 * يتحقق من توقيع إقرار عقدة ضد مفتاحها العامّ المسجَّل. الفشل مغلق: كل ما لا
 * يمكن التحقق منه يُرجع `false`، فلا تُسقِط عقدةٌ تالفةٌ الدولةَ.
 * @param publicKeyPem - المفتاح العام للعقدة
 * @param payload - المادة الموقَّعة كما استُلمت
 * @param proof - التوقيع بترميز base64url
 * @returns صحّة التوقيع
 */
export function verifyHaltAckProof(publicKeyPem: string, payload: object, proof: string): boolean {
  if (typeof proof !== 'string' || proof === '') return false;
  try {
    const publicKey = createPublicKey(publicKeyPem);
    return verifySignature(
      null,
      Buffer.from(JSON.stringify(payload)),
      publicKey,
      Buffer.from(proof, 'base64url'),
    );
  } catch {
    return false;
  }
}

/**
 * يوقّع إقرار عقدة بمفتاحها الخاصّ — أداةٌ للاختبارات والأدوات. العقدة
 * المنتجة توقّع بنفسها؛ هذه الدالة تُيسّر بناء الإثبات في الاختبارات.
 * @param privateKeyPem - المفتاح الخاص للعقدة بترميز PEM
 * @param payload - المادة الموقَّعة
 * @returns التوقيع بترميز base64url
 */
export function signHaltAck(privateKeyPem: string, payload: object): string {
  return signSignature(
    null,
    Buffer.from(JSON.stringify(payload)),
    createPrivateKey(privateKeyPem),
  ).toString('base64url');
}

/** أقلّ ما يُحتاج من سجل الأحداث؛ كُتب واجهةً كي لا تعتمد الوحدة على صنف بعينه. */
export interface HaltEventSink {
  append(type: string, actor: string, data: object): unknown;
}

/**
 * مصرِفٌ **مختومٌ غيرُ متزامنٍ** لوقائعِ الإيقافِ (‏`M11.04-F07`، الشطرُ الثاني).
 *
 * المشكلةُ التي يحلُّها مقيسةٌ لا موصوفةٌ: قبلَه كانَ الإيقافُ السياديُّ لا يُخلِّفُ
 * أثراً إلاّ في مجلَّدِ `halt/` وفي بيانِ الجذرِ المختوم. فمن ملكَ القرصَ استرجعَ
 * بياناً **أقدمَ صحيحَ الخاتَمِ** ومحا `halt/` وحدَه وأبقى الدفترَ بايتاً ببايتٍ،
 * فعادَ التركيبُ `running`/`epoch=0` بعدَ إيقافٍ سياديٍّ: لقطةٌ **جزئيّةٌ** لا
 * كاملةٌ، فليست هي الحدَّ المُعلَنَ في `docs/adr/0006-…`.
 *
 * والشاهدُ الناجي هو السجلُّ المختومُ: جسمُ الواقعةِ مختومٌ داخلَ التوكنِ
 * (‏AES-256-GCM) فلا يُصطنَعُ من خارجِه، وسطورُه مسلسلةٌ بتجزئةٍ متسلسلةٍ فلا
 * يُحذَفُ سطرٌ منها بلا كسرٍ يُقاس. فمن أرادَ الرجوعَ لزمَه أن يُعيدَ السجلَّ
 * والمراسي معَ البيانِ في لقطةٍ واحدةٍ متّسقةٍ — وذاك هو الحدُّ المُعلَنُ نصّاً.
 */
export interface HaltSealedEventSink {
  appendSealed(type: string, actor: string, data: object): Promise<unknown>;
}

/** ما يحتاجه كل مُنفِّذ من هذه الوحدة: سطرٌ واحد يرفع الإيقاف اعتراضاً. */
export interface HaltGuard {
  assertOperational(): void;
}

/** نتيجة قراءة التوجيه: الحالة، ومعها العطب إن كان الإغلاق فشلاً مغلقاً. */
export interface HaltReading {
  state: HaltState;
  epoch: number;
  reason: string;
  at: string | null;
  directive: HaltDirective | null;
  problem?: HaltProblem;
  detail?: string;
}

/** عقدة مسجَّلة: من هي، وأي عملية تحملها، ومتى سُجّلت. */
export interface HaltNodeRecord {
  nodeId: string;
  pid: number;
  at: string;
  /** المفتاح العام للعقدة (GPT-F05) — بدونه لا يُقبل إقرارٌ منها. */
  nodeKeyPem?: string;
}

/** إقرار عقدة بالتوقف في عهدٍ بعينه. */
export interface HaltConfirmation {
  nodeId: string;
  epoch: number;
  /** تجزئة التوجيه الذي أُقرّ به (GPT-F05) — يربط الإقرار بالتوجيه لا بالعقد وحده. */
  directiveHash: string;
  pid: number;
  at: string;
  /** توقيع العقدة على (تجزئة التوجيه، العهد، المعرّف) — لا يُقبل الإقرار بدونه. */
  proof: string;
  detail?: string;
}

/** عقدة لم تُقرّ بعد، ومعها حياتها — والميتة لا تمنع الاستئناف. */
export interface PendingConfirmation {
  nodeId: string;
  pid: number;
  alive: boolean;
}

/**
 * حدٌّ أدنى دائمٌ للعهدِ، يسكنُ **خارجَ ملفّاتِ الإيقافِ الثلاثة**. عقدٌ بنيويٌّ
 * لا اقترانٌ بوحدةٍ، فيُحقَنُ في الاختبارِ ويُملأُ في الإنتاجِ من `StateManifest`.
 */
export interface HaltEpochFloor {
  read(): number;
  raise(value: number): void;
}

/** خيارات المفتاح: مزامنة القرص، وسجل أحداث اختياري للتدقيق. */
/** أقلُّ ما يلزمُ من حاجزِ الالتزامِ — يوافقُ `CommitCoordinator` بلا اقترانٍ بوحدتِه. */
export interface HaltCommitBarrier {
  run<T>(intent: string, fn: () => Promise<T> | T): Promise<T>;
  /**
   * سببُ التسييجِ إن سُيِّجَ الحاجز (‏`WL-663`/`LIVE-74`). اختياريٌّ للحواجزِ المختبريّة؛
   * والحاجزُ الإنتاجيُّ (‏`CommitCoordinator`) يكشفُه. غيرُ `null` ⇒ `read()` مغلق.
   */
  readonly fenced?: Error | null;
}

export interface HaltSwitchOptions {
  /** مزامنة القرص بعد كل كتابة. تعطيلها يُسرّع ويُضعف الضمان. */
  fsync?: boolean;
  log?: HaltEventSink | null;
  /**
   * مصرِفُ الوقائعِ المختومُ (‏`M11.04-F07`). المساراتُ غيرُ المتزامنةِ
   * (‏`haltAsync`/`resumeAsync`) تُلحقُ به وتنتظرُه، فيصيرُ لكلِّ إيقافٍ سياديٍّ
   * شاهدٌ مختومٌ **خارجَ** ما يُمحى معَه وخارجَ البيانِ الذي قد يُسترجَعُ أقدمَ.
   * وفشلُ الإلحاقِ يُرفَعُ: شاهدٌ ساقطٌ لا يُتجاوَزُ صامتاً.
   */
  logAsync?: HaltSealedEventSink | null;
  /**
   * الحدُّ الخارجيُّ للعهدِ (‏`UF-03`). أثبتَ العضوانِ أنّ حذفَ الثلاثيةِ
   * (توجيهٌ + تاريخٌ + عهدٌ) يُرجِعُ `running`/`epoch=0` بعدَ إيقافٍ سياديٍّ،
   * لأن الشاهدَ كان يسكنُ ما يشهدُ عليه.
   */
  epochFloor?: HaltEpochFloor | null;
  /**
   * ختمُ العهدِ بعدَ نشرِ توجيهٍ موقَّعٍ غيرِ متزامنٍ (‏`R3-A-01`). الرفعُ
   * متزامنٌ فلا يُوقَّعُ لحظتَه داخلَ التوكن؛ فيُنادى هذا الخطّافُ حيثُ يجوزُ
   * الانتظارُ، فيصيرُ العهدُ داخلَ متنٍ مختومٍ بلا تأخيرٍ إلى الإقلاعِ التالي.
   * وفشلُه يُرفَعُ: ختمٌ ساقطٌ لا يُتجاوَزُ صامتاً.
   */
  sealEpoch?: (() => Promise<void>) | null;
  /** بيئةُ التشغيلِ — تُقرأُ لمعرفةِ هل الحدُّ الخارجيُّ إلزامٌ أم لا. */
  env?: NodeJS.ProcessEnv;
  /**
   * `D6` (‏`WL-326`): حاجزُ الالتزامِ للكاتبِ الإنتاجيِّ الواحد. في الإنتاجِ لا يُركَّبُ
   * مفتاحُ إيقافٍ قابلٌ للكتابةِ بلاه: العمليّاتُ الخارجيّةُ تقرأُ (‏`readOnly`) وتُرسِلُ
   * قصداً مُصادَقاً (‏`halt-intents`) ولا تكتبُ الملفّات.
   */
  commitBarrier?: HaltCommitBarrier | null;
  /** قارئٌ لا يكتبُ أبداً — لكلِّ عمليةٍ غيرِ عمليةِ الجذرِ في الإنتاج. */
  readOnly?: boolean;
  /**
   * R5-B-07 (تقرير: R5-B-05): مُحقِّقُ الأمرِ الملكيِّ. حينَ يُوصَلُ لا
   * يصدرُ إيقافٌ ولا استئنافٌ إلّا بأمرٍ ملكيٍّ يُصدِّقُهُ هذا المُحقِّقُ،
   * والنداءُ المباشرُ بلا أمرٍ ممنوعٌ حتّى معَ تصريحِ الاختبار. والأمرُ
   * يُختمُ بعملِهِ (‏`halt`/`resume`) قبلَ التحقّقِ فلا يُعادُ تشغيلُ أمرِ
   * إيقافٍ استئنافاً. والمُحقِّقُ يَنظُرُ في الأمرِ سجلّاً مفتوحاً يَقرأُ منه ما
   * يشاءُ (المعرّفُ والعملُ ونحوُهما) بلا عقدِ صورةٍ مقفلة.
   */
  royalCommandVerifier?: ((command: Readonly<Record<string, unknown>>) => boolean) | null;
  /**
   * تصريحٌ للاختباراتِ المعزولةِ وحدها: يُجيزُ الإيقافَ والاستئنافَ بلا
   * أمرٍ ملكيٍّ حينَ لا مُحقِّقَ موصولاً. يُرفضُ تركيبُهُ في الإنتاجِ فشلاً
   * مغلقاً عندَ التركيبِ لا عندَ أوّلِ نداءٍ متجاوزٍ (‏R5-B-07).
   */
  allowUnsignedTestHalt?: boolean;
  /**
   * `WL-302`: الساعةُ الموثوقةُ التي تُقاسُ بها حداثةُ الأمرِ الملكيِّ. في
   * الإنتاجِ إلزامٌ (‏`AttestedClock`، تُوصَلُ بـ`useTrustedClock` بعدَ بنائِها)،
   * وغيابُها رفضٌ لكلِّ أمرٍ لا رجوعٌ إلى ساعةِ الجهاز.
   */
  clock?: HaltTrustedClock | null;
  /** أقصى عمرٍ للأمر (‏افتراضاً `DEFAULT_ROYAL_COMMAND_MAX_AGE_MS`). */
  maxCommandAgeMs?: number;
  /** أقصى تقدُّمٍ للأمرِ على الساعة (‏افتراضاً `DEFAULT_ROYAL_COMMAND_MAX_SKEW_MS`). */
  maxCommandSkewMs?: number;
}

/** خلاصة تشغيلية للأداة والتدقيق. */
export interface HaltDescription {
  state: HaltState;
  epoch: number;
  reason: string;
  at: string | null;
  problem?: HaltProblem;
  nodes: HaltNodeRecord[];
  confirmed: string[];
  pending: PendingConfirmation[];
  fullyConfirmed: boolean;
}

/**
 * يجزّئ مادة التوجيه. الترتيب مثبَّت بالبناء لا بترتيب الحقول في الشيفرة، كي لا
 * تكسر إعادةُ ترتيب حقلٍ تجزئةَ توجيهاتٍ محفوظة.
 * @param body - مادة التوجيه
 * @returns تجزئة SHA-256 بترميز ست عشري
 */
export function hashHaltBody(body: HaltDirectiveBody): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        body.version,
        body.epoch,
        body.state,
        body.reason,
        body.at,
        body.kingId,
        body.keyVersion,
        body.previousDirectiveHash,
      ]),
    )
    .digest('hex');
}

/**
 * يستخرج إصدار المفتاح الذي يوقّع الآن. هويةٌ بلا تدوير إصدارها 1 حكماً.
 * @param king - الموقّع أو المتحقّق
 * @returns رقم الإصدار
 */
export function haltKeyVersion(king: HaltVerifier): number {
  return king.activeVersion ?? 1;
}

/**
 * يبني متحقّقاً من المفتاح العام وحده — وهو ما تحمله العقدة في التشغيل: تقرأ
 * التوجيه وتتحقق منه ولا تستطيع إصداره.
 * @param publicKeyPem - المفتاح العام بترميز PEM
 * @returns متحقّق بلا قدرة توقيع
 */
export function royalVerifierFromPublicKey(publicKeyPem: string): HaltVerifier {
  const publicKey = createPublicKey(publicKeyPem);
  return {
    id: 'king:' + fingerprint(publicKey).slice(0, 24),
    verify(payload: object, signature: string): boolean {
      return verifySignature(
        null,
        Buffer.from(JSON.stringify(payload)),
        publicKey,
        Buffer.from(signature, 'base64url'),
      );
    },
  };
}

/**
 * ينتزع مادة التوجيه من سجلٍ مكتمل — نفس المادة التي وُقّعت لا نسخة منها.
 * @param directive - التوجيه المكتمل
 * @returns المادة الموقَّعة
 */
function bodyOf(directive: HaltDirective): HaltDirectiveBody {
  return {
    version: directive.version,
    epoch: directive.epoch,
    state: directive.state,
    reason: directive.reason,
    at: directive.at,
    kingId: directive.kingId,
    keyVersion: directive.keyVersion,
    previousDirectiveHash: directive.previousDirectiveHash,
  };
}

/**
 * مفتاح الإيقاف الشامل: علامة مركزية دائمة موقَّعة، يقرأها كل مُنفِّذ قبل كل
 * فعل، وتُقرّ بها كل عقدة قبل أن يُسمح بالاستئناف.
 */
/** نتيجةُ فحصِ سلسلةِ التاريخ (‏`verifyHistory`). */
export interface HaltChainVerdict {
  ok: boolean;
  directives: number;
  problem?: HaltProblem;
  problemAt?: number;
  /** آخرُ توجيهٍ في السلسلةِ السليمة (‏`ok` وحدَه). */
  last?: HaltDirective | null;
}

/** التاريخُ مقروءاً بصرامة: التوجيهاتُ، وموضعُ أوّلِ سطرٍ مكتملٍ تالف، والبايتات. */
interface HaltHistoryScan {
  directives: HaltDirective[];
  corruptAt: number | null;
  digest: string;
}

export class HaltSwitch implements HaltGuard {
  file: string;
  acksDir: string;
  nodesDir: string;
  epochFile: string;
  historyFile: string;
  king: HaltVerifier;

  #fsync: boolean;
  #log: HaltEventSink | null;
  #epochFloor: HaltEpochFloor | null;
  #logAsync: HaltSealedEventSink | null;
  #sealEpoch: (() => Promise<void>) | null;
  #royalCommandVerifier: ((command: Readonly<Record<string, unknown>>) => boolean) | null;
  #allowUnsignedTestHalt: boolean;
  #clock: HaltTrustedClock | null;
  #maxCommandAgeMs: number;
  #maxCommandSkewMs: number;
  #production: boolean;
  /** حاجزُ الكاتبِ الواحد (‏`WL-326`) أو `null` خارجَ الإنتاج. */
  #barrier: HaltCommitBarrier | null;
  /** قارئٌ لا يكتب. */
  #readOnly: boolean;
  /** `WL-302`: المُحقِّقُ مبنيٌّ على مفتاحٍ عامٍّ بـ`createRoyalCommandVerifier`؟ */
  #trustedVerifier: boolean;
  /**
   * ذاكرةُ التحقّقِ الصارمِ (‏`WL-663`): بصمةُ SHA-256 لبايتاتِ التاريخِ التي تحقّقت سلسلتُها
   * آخرَ مرّةٍ مع نتيجتِها. **ليست ذاكرةً للحالة**: التاريخُ يُقرأُ من القرصِ في كلِّ نداء،
   * وأيُّ بايتٍ يتغيّرُ يُسقِطُ الذاكرةَ فيُعادُ التحقّقُ كاملاً؛ وإنّما تُوفَّرُ كلفةُ التواقيعِ
   * على بايتاتٍ عينِها سبقَ التحقّقُ منها بالمُحقِّقِ نفسِه.
   */
  #chainCache: { digest: string; verdict: HaltChainVerdict } | null = null;

  /**
   * @param file - مسار ملف التوجيه الدائم
   * @param king - الملك: متحقّقٌ للعقد، وموقّعٌ لمن يُصدر
   * @param options - المزامنة وسجل الأحداث
   */
  /**
   * `LIVE-24`: معرّفُ المفتاحِ الملكيِّ الذي بُنيَ عليه المُحقِّقُ (‏`king:<بصمة>`)، أو `null`.
   * يُقرأُ للتدقيقِ وللاختبارِ: مفتاحُ الأمرِ غيرُ مفتاحِ التوجيهِ (‏`this.king`).
   * @returns المعرّف أو `null`
   */
  get royalKeyId(): string | null {
    if (this.#royalCommandVerifier === null) return null;
    const fp = trustedRoyalVerifierFingerprint(this.#royalCommandVerifier);
    return fp === null ? null : 'king:' + fp.slice(0, 24);
  }

  constructor(file: string, king: HaltVerifier, options: HaltSwitchOptions = {}) {
    this.file = file;
    this.acksDir = file + HALT_ACKS_SUFFIX;
    this.nodesDir = file + HALT_NODES_SUFFIX;
    this.epochFile = file + HALT_EPOCH_SUFFIX;
    this.historyFile = file + HALT_HISTORY_SUFFIX;
    this.king = king;
    this.#fsync = options.fsync ?? true;
    this.#log = options.log ?? null;
    this.#epochFloor = options.epochFloor ?? null;
    this.#logAsync = options.logAsync ?? null;
    this.#sealEpoch = options.sealEpoch ?? null;
    this.#royalCommandVerifier = options.royalCommandVerifier ?? null;
    this.#allowUnsignedTestHalt = options.allowUnsignedTestHalt ?? false;
    this.#clock = options.clock ?? null;
    this.#maxCommandAgeMs = options.maxCommandAgeMs ?? DEFAULT_ROYAL_COMMAND_MAX_AGE_MS;
    this.#maxCommandSkewMs = options.maxCommandSkewMs ?? DEFAULT_ROYAL_COMMAND_MAX_SKEW_MS;
    this.#production = isProductionRuntime(options.env ?? process.env);
    this.#barrier = options.commitBarrier ?? null;
    this.#readOnly = options.readOnly ?? false;
    this.#trustedVerifier =
      this.#royalCommandVerifier !== null &&
      trustedRoyalVerifierFingerprint(this.#royalCommandVerifier) !== null;
    // `WL-302`: في الإنتاجِ لا يُقبَلُ مُحقِّقٌ مُرتجَلٌ (‏`() => true` أو دالّةٌ
    // تقرأُ `command.id`): المُحقِّقُ يُبنى من مفتاحٍ عامٍّ فيُفرَضُ معه عقدُ
    // الأمرِ كاملاً (‏الصيغةُ والعهدُ والحداثةُ والسببُ). وخارجَ الإنتاجِ يبقى
    // المُحقِّقُ المعزولُ للاختباراتِ التي تفحصُ مساراً غيرَ التوقيع.
    if (this.#royalCommandVerifier !== null && !this.#trustedVerifier && this.#production) {
      throw new HaltError('HALT_ROYAL_VERIFIER_UNTRUSTED', {});
    }
    // R5-B-07 (تقرير: R5-B-05): أوّلاً — لا يُركَّبُ في الإنتاجِ مفتاحُ إيقافٍ
    // يُجيزُ الإيقافَ غيرَ الموقَّعِ بتصريحِ اختبارٍ: فشلٌ مغلقٌ عندَ التركيبِ
    // قبلَ كلِّ فحصٍ آخرَ، فلا يُمرَّرُ تصريحٌ ممنوعٌ إلى ما بعده.
    if (this.#allowUnsignedTestHalt && isProductionRuntime(options.env ?? process.env)) {
      throw new HaltError('HALT_UNSIGNED_HALT_FORBIDDEN_IN_PRODUCTION', {});
    }
    // في الإنتاجِ لا يُركَّبُ مفتاحُ إيقافٍ شاهدُه داخلَ ما يُمحى معَه: فشلٌ
    // مغلقٌ عندَ التركيبِ لا عندَ أوّلِ محوٍ (‏`UF-03`).
    // القارئُ (‏`readOnly`) لا يُنشئُ شيئاً ولا يكتب — ولا يُطلَبُ منه حدٌّ ولا سجلٌّ لأنّه لا يكتب.
    if (this.#readOnly) return;
    if (this.#epochFloor === null && isProductionRuntime(options.env ?? process.env)) {
      throw new HaltError('HALT_EPOCH_FLOOR_REQUIRED_IN_PRODUCTION', {});
    }
    // `M11.04-F07`: ولا يُركَّبُ في الإنتاجِ مفتاحٌ بلا شاهدٍ مختومٍ خارجَ البيانِ.
    // فشلٌ مغلقٌ عندَ التركيبِ لا عندَ أوّلِ استرجاعِ بيانٍ أقدم.
    if (this.#logAsync === null && isProductionRuntime(options.env ?? process.env)) {
      throw new HaltError('HALT_SEALED_LOG_REQUIRED_IN_PRODUCTION', {});
    }
    // `D6` (‏`WL-326`): في الإنتاجِ كاتبٌ واحدٌ هو عمليةُ الجذرِ بحاجزِها. غيرُها قارئٌ
    // (‏`readOnly`) يُرسِلُ قصداً ولا يكتب — ولا يُركَّبُ كاتبٌ ثانٍ ولو حملَ الحدَّ والسجلَّ
    // (‏`LIVE-34`). الفحصُ بعدَ فحوصِ التركيبِ الأخرى كي تبقى رموزُها كما هي.
    if (this.#production && this.#barrier === null) {
      throw new HaltError('HALT_SECONDARY_WRITER_FORBIDDEN', {});
    }
    mkdirSync(dirname(file), { recursive: true });
    mkdirSync(this.acksDir, { recursive: true });
    mkdirSync(this.nodesDir, { recursive: true });
  }

  /**
   * يقرأ التوجيه من القرص في كل نداء — بلا ذاكرة مؤقتة، لأن عملية أخرى قد
   * تكون أوقفت الدولة قبل جزء من الثانية. وكل عطبٍ يُفضي إلى «موقوف».
   * @returns الحالة الفعلية الآن
   */
  read(): HaltReading {
    // `WL-663` (‏`LIVE-74`): حاجزٌ مُسيَّجٌ يعني أنّ كاتباً أجنبيّاً كتبَ تحتَ الجذر — فما على
    // القرصِ لا يُوثَقُ به إلى الإقلاعِ التالي، والإيقافُ الذي سُيِّجَ لا يُترَكُ `running`.
    const fence = this.#barrier?.fenced ?? null;
    if (fence !== null) {
      return this.#closed('HALT_BARRIER_FENCED', this.#readEpoch(), fence.message);
    }
    const highWater = this.#readEpoch();
    if (!existsSync(this.file)) {
      // غياب التوجيه أصلاً ليس عبثاً: دولةٌ لم تُوقف يوماً. أما غيابه مع وجود
      // أثرٍ لتوجيه سابق (عهدٌ أو تاريخ) فهو محوٌ لزرّ الإيقاف ⇒ يُغلق الباب.
      if (highWater > 0 || existsSync(this.historyFile)) {
        return this.#closed('HALT_DIRECTIVE_MISSING', highWater, `آخر عهد ${highWater}`);
      }
      return { state: 'running', epoch: 0, reason: 'لا توجيه', at: null, directive: null };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return this.#closed('CORRUPT_HALT_DIRECTIVE', highWater, 'تعذّر تحليل التوجيه');
    }
    const directive = this.#asDirective(parsed);
    if (directive === null) {
      return this.#closed('CORRUPT_HALT_DIRECTIVE', highWater, 'حقول التوجيه ناقصة');
    }
    const body = bodyOf(directive);
    if (directive.hash !== hashHaltBody(body)) {
      return this.#closed('HALT_HASH_MISMATCH', directive.epoch);
    }
    const acceptedBy = this.king.verifyingVersion
      ? this.king.verifyingVersion(body, directive.signature)
      : this.king.verify(body, directive.signature)
        ? haltKeyVersion(this.king)
        : null;
    if (acceptedBy === null) {
      return this.#closed('HALT_SIGNATURE_INVALID', directive.epoch);
    }
    if (acceptedBy !== directive.keyVersion) {
      return this.#closed(
        'HALT_KEY_VERSION_MISMATCH',
        directive.epoch,
        `يزعم ${directive.keyVersion} وقَبِله ${acceptedBy}`,
      );
    }
    if (directive.epoch < highWater) {
      return this.#closed(
        'STALE_HALT_DIRECTIVE',
        directive.epoch,
        `عهد ${directive.epoch} وقد بُلغ ${highWater}`,
      );
    }
    // التوجيه الحالي يجب أن يكون آخرَ ما صدر: وإلا فقد أُعيد توجيهٌ سابق موقَّع
    // بعد محو العدّاد، وهو هجوم إعادة إرسال لا خطأ قراءة.
    // `WL-663` (‏`LIVE-68`/`69`/`70`/`72`): التاريخُ يُتحقَّقُ منه **وقتَ القراءة** لا في
    // `verifyHistory` وحدَه — سلسلةٌ موصولةٌ من النشأةِ بتواقيعَ صحيحة، وآخرُها هو التوجيهُ
    // الحاليُّ نفسُه. تاريخٌ فارغٌ مع توجيهٍ قائمٍ محوٌ لا «لا تاريخ»: الكاتبُ يُلحِقُ قبلَ النشر.
    const chain = this.#verifiedChain();
    if (!chain.ok) {
      return this.#closed(
        chain.problem ?? 'HALT_LINK_MISMATCH',
        directive.epoch,
        `التاريخ: ${chain.problem ?? '?'} عند ${chain.problemAt ?? '?'}`,
      );
    }
    const last = chain.last ?? null;
    if (last === null) {
      return this.#closed('HALT_HISTORY_MISMATCH', directive.epoch, 'توجيهٌ بلا تاريخ');
    }
    if (last.hash !== directive.hash) {
      return this.#closed('HALT_HISTORY_MISMATCH', directive.epoch, 'ليس آخر توجيه في التاريخ');
    }
    // `WL-663` (‏`LIVE-74`): ملفُّ العهدِ يُرفَعُ قبلَ الإلحاقِ دائماً، فغيابُه أو نزولُه تحتَ
    // آخرِ عهدٍ في التاريخِ لا يصنعُه انقطاع — بل يدٌ أجنبيّة. (‏ارتفاعُه فوقَه انقطاعٌ بعدَ
    // الرفعِ أو عبثٌ، وكلاهما مغلقٌ أعلاه بـ`STALE_HALT_DIRECTIVE`.)
    const stored = this.#readEpochFile();
    if (stored === null || stored < last.epoch) {
      return this.#closed(
        'HALT_EPOCH_MISMATCH',
        directive.epoch,
        `ملفُّ العهد ${stored ?? 'غائب'} وآخرُ التاريخ ${last.epoch}`,
      );
    }
    return {
      state: directive.state,
      epoch: directive.epoch,
      reason: directive.reason,
      at: directive.at,
      directive,
    };
  }

  /**
   * يقول إن كانت الدولة موقوفة الآن.
   * @returns الإيقاف
   */
  isHalted(): boolean {
    return this.read().state === 'halted';
  }

  /**
   * الحاجز الذي يُنادى **قبل كل فعل**: يرفع `SOVEREIGN_HALT` إن كانت الدولة
   * موقوفة، ومعه سببها والعطب إن كان الإغلاق فشلاً مغلقاً.
   */
  assertOperational(): void {
    const reading = this.read();
    if (reading.state !== 'halted') return;
    const extra: { reason: string; epoch: number; problem?: HaltProblem } = {
      reason: reading.reason,
      epoch: reading.epoch,
    };
    if (reading.problem !== undefined) extra.problem = reading.problem;
    throw new HaltError('SOVEREIGN_HALT', extra);
  }

  /**
   * R5-B-07 (تقرير: R5-B-05): بوّابةُ الأمرِ الملكيِّ على الإيقافِ والاستئناف.
   * الإيقافُ الشاملُ فعلٌ سياديٌّ فلا يصدرُ بنداءٍ مباشرٍ: حينَ المُحقِّقُ
   * موصولٌ يُطلَبُ أمرٌ ملكيٌّ يُصدِّقُهُ، والأمرُ يُختمُ بعملِهِ (‏`halt`
   * أو `resume`) قبلَ التحقّقِ فلا يُعادُ تشغيلُ أمرِ إيقافٍ استئنافاً. وحينَ
   * لا مُحقِّقَ موصولاً لا يُجازُ الإيقافُ غيرُ الموقَّعِ إلّا بتصريحِ اختبارٍ
   * صريحٍ — فالفشلُ مغلقٌ في الحالَينِ.
   * @param command - الأمرُ الملكيُّ المُزعَمُ، إن وُجِدَ
   * @param operation - العملُ المطلوبُ: `halt` أو `resume`
   */
  #requireRoyalCommand(
    command: unknown,
    operation: 'halt' | 'resume',
    reason: string,
    epoch: number,
  ): HaltError | null {
    if (this.#royalCommandVerifier === null) {
      if (this.#allowUnsignedTestHalt) return null;
      return new HaltError('HALT_ROYAL_COMMAND_REQUIRED', {
        detail: `لا مُحقِّقَ موصولاً ولا تصريحَ اختبارٍ — فشلٌ مغلقٌ — العملُ المطلوبُ: ${operation}`,
      });
    }
    if (typeof command !== 'object' || command === null) {
      return new HaltError('HALT_ROYAL_COMMAND_REQUIRED', {
        detail: `نداءٌ مباشرٌ بلا أمرٍ ملكيٍّ — العملُ المطلوبُ: ${operation}`,
      });
    }
    // العملُ يُختَمُ من النداءِ لا من الأمرِ: أمرُ halt يُقدَّمُ لـ resume فيُتحقَّقُ
    // منه بعملِ resume فيسقطُ توقيعُه.
    const stamped: Record<string, unknown> = { ...(command as Record<string, unknown>), operation };
    if (!this.#trustedVerifier) {
      // مُحقِّقُ اختبارٍ معزولٌ (‏خارجَ الإنتاجِ وحدَه — رُدَّ في البناءِ غيرُه).
      return this.#royalCommandVerifier(stamped)
        ? null
        : new HaltError('HALT_ROYAL_COMMAND_REQUIRED', {
            detail: `أمرٌ ملكيٌّ غيرُ موثَّقٍ — العملُ المطلوبُ: ${operation}`,
          });
    }
    if (!isWellFormedRoyalCommandBody(stamped)) {
      return new HaltError('HALT_ROYAL_COMMAND_REQUIRED', {
        detail: `ليس أمراً ملكيّاً: صيغةٌ ناقصةٌ (commandId · targetEpoch · reason · at) — العملُ المطلوبُ: ${operation}`,
      });
    }
    // ١ — الأصالةُ: هل وقّعَ المفتاحُ المُثبَّتُ هذا المتنَ؟
    if (!this.#royalCommandVerifier(stamped)) {
      return new HaltError('HALT_ROYAL_COMMAND_REQUIRED', {
        detail: `أمرٌ ملكيٌّ غيرُ موثَّقٍ — العملُ المطلوبُ: ${operation}`,
      });
    }
    // ٢ — التفويضُ على الحالةِ الحاضرةِ: التوقيعُ وحدَه لا يُجيزُ.
    if (stamped.reason !== reason) {
      return new HaltError('HALT_ROYAL_COMMAND_REASON_MISMATCH', {
        epoch,
        detail: 'السببُ المُمرَّرُ غيرُ المختومِ في الأمر',
      });
    }
    if (stamped.targetEpoch !== epoch) {
      return new HaltError('HALT_ROYAL_COMMAND_STALE_EPOCH', {
        epoch,
        detail: `صدرَ الأمرُ على العهدِ ${String(stamped.targetEpoch)} والعهدُ الحاضرُ ${epoch}`,
      });
    }
    let nowMs: number;
    try {
      if (this.#clock !== null) {
        nowMs = this.#clock.now();
      } else if (this.#production) {
        throw new Error('no trusted clock');
      } else {
        nowMs = Date.now();
      }
    } catch (error) {
      return new HaltError('HALT_TRUSTED_CLOCK_REQUIRED', {
        epoch,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
    if (!Number.isFinite(nowMs)) {
      return new HaltError('HALT_TRUSTED_CLOCK_REQUIRED', { epoch, detail: 'لحظةٌ غيرُ عدديّة' });
    }
    const atMs = Date.parse(stamped.at as string);
    if (atMs - nowMs > this.#maxCommandSkewMs) {
      return new HaltError('HALT_ROYAL_COMMAND_FROM_FUTURE', {
        epoch,
        detail: stamped.at as string,
      });
    }
    if (nowMs - atMs > this.#maxCommandAgeMs) {
      return new HaltError('HALT_ROYAL_COMMAND_EXPIRED', { epoch, detail: stamped.at as string });
    }
    return null;
  }

  /**
   * `WL-302`: يُوصِلُ الساعةَ الموثوقةَ بعدَ بنائِها — في الإنتاجِ تُبنى
   * `AttestedClock` بعدَ جذرِ الثقةِ، فلا تكونُ عندَ إنشاءِ المفتاح.
   * @param clock - الساعةُ الموثوقة
   */
  useTrustedClock(clock: HaltTrustedClock): void {
    if (typeof clock?.now !== 'function') {
      throw new HaltError('HALT_TRUSTED_CLOCK_REQUIRED', { detail: 'ساعةٌ بلا now()' });
    }
    this.#clock = clock;
  }

  /**
   * بيانُ الرفضِ في الأثرِ: لا يُذكَرُ فيه التوقيعُ ولا ما لم يُتحقَّقْ منه إلّا
   * وصفاً، فلا يصيرُ السجلُّ مخزنَ أوامرَ قابلةٍ للإعادة.
   * @param error - الرفض
   * @param operation - العملُ المطلوب
   * @param command - الأمرُ المقدَّم
   * @param epoch - العهدُ الحاضر
   * @returns الفاعلُ والحمولة
   */
  #rejectionRecord(
    error: HaltError,
    operation: 'halt' | 'resume',
    command: unknown,
    epoch: number,
  ): {
    actor: string;
    data: {
      operation: 'halt' | 'resume';
      code: string;
      epoch: number;
      commandId: string | null;
      targetEpoch: number | null;
      signerVerified: false;
    };
  } {
    const cmd =
      typeof command === 'object' && command !== null ? (command as Record<string, unknown>) : {};
    const text = (value: unknown): string | null =>
      typeof value === 'string' ? value.slice(0, 128) : null;
    return {
      actor: text(cmd.signerId) ?? 'unauthenticated',
      data: {
        operation,
        code: error.code,
        epoch,
        commandId: text(cmd.commandId),
        targetEpoch: typeof cmd.targetEpoch === 'number' ? cmd.targetEpoch : null,
        signerVerified: false,
      },
    };
  }

  /**
   * يُسجِّلُ الرفضَ متزامناً ثمّ يرفعُه. فشلُ التسجيلِ لا يُخفي الرفض.
   * @param error - الرفض
   * @param operation - العمل
   * @param command - الأمر
   * @param epoch - العهد
   */
  #rejectSync(
    error: HaltError,
    operation: 'halt' | 'resume',
    command: unknown,
    epoch: number,
  ): never {
    const { actor, data } = this.#rejectionRecord(error, operation, command, epoch);
    try {
      this.#log?.append('halt.command.rejected', actor, {
        operation: data.operation,
        code: data.code,
        epoch: data.epoch,
        commandId: data.commandId,
        targetEpoch: data.targetEpoch,
        signerVerified: data.signerVerified,
      });
    } catch {
      /* الرفضُ يُرفَعُ ولو تعذّرَ تسجيلُه */
    }
    throw error;
  }

  /**
   * يُسجِّلُ الرفضَ في السجلِّ المختومِ (‏إن وُصِلَ) ثمّ يرفعُه.
   * @param error - الرفض
   * @param operation - العمل
   * @param command - الأمر
   * @param epoch - العهد
   */
  async #rejectAsync(
    error: HaltError,
    operation: 'halt' | 'resume',
    command: unknown,
    epoch: number,
  ): Promise<never> {
    const { actor, data } = this.#rejectionRecord(error, operation, command, epoch);
    try {
      if (this.#logAsync !== null) {
        await this.#logAsync.appendSealed('halt.command.rejected', actor, {
          operation: data.operation,
          code: data.code,
          epoch: data.epoch,
          commandId: data.commandId,
          targetEpoch: data.targetEpoch,
          signerVerified: data.signerVerified,
        });
      } else {
        this.#log?.append('halt.command.rejected', actor, {
          operation: data.operation,
          code: data.code,
          epoch: data.epoch,
          commandId: data.commandId,
          targetEpoch: data.targetEpoch,
          signerVerified: data.signerVerified,
        });
      }
    } catch {
      /* الرفضُ يُرفَعُ ولو تعذّرَ تسجيلُه */
    }
    throw error;
  }

  /**
   * معرّفُ الأمرِ المقبولِ للأثر، أو null حين لا أمرَ (‏اختبارٌ معزول).
   * @param command - الأمر
   * @returns المعرّف
   */
  #commandIdOf(command: unknown): string | null {
    if (typeof command !== 'object' || command === null) return null;
    const id = (command as Record<string, unknown>).commandId;
    return typeof id === 'string' ? id : null;
  }

  /**
   * يُصدر إيقافاً شاملاً: توجيهٌ موقَّع بعهدٍ جديد يمنع كل فعلٍ في كل عقدة.
   * @param reason - سبب الإيقاف، يُسجَّل ويُعاد في كل رفض
   * @param command - الأمرُ الملكيُّ الموثِّقُ للإيقاف (‏R5-B-07)
   * @returns التوجيه الصادر
   */
  halt(reason = 'royal sovereign halt', command?: unknown): HaltDirective {
    this.#assertWritable();
    return this.#underIssueLock(() => this.#haltSync(reason, command));
  }

  /**
   * جسمُ `halt` تحتَ قفلِ الإصدار: الفحصُ والحجزُ والنشرُ في قسمٍ حرجٍ واحد (‏`LIVE-71`).
   * @param reason - السبب
   * @param command - الأمر
   * @returns التوجيه
   */
  #haltSync(reason: string, command?: unknown): HaltDirective {
    const current = this.read();
    const refused = this.#requireRoyalCommand(command, 'halt', reason, current.epoch);
    if (refused !== null) this.#rejectSync(refused, 'halt', command, current.epoch);
    if (current.state === 'halted' && current.problem === undefined) {
      throw new HaltError('HALT_ALREADY_HALTED', { epoch: current.epoch, reason: current.reason });
    }
    const directive = this.#issue('halted', reason);
    this.#log?.append('halt.issued', directive.kingId, {
      epoch: directive.epoch,
      reason: directive.reason,
      commandId: this.#commandIdOf(command),
    });
    return directive;
  }

  /**
   * يستأنف التشغيل: يُرفض ما دامت عقدةٌ حيّة لم تُقرّ بالتوقف، فالاستئناف لا
   * يقع على ظنٍّ بأن الجميع توقف.
   * @param reason - سبب الاستئناف، يُسجَّل
   * @param command - الأمرُ الملكيُّ الموثِّقُ للاستئناف (‏R5-B-07)
   * @returns التوجيه الصادر
   */
  resume(reason = 'royal resume', command?: unknown): HaltDirective {
    this.#assertWritable();
    return this.#underIssueLock(() => this.#resumeSync(reason, command));
  }

  /**
   * جسمُ `resume` تحتَ قفلِ الإصدار.
   * @param reason - السبب
   * @param command - الأمر
   * @returns التوجيه
   */
  #resumeSync(reason: string, command?: unknown): HaltDirective {
    const current = this.read();
    const refused = this.#requireRoyalCommand(command, 'resume', reason, current.epoch);
    if (refused !== null) this.#rejectSync(refused, 'resume', command, current.epoch);
    if (current.state !== 'halted') {
      throw new HaltError('HALT_NOT_HALTED', { epoch: current.epoch });
    }
    // توجيهٌ معطوب: عهدُه مجهول فلا تُشترط إقرارات عهدٍ لا يُعرف رقمه، ويُصدر
    // عهدٌ جديد نظيف. أما التوجيه السليم فيلزمه إقرار كل عقدة حيّة.
    if (current.problem === undefined) {
      const pending = this.pendingConfirmations().filter((node) => node.alive);
      if (pending.length > 0) {
        throw new HaltError('HALT_NOT_CONFIRMED', {
          epoch: current.epoch,
          pending: pending.map((node) => node.nodeId),
        });
      }
    }
    const directive = this.#issue('running', reason);
    this.#log?.append('halt.resumed', directive.kingId, {
      epoch: directive.epoch,
      reason: directive.reason,
      recoveredFrom: current.problem ?? null,
      commandId: this.#commandIdOf(command),
    });
    return directive;
  }

  /**
   * نظيرُ `halt` بتوقيعٍ داخلَ التوكن (F06). نفسُ الفحوصِ ونفسُ الترتيبِ ونفسُ
   * الأخطاء، والفرقُ الوحيدُ أن التوقيعَ نداءٌ غيرُ متزامنٍ لا استدعاءٌ محليّ.
   * @param reason - سبب الإيقاف، يُسجَّل ويُعاد في كل رفض
   * @param command - الأمرُ الملكيُّ الموثِّقُ للإيقاف (‏R5-B-07)
   * @returns التوجيه الصادر
   */
  async haltAsync(reason = 'royal sovereign halt', command?: unknown): Promise<HaltDirective> {
    this.#assertWritable();
    return this.#transitionAsync('halt', reason, command);
  }

  /**
   * نظيرُ `resume` بتوقيعٍ داخلَ التوكن (F06) — بنفسِ شرطِ الإقرارِ الكامل.
   * @param reason - سبب الاستئناف، يُسجَّل
   * @param command - الأمرُ الملكيُّ الموثِّقُ للاستئناف (‏R5-B-07)
   * @returns التوجيه الصادر
   */
  async resumeAsync(reason = 'royal resume', command?: unknown): Promise<HaltDirective> {
    this.#assertWritable();
    return this.#transitionAsync('resume', reason, command);
  }

  /**
   * الانتقالُ غيرُ المتزامنِ بثلاثِ خطواتٍ (‏`WL-663`/`LIVE-71`/`LIVE-73`):
   * 1. **الفحصُ والحجز** — الأمرُ والحالةُ ثمّ رفعُ العهدِ — معاملةٌ تُرقّى عبرَ الحاجزِ
   *    (‏قصدُ العمليّةِ نفسُه: `halt`/`resume`)، فالعهدُ محجوزٌ **دائماً** قبلَ أن يُوقَّع، ولا
   *    يُرجِعُه `B2` بعدَ انهيار. انهيارٌ بعدَها يحرقُ العهدَ ولا يُعيدُ توقيعَه.
   * 2. **التوقيعُ** داخلَ التوكن — خارجَ كلِّ معاملة.
   * 3. **النشر** — معاملةٌ ثانيةٌ (‏`<العمليّة>.publish`) تتحقّقُ أنّ الحجزَ ما زالَ لها وأنّ
   *    رأسَ التاريخِ لم يتحرّك (‏CAS)، ثمّ تُلحقُ وتنشرُ وتُختَمُ بشاهدِها.
   * وبلا حاجزٍ تجري الخطواتُ الثلاثُ تحتَ قفلِ الإصدار.
   * @param operation - العمليّة
   * @param reason - السبب
   * @param command - الأمر
   * @returns التوجيه الصادر
   */
  async #transitionAsync(
    operation: 'halt' | 'resume',
    reason: string,
    command?: unknown,
  ): Promise<HaltDirective> {
    const barrier = this.#barrier;
    if (barrier === null) {
      return this.#underIssueLockAsync(async () => {
        const prepared = await this.#prepareAsync(operation, reason, command);
        const signature = await prepared.signer.signAsync(prepared.body);
        return this.#commitAsync(operation, prepared, signature, command);
      });
    }
    const prepared = await barrier.run(operation, () =>
      this.#prepareAsync(operation, reason, command),
    );
    const signature = await prepared.signer.signAsync(prepared.body);
    return barrier.run(`${operation}.publish`, () =>
      this.#commitAsync(operation, prepared, signature, command),
    );
  }

  /**
   * الخطوةُ الأولى: الفحصُ ثمّ حجزُ العهد.
   * @param operation - العمليّة
   * @param reason - السبب
   * @param command - الأمر
   * @returns الجسمُ المحجوزُ والموقِّعُ وما استُؤنِفَ منه
   */
  async #prepareAsync(
    operation: 'halt' | 'resume',
    reason: string,
    command?: unknown,
  ): Promise<{
    body: HaltDirectiveBody;
    signer: HaltAsyncSigner;
    recoveredFrom: HaltProblem | null;
  }> {
    const current = this.read();
    const refused = this.#requireRoyalCommand(command, operation, reason, current.epoch);
    if (refused !== null) return this.#rejectAsync(refused, operation, command, current.epoch);
    if (operation === 'halt') {
      if (current.state === 'halted' && current.problem === undefined) {
        throw new HaltError('HALT_ALREADY_HALTED', {
          epoch: current.epoch,
          reason: current.reason,
        });
      }
    } else {
      if (current.state !== 'halted') {
        throw new HaltError('HALT_NOT_HALTED', { epoch: current.epoch });
      }
      if (current.problem === undefined) {
        const pending = this.pendingConfirmations().filter((node) => node.alive);
        if (pending.length > 0) {
          throw new HaltError('HALT_NOT_CONFIRMED', {
            epoch: current.epoch,
            pending: pending.map((node) => node.nodeId),
          });
        }
      }
    }
    const signer = this.#assertAsyncSigner();
    const body = this.#directiveBody(operation === 'halt' ? 'halted' : 'running', reason, signer);
    this.#reserve(body.epoch);
    return { body, signer, recoveredFrom: current.problem ?? null };
  }

  /**
   * الخطوةُ الثالثة: النشرُ بعدَ CAS، ثمّ الختمُ والشاهد.
   * @param operation - العمليّة
   * @param prepared - ما حُجِز
   * @param prepared.body - الجسم
   * @param prepared.recoveredFrom - ما استُؤنِفَ منه
   * @param signature - التوقيع
   * @param command - الأمر
   * @returns التوجيه
   */
  async #commitAsync(
    operation: 'halt' | 'resume',
    prepared: { body: HaltDirectiveBody; recoveredFrom: HaltProblem | null },
    signature: string,
    command?: unknown,
  ): Promise<HaltDirective> {
    const { body } = prepared;
    const directive = this.#publish({ ...body, hash: hashHaltBody(body), signature });
    if (this.#sealEpoch !== null) await this.#sealEpoch();
    // `M11.04-F07`: الشاهدُ المختومُ **يُنتظَرُ** لا يُطلَقُ ويُنسى. فإن سقطَ
    // الإلحاقُ سقطَ النداءُ: إيقافٌ بلا شاهدٍ خارجَ البيانِ يُسترجَعُ عنه.
    const event = operation === 'halt' ? 'halt.issued' : 'halt.resumed';
    const data: Record<string, unknown> = { epoch: directive.epoch, reason: directive.reason };
    if (operation === 'resume') data.recoveredFrom = prepared.recoveredFrom;
    data.commandId = this.#commandIdOf(command);
    if (this.#logAsync !== null) {
      await this.#logAsync.appendSealed(event, directive.kingId, data);
    } else {
      this.#log?.append(event, directive.kingId, data);
    }
    return directive;
  }

  /**
   * يُجري `fn` تحتَ قفلِ الإصدار (‏بلا حاجزٍ وحدَه).
   * @param fn - القسمُ الحرج
   * @returns ما أرجعَه
   */
  #underIssueLock<T>(fn: () => T): T {
    if (this.#barrier !== null) return fn();
    const release = this.#acquireIssueLock();
    try {
      return fn();
    } finally {
      release();
    }
  }

  /**
   * نظيرُه غيرُ المتزامن: القفلُ يبقى عبرَ الانتظار، فنداءٌ ثانٍ في العمليّةِ نفسِها يُرفَض.
   * @param fn - القسمُ الحرج
   * @returns ما أرجعَه
   */
  async #underIssueLockAsync<T>(fn: () => Promise<T>): Promise<T> {
    const release = this.#acquireIssueLock();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * يأخذُ قفلَ الإصدارِ أو يرفضُ بـ`HALT_ISSUE_CONTENDED`. يُنشأُ القفلُ ملفّاً مؤقّتاً كاملاً
   * ثمّ `link` إلى اسمِه (‏ذرّيٌّ: يفشلُ `EEXIST`)، فلا يُرى قفلٌ نصفُ مكتوب. وقفلُ عمليّةٍ ميّتةٍ
   * يُكسَرُ بـ`rename` إلى اسمٍ فريد — فلا يكسرُه كاسرانِ معاً — ثمّ يُعادُ الأخذ.
   * @returns مُحرِّرُ القفل
   */
  #acquireIssueLock(): () => void {
    const path = this.file + HALT_ISSUE_LOCK_SUFFIX;
    const token = `${process.pid}:${randomUUID()}\n`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const temporary = `${path}.writing-${process.pid}-${randomUUID()}`;
      const fd = openSync(temporary, 'wx');
      try {
        this.#writeAll(fd, token);
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(temporary, path);
        return () => {
          try {
            if (readFileSync(path, 'utf8') === token) rmSync(path, { force: true });
          } catch {
            /* قفلٌ كُسِرَ أو زالَ: لا شيءَ يُحرَّر */
          }
        };
      } catch (error) {
        if ((error as { code?: string }).code !== 'EEXIST') throw error;
      } finally {
        rmSync(temporary, { force: true });
      }
      let holder: string;
      try {
        holder = readFileSync(path, 'utf8');
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') continue;
        throw error;
      }
      const pid = Number.parseInt(holder.split(':')[0] ?? '', 10);
      if (this.#pidAlive(pid))
        throw new HaltError('HALT_ISSUE_CONTENDED', { detail: `قفلٌ بيدِ ${pid}` });
      const stale = `${path}.stale-${process.pid}-${randomUUID()}`;
      try {
        renameSync(path, stale);
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') continue;
        throw error;
      }
      const broken = readFileSync(stale, 'utf8');
      rmSync(stale, { force: true });
      // كُسِرَ قفلٌ حيٌّ أُخِذَ بينَ القراءةِ والكسر؟ صاحبُه يمضي وحدَه، وهذا يُرفَض.
      const brokenPid = Number.parseInt(broken.split(':')[0] ?? '', 10);
      if (broken !== holder && this.#pidAlive(brokenPid)) {
        throw new HaltError('HALT_ISSUE_CONTENDED', { detail: `قفلٌ بيدِ ${brokenPid}` });
      }
    }
    throw new HaltError('HALT_ISSUE_CONTENDED', {});
  }

  /**
   * يسجّل عقدة تنفيذ: من يجب أن يُقرّ بالتوقف حتى يصير الإيقاف متحقَّقاً منه.
   * التسجيل يُحدَّث في كل إقلاع لأن رقم العملية يتغير.
   *
   * GPT-F05: يُقبل تسجيلٌ بمفتاح عقدة (Ed25519). المفتاح العامّ يُخزَّن في
   * السجل، ولا يُقبل إقرارٌ من العقدة إلا أن يكون موقَّعاً بمفتاحها الخاصّ
   * فوق (تجزئة التوجيه، العهد، المعرّف). فلا يستطيع أحدٌ أن يُقرّ باسم عقدةٍ لا
   * يملك مفتاحها، ولا يُقبل إقرارٌ منسوخٌ من عقدةٍ أخرى. والعقدة بلا مفتاح
   * تبقى معلَّقة لا تُقرّ — فالفشل مغلق: من لا يُثبت إقراره لا يُقبل منه.
   * @param nodeId - معرّف العقدة
   * @param options - رقم العملية، ومفتاح العقدة اختياريّ
   * @returns سجل العقدة
   */
  registerNode(
    nodeId: string,
    options: { pid?: number; nodeKey?: HaltNodeKey } = {},
  ): HaltNodeRecord {
    this.#assertWritable();
    const id = this.#assertNodeId(nodeId);
    const pid = options.pid ?? process.pid;
    const record: HaltNodeRecord = { nodeId: id, pid, at: new Date().toISOString() };
    if (options.nodeKey !== undefined) {
      record.nodeKeyPem = options.nodeKey.publicKeyPem;
    }
    this.#writeAtomic(join(this.nodesDir, this.#key(id) + '.json'), JSON.stringify(record) + '\n');
    return record;
  }

  /**
   * يشطب تسجيل عقدة توقفت نهائياً، فلا تظل تمنع الاستئناف بعد رجوعها للحياة.
   * @param nodeId - معرّف العقدة
   */
  unregisterNode(nodeId: string): void {
    const id = this.#assertNodeId(nodeId);
    this.#assertWritable();
    beforeDurableWrite(join(this.nodesDir, this.#key(id) + '.json'), 'replace');
    rmSync(join(this.nodesDir, this.#key(id) + '.json'), { force: true });
  }

  /**
   * العقد المسجَّلة ومعها حياتها.
   * @returns العقد مرتَّبة بمعرّفاتها
   */
  nodes(): (HaltNodeRecord & { alive: boolean })[] {
    const records: (HaltNodeRecord & { alive: boolean })[] = [];
    if (!existsSync(this.nodesDir)) return records;
    for (const name of readdirSync(this.nodesDir)) {
      if (name.startsWith('.')) continue;
      const record = this.#readJson<HaltNodeRecord>(join(this.nodesDir, name));
      if (record === null || typeof record.nodeId !== 'string') continue;
      records.push({ ...record, alive: this.#pidAlive(record.pid) });
    }
    return records.sort((left, right) => left.nodeId.localeCompare(right.nodeId));
  }

  /**
   * `registerNode` عبرَ الحاجز (‏`WL-326`) — المسارُ الإنتاجيُّ لتسجيلِ عقدة.
   * @param nodeId - المعرّف
   * @param options - رقمُ العمليةِ ومفتاحُ العقدة
   * @returns السجلّ
   */
  async registerNodeAsync(
    nodeId: string,
    options: { pid?: number; nodeKey?: HaltNodeKey } = {},
  ): Promise<HaltNodeRecord> {
    this.#assertWritable();
    if (this.#barrier === null) return this.registerNode(nodeId, options);
    return this.#barrier.run('halt.register', () => this.registerNode(nodeId, options));
  }

  /**
   * `unregisterNode` عبرَ الحاجز.
   * @param nodeId - المعرّف
   */
  async unregisterNodeAsync(nodeId: string): Promise<void> {
    this.#assertWritable();
    if (this.#barrier === null) {
      this.unregisterNode(nodeId);
      return;
    }
    await this.#barrier.run('halt.unregister', () => this.unregisterNode(nodeId));
  }

  /**
   * `confirmHalt` عبرَ الحاجز — والإقرارُ لا يُرجَعُ قبلَ أن يدوم (‏`D3`).
   * @param nodeId - المعرّف
   * @param proof - إثباتُ العقدة
   * @param detail - تفصيل
   * @returns الإقرار
   */
  async confirmHaltAsync(
    nodeId: string,
    proof?: string,
    detail?: string,
  ): Promise<HaltConfirmation> {
    this.#assertWritable();
    if (this.#barrier === null) return this.confirmHalt(nodeId, proof, detail);
    return this.#barrier.run('halt.confirm', () => this.confirmHalt(nodeId, proof, detail));
  }

  /** قارئٌ لا يكتب: كلُّ فعلٍ يمسُّ القرصَ مرفوضٌ برمزِه (‏`D6`). */
  #assertWritable(): void {
    if (this.#readOnly) throw new HaltError('HALT_READ_ONLY', {});
  }

  /**
   * إقرار عقدة بالتوقف في العهد الجاري. الإقرار ثابت: نداءٌ ثانٍ لا يُنشئ
   * إقراراً ثانياً ولا يُبدّل وقت الأول، لأن وقت التوقف هو الأول لا الأخير.
   *
   * GPT-F05: لا يُقبل الإقرار إلا أن يكون موقَّعاً من مفتاح العقدة المسجَّل،
   * فوق (تجزئة التوجيه، العهد، المعرّف). فيتحقق:
   *   • عقدةٌ بلا مفتاح مسجَّل ⇒ `HALT_NODE_KEY_REQUIRED` (تبقى معلَّقة).
   *   • إقرارٌ بلا إثبات ⇒ `HALT_NODE_PROOF_REQUIRED`.
   *   • إثباتٌ لا يطابق مفتاح العقدة فوق المادة المنضبطة ⇒ `HALT_NODE_PROOF_INVALID`.
   * والإقرار الموجود يُعاد التحقق منه عند القراءة، فلا يُقبل ملفٌ منسوخٌ من
   * عقدةٍ أخرى: تواقيعها لا تُطابق مفتاح هذه العقدة.
   * @param nodeId - معرّف العقدة
   * @param proof - توقيع العقدة على (التجزئة، العهد، المعرّف) بترميز base64url
   * @param detail - تفصيل تشغيلي يُسجَّل (كعدد الأفعال المرفوضة)
   * @returns الإقرار المحفوظ
   */
  confirmHalt(nodeId: string, proof?: string, detail?: string): HaltConfirmation {
    this.#assertWritable();
    const id = this.#assertNodeId(nodeId);
    const reading = this.read();
    if (reading.state !== 'halted') {
      throw new HaltError('HALT_NOT_HALTED', { epoch: reading.epoch });
    }
    const nodeRecord = this.#readJson<HaltNodeRecord>(join(this.nodesDir, this.#key(id) + '.json'));
    if (nodeRecord === null || typeof nodeRecord.nodeId !== 'string') {
      throw new HaltError('UNKNOWN_HALT_NODE', { detail: id });
    }
    if (typeof nodeRecord.nodeKeyPem !== 'string' || nodeRecord.nodeKeyPem === '') {
      throw new HaltError('HALT_NODE_KEY_REQUIRED', { detail: id });
    }
    const directiveHash = reading.directive?.hash ?? '';
    const payload = haltAckPayload(directiveHash, reading.epoch, id);
    if (typeof proof !== 'string' || proof === '') {
      throw new HaltError('HALT_NODE_PROOF_REQUIRED', { detail: id });
    }
    if (!verifyHaltAckProof(nodeRecord.nodeKeyPem, payload, proof)) {
      throw new HaltError('HALT_NODE_PROOF_INVALID', { detail: id });
    }
    const path = this.#ackPath(id, reading.epoch);
    // إن وُجد إقرارٌ صحيحٌ لهذه العقدة فوق مادته، أُعيد كما هو — فالإقرار ثابتٌ لا
    // يُبدّل وقتُه. وإن وُجد ملفٌ غيرُ صالحٍ (منسوخٌ من عقدةٍ أخرى، أو معبثٌ به)،
    // عُدّ كأنه غائبٌ وكُتب فوقه: لا يُسمح لملفٍ مزيفٍ أن يحبس عقدةً في pending.
    const existing = this.#readJson<HaltConfirmation>(path);
    if (existing !== null && this.#ackProofValid(existing, nodeRecord.nodeKeyPem)) {
      return existing;
    }
    const confirmation: HaltConfirmation = {
      nodeId: id,
      epoch: reading.epoch,
      directiveHash,
      pid: process.pid,
      at: new Date().toISOString(),
      proof,
    };
    if (detail !== undefined) confirmation.detail = detail;
    this.#writeAtomic(path, JSON.stringify(confirmation) + '\n');
    this.#log?.append('halt.confirmed', id, { epoch: confirmation.epoch });
    return confirmation;
  }

  /**
   * يتحقق من أن إقراراً مقروءاً موقَّعٌ بمفتاح عقدته فوق مادته المنضبطة. هو
   * ما يمنع قبول ملفٍ منسوخٍ من عقدةٍ أخرى: تواقيعها لا تُطابق مفتاح هذه.
   * @param confirmation - الإقرار المقروء
   * @param publicKeyPem - المفتاح العام للعقدة المسجَّلة
   * @returns صحّة الإثبات
   */
  #ackProofValid(confirmation: HaltConfirmation, publicKeyPem: string): boolean {
    if (typeof confirmation.proof !== 'string') return false;
    const payload = haltAckPayload(
      confirmation.directiveHash,
      confirmation.epoch,
      confirmation.nodeId,
    );
    return verifyHaltAckProof(publicKeyPem, payload, confirmation.proof);
  }

  /**
   * إقرارات عهدٍ بعينه — والافتراض العهد الجاري.
   *
   * GPT-F05: لا يُحسب إقرارٌ إلا أن يكون موقَّعاً بمفتاح عقدته. فملفٌ منسوخٌ
   * من عقدةٍ أخرى — تواقيعها لا تُطابق مفتاح هذه — يُستبعد، فلا يُنتحَل
   * إقرارٌ من عقدةٍ على عقدةٍ أخرى.
   * @param epoch - العهد المطلوب
   * @returns الإقرارات مرتَّبة بأوقاتها
   */
  confirmations(epoch: number = this.read().epoch): HaltConfirmation[] {
    const found: HaltConfirmation[] = [];
    if (!existsSync(this.acksDir)) return found;
    for (const name of readdirSync(this.acksDir)) {
      if (name.startsWith('.')) continue;
      const record = this.#readJson<HaltConfirmation>(join(this.acksDir, name));
      if (record === null || record.epoch !== epoch) continue;
      if (!this.#ackProofValidFor(record)) continue;
      found.push(record);
    }
    return found.sort((left, right) => left.at.localeCompare(right.at));
  }

  /**
   * يتحقق من إثبات إقرارٍ مقروء ضد مفتاح عقدته المسجَّلة. يربط ملف الإقرار
   * بالعقدة التي تدّعيه، لا بالمسار وحده.
   * @param confirmation - الإقرار المقروء
   * @returns صحّة الإثبات
   */
  #ackProofValidFor(confirmation: HaltConfirmation): boolean {
    if (typeof confirmation.nodeId !== 'string') return false;
    const nodeRecord = this.#readJson<HaltNodeRecord>(
      join(this.nodesDir, this.#key(confirmation.nodeId) + '.json'),
    );
    if (nodeRecord === null || typeof nodeRecord.nodeKeyPem !== 'string') return false;
    return this.#ackProofValid(confirmation, nodeRecord.nodeKeyPem);
  }

  /**
   * العقد المسجَّلة التي لم تُقرّ بالعهد الجاري.
   * @returns العقد المعلَّقة ومعها حياتها
   */
  pendingConfirmations(): PendingConfirmation[] {
    const epoch = this.read().epoch;
    const confirmed = new Set(this.confirmations(epoch).map((record) => record.nodeId));
    return this.nodes()
      .filter((node) => !confirmed.has(node.nodeId))
      .map((node) => ({ nodeId: node.nodeId, pid: node.pid, alive: node.alive }));
  }

  /**
   * هل تحقّق الإيقاف من كل عقدة؟ العقدة الميتة محسوبة مُقرّة بموتها — وذلك
   * معلَن لا مضمر، لأن عملية غير موجودة لا تُنفّذ فعلاً.
   * @returns تمام التحقق
   */
  isFullyConfirmed(): boolean {
    return this.pendingConfirmations().every((node) => !node.alive);
  }

  /**
   * يتحقق من تاريخ التوجيهات كله: العهود متصلة، والروابط سليمة، والتوقيعات
   * صحيحة، والتوجيه الحالي هو آخرها.
   * @returns النتيجة، ومعها موضع الانكسار وسببه إن وُجد
   */
  verifyHistory(): { ok: boolean; directives: number; problem?: HaltProblem; problemAt?: number } {
    const { last: _last, ...verdict } = this.#verifiedChain();
    void _last;
    return verdict;
  }

  /**
   * السلسلةُ متحقَّقاً منها بصرامة، بذاكرةٍ على بصمةِ البايتاتِ وحدَها (‏`WL-663`).
   * القاعدة: كلُّ سطرٍ مكتملٍ توجيهٌ صالح، وتجزئتُه تطابقُ جسمَه، ووصلتُه هي تجزئةُ سابقِه
   * (‏أو `GENESIS_HALT`)، وعهدُه **أكبرُ** من عهدِ سابقِه، وتوقيعُه مقبول. الوصلةُ تكشفُ
   * الحذفَ والإدراجَ وإعادةَ الترتيب؛ والعهدُ يُشترطُ تزايدُه لا تتابعُه، لأنّ العهدَ يُحجَزُ
   * قبلَ التوقيعِ ولا يُعادُ توقيعُه (‏`LIVE-67`/`LIVE-71`): انقطاعٌ بعدَ الحجزِ يحرقُ عهداً
   * فيبقى ثقباً **مشروحاً** لا كسراً. الذيلُ غيرُ المنتهي بسطرٍ جديدٍ إلحاقٌ لم يكتمل، فلا يُعَدّ.
   * @returns الحكمُ وآخرُ توجيهٍ في السلسلةِ السليمة
   */
  #verifiedChain(): HaltChainVerdict {
    const scan = this.#scanHistory();
    if (this.#chainCache !== null && this.#chainCache.digest === scan.digest) {
      return this.#chainCache.verdict;
    }
    const verdict = this.#checkChain(scan);
    this.#chainCache = { digest: scan.digest, verdict };
    return verdict;
  }

  /**
   * @param scan - التاريخُ مقروءاً بصرامة
   * @returns الحكم
   */
  #checkChain(scan: HaltHistoryScan): HaltChainVerdict {
    const { directives } = scan;
    if (scan.corruptAt !== null) {
      return {
        ok: false,
        directives: directives.length,
        problem: 'CORRUPT_HALT_HISTORY',
        problemAt: scan.corruptAt,
      };
    }
    let previousHash = GENESIS_DIRECTIVE_HASH;
    let previousEpoch = 0;
    for (const [index, directive] of directives.entries()) {
      const at = index + 1;
      const body = bodyOf(directive);
      if (directive.hash !== hashHaltBody(body)) {
        return {
          ok: false,
          directives: directives.length,
          problem: 'HALT_HASH_MISMATCH',
          problemAt: at,
        };
      }
      if (directive.previousDirectiveHash !== previousHash) {
        return {
          ok: false,
          directives: directives.length,
          problem: 'HALT_LINK_MISMATCH',
          problemAt: at,
        };
      }
      if (directive.epoch <= previousEpoch) {
        return {
          ok: false,
          directives: directives.length,
          problem: 'STALE_HALT_DIRECTIVE',
          problemAt: at,
        };
      }
      const accepted = this.king.verifyingVersion
        ? this.king.verifyingVersion(body, directive.signature)
        : this.king.verify(body, directive.signature)
          ? haltKeyVersion(this.king)
          : null;
      if (accepted === null) {
        return {
          ok: false,
          directives: directives.length,
          problem: 'HALT_SIGNATURE_INVALID',
          problemAt: at,
        };
      }
      previousHash = directive.hash;
      previousEpoch = directive.epoch;
    }
    return {
      ok: true,
      directives: directives.length,
      last: directives[directives.length - 1] ?? null,
    };
  }

  /**
   * يقرأُ التاريخَ بصرامة: السطرُ المكتملُ (‏منتهٍ بسطرٍ جديد) إمّا توجيهٌ وإمّا عطبٌ بموضعِه —
   * لا يُتخطّى (‏`LIVE-72`). والسطرُ الفارغُ المكتملُ عطبٌ أيضاً: الكاتبُ لا يكتبُه.
   * @returns التوجيهات، وموضعُ أوّلِ عطب، وبصمةُ البايتات
   */
  #scanHistory(): HaltHistoryScan {
    let raw: Buffer;
    try {
      raw = readFileSync(this.historyFile);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error;
      return { directives: [], corruptAt: null, digest: 'absent' };
    }
    const digest = createHash('sha256').update(raw).digest('hex');
    const parts = raw.toString('utf8').split('\n');
    parts.pop();
    const directives: HaltDirective[] = [];
    for (const [index, line] of parts.entries()) {
      let parsed: unknown;
      try {
        parsed = line.length === 0 ? null : JSON.parse(line);
      } catch {
        parsed = null;
      }
      const directive = parsed === null ? null : this.#asDirective(parsed);
      if (directive === null) return { directives, corruptAt: index + 1, digest };
      directives.push(directive);
    }
    return { directives, corruptAt: null, digest };
  }

  /**
   * تاريخ التوجيهات كما هو على القرص — **عرضٌ متسامح** للتدقيقِ والأداة: الذيلُ المقطوعُ
   * يُتجاوز، والسطرُ التالفُ يُتجاوزُ هنا وحدَه. الحكمُ ليس هنا: `read()` و`verifyHistory()`
   * يقرآنِ بصرامةٍ فيُسمّيانِ العطبَ بموضعِه (‏`CORRUPT_HALT_HISTORY`، `WL-663`/`LIVE-72`).
   * @returns التوجيهات بترتيب صدورها
   */
  history(): HaltDirective[] {
    if (!existsSync(this.historyFile)) return [];
    const parts = readFileSync(this.historyFile, 'utf8').split('\n');
    parts.pop();
    const directives: HaltDirective[] = [];
    for (const line of parts) {
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const directive = this.#asDirective(parsed);
      if (directive !== null) directives.push(directive);
    }
    return directives;
  }

  /**
   * خلاصة تشغيلية واحدة للأداة والتدقيق.
   * @returns الحالة والعقد والإقرارات والمعلَّقات
   */
  describe(): HaltDescription {
    const reading = this.read();
    const pending = this.pendingConfirmations();
    const description: HaltDescription = {
      state: reading.state,
      epoch: reading.epoch,
      reason: reading.reason,
      at: reading.at,
      nodes: this.nodes(),
      confirmed: this.confirmations(reading.epoch).map((record) => record.nodeId),
      pending,
      fullyConfirmed: pending.every((node) => !node.alive),
    };
    if (reading.problem !== undefined) description.problem = reading.problem;
    return description;
  }

  /**
   * يُصدر توجيهاً موقَّعاً بعهدٍ يزيد واحداً، ويُلحقه في التاريخ ثم ينشره ذرياً.
   * @param state - الحالة المطلوبة
   * @param reason - سببها
   * @returns التوجيه
   */
  #issue(state: HaltState, reason: string): HaltDirective {
    const signer = this.#assertSigner();
    const body = this.#directiveBody(state, reason, signer);
    // `WL-663` (‏`LIVE-71`): الحجزُ قبلَ التوقيع — عهدٌ لا يُوقَّعُ قبلَ أن يُحجَز.
    this.#reserve(body.epoch);
    return this.#publish({
      ...body,
      hash: hashHaltBody(body),
      signature: signer.sign(body),
    });
  }

  /**
   * يحجزُ العهد: يرفعُ ملفَّه والحدَّ الخارجيّ. لا تراجعَ عنه — انقطاعٌ بعدَه يحرقُ العهد.
   * @param epoch - العهدُ المحجوز
   */
  #reserve(epoch: number): void {
    this.#writeEpoch(epoch);
  }

  /**
   * يبني جسمَ التوجيهِ: العهدُ والسلسلةُ والمنشأ.
   * @param state - الحالة المطلوبة
   * @param reason - سببها
   * @param signer - صاحبُ التوقيع (لمعرّفِه وإصدارِ مفتاحِه)
   * @returns الجسم
   */
  #directiveBody(state: HaltState, reason: string, signer: HaltVerifier): HaltDirectiveBody {
    const previous = this.#lastHistoryHash();
    const epoch = Math.max(this.#readEpoch(), this.history().length) + 1;
    return {
      version: 1,
      epoch,
      state,
      reason,
      at: new Date().toISOString(),
      kingId: signer.id,
      keyVersion: haltKeyVersion(signer),
      previousDirectiveHash: previous ?? GENESIS_DIRECTIVE_HASH,
    };
  }

  /**
   * ينشرُ توجيهاً موقَّعاً بترتيبٍ مغلقٍ: العهدُ ثم التاريخُ ثم التوجيه.
   * @param directive - التوجيهُ الموقَّع
   * @returns هو نفسُه
   */
  #publish(directive: HaltDirective): HaltDirective {
    const line = JSON.stringify(directive) + '\n';
    // `WL-663` (‏`LIVE-71`): CAS قبلَ الإلحاق — الحجزُ ما زالَ لهذا التوجيهِ (‏ملفُّ العهدِ عينُ
    // عهدِه) ورأسُ التاريخِ ما زالَ سابقَه. وإلّا فقد سبقَ إصدارٌ آخر: يُرفَضُ هذا بالاسمِ، ولا
    // يُلحَقُ توجيهٌ ثانٍ على أمرٍ واحد. (‏العهدُ رُفِعَ عندَ الحجزِ قبلَ التوقيع، لا هنا.)
    const stored = this.#readEpochFile();
    const head = this.#lastHistoryHash() ?? GENESIS_DIRECTIVE_HASH;
    if (stored !== directive.epoch || head !== directive.previousDirectiveHash) {
      throw new HaltError('HALT_ISSUE_CONTENDED', {
        epoch: directive.epoch,
        detail:
          stored !== directive.epoch
            ? `الحجزُ ${stored ?? 'غائب'} لا ${directive.epoch}`
            : 'رأسُ التاريخِ تحرّك',
      });
    }
    // الترتيب مقصود: العهد رُفِعَ أولاً (‏الحجز)، ثم يُلحق التاريخ، ثم يُنشر التوجيه.
    // فالانقطاع في أي موضع يترك حالةً **أشدّ إغلاقاً** لا أوسع: عهدٌ مرفوع
    // بلا توجيه ⇒ `STALE_HALT_DIRECTIVE` ⇒ موقوف. ولو نُشر التوجيه أولاً
    // لأمكن أن يُقرأ استئنافٌ لم يُثبَّت عهده بعد.
    this.#appendLine(this.historyFile, line);
    this.#writeAtomic(this.file, line);
    return directive;
  }

  /**
   * يرفعُ خطأً إن كان الحاملُ لا يوقّعُ بغيرِ تزامنٍ — أي ليس موقّعَ توكن.
   * @returns الموقّعُ غيرُ المتزامن
   */
  #assertAsyncSigner(): HaltAsyncSigner {
    const candidate = this.king as Partial<HaltAsyncSigner>;
    if (typeof candidate.signAsync !== 'function') {
      throw new HaltError('HALT_SIGNER_REQUIRED', { detail: this.king.id });
    }
    return this.king as HaltAsyncSigner;
  }

  /**
   * يرفع خطأً إن كان الحامل متحقّقاً بلا قدرة توقيع — وهو حال العقدة.
   * @returns الموقّع
   */
  #assertSigner(): HaltSigner {
    const candidate = this.king as Partial<HaltSigner>;
    if (typeof candidate.sign !== 'function') {
      throw new HaltError('HALT_SIGNER_REQUIRED', { detail: this.king.id });
    }
    return this.king as HaltSigner;
  }

  /**
   * يبني قراءةً مغلقة: كل عطب يعني «موقوف» لا «يعمل».
   * @param problem - العطب
   * @param epoch - العهد المعلوم عند العطب
   * @param detail - تفصيل برمجي
   * @returns القراءة المغلقة
   */
  #closed(problem: HaltProblem, epoch: number, detail?: string): HaltReading {
    const reading: HaltReading = {
      state: 'halted',
      epoch,
      reason: `فشل مغلق: ${problem}`,
      at: null,
      directive: null,
      problem,
    };
    if (detail !== undefined) reading.detail = detail;
    return reading;
  }

  /**
   * يضيّق كائناً مقروءاً إلى توجيه، أو يرفضه.
   * @param parsed - الكائن المقروء
   * @returns التوجيه أو `null`
   */
  #asDirective(parsed: unknown): HaltDirective | null {
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Partial<HaltDirective>;
    if (candidate.version !== 1) return null;
    if (typeof candidate.epoch !== 'number' || !Number.isInteger(candidate.epoch)) return null;
    if (candidate.state !== 'halted' && candidate.state !== 'running') return null;
    if (typeof candidate.reason !== 'string') return null;
    if (typeof candidate.at !== 'string') return null;
    if (typeof candidate.kingId !== 'string') return null;
    if (typeof candidate.keyVersion !== 'number') return null;
    if (typeof candidate.previousDirectiveHash !== 'string') return null;
    if (typeof candidate.hash !== 'string') return null;
    if (typeof candidate.signature !== 'string') return null;
    return {
      version: 1,
      epoch: candidate.epoch,
      state: candidate.state,
      reason: candidate.reason,
      at: candidate.at,
      kingId: candidate.kingId,
      keyVersion: candidate.keyVersion,
      previousDirectiveHash: candidate.previousDirectiveHash,
      hash: candidate.hash,
      signature: candidate.signature,
    };
  }

  /**
   * تجزئة آخر توجيه في التاريخ، أو `null` إن لم يصدر توجيه بعد.
   * @returns التجزئة أو `null`
   */
  #lastHistoryHash(): string | null {
    const directives = this.history();
    const last = directives[directives.length - 1];
    return last === undefined ? null : last.hash;
  }

  /**
   * أعلى عهد بُلغ. ملفٌ تالف يُقرأ صفراً؟ لا: يُقرأ **أعلى ما في التاريخ**، فلا
   * يصير محوُ العدّاد طريقاً إلى قبول توجيه قديم.
   * @returns رقم العهد
   */
  #readEpoch(): number {
    // الحدُّ الخارجيُّ يُقرأُ أوّلاً: حتّى لو مُحيَت الثلاثيةُ جميعاً يبقى من يقولُ
    // «بُلِغَ عهدٌ» فتُقرأُ الحالةُ `halted` لا `running` (‏`UF-03`).
    let stored = this.#epochFloor === null ? 0 : this.#epochFloor.read();
    if (existsSync(this.epochFile)) {
      const raw = Number.parseInt(readFileSync(this.epochFile, 'utf8').trim(), 10);
      // `Math.max` لا إسنادٌ: عدّادٌ مُحيَ ثم أُعيدَ كتابتُه بقيمةٍ أدنى لا يُخفِّضُ
      // الحدَّ الخارجيَّ، وإلا صار الحدُّ زينةً لا قيداً.
      if (Number.isInteger(raw) && raw > 0) stored = Math.max(stored, raw);
    }
    const directives = this.history();
    const last = directives[directives.length - 1];
    const fromHistory = last === undefined ? 0 : last.epoch;
    return Math.max(stored, fromHistory);
  }

  /**
   * ملفُّ العهدِ وحدَه (‏بلا الحدِّ الخارجيِّ ولا التاريخ) — لفحصِ الاتّساقِ في `read()`.
   * @returns العهدُ المخزَّن، أو `null` إن غابَ أو تلف
   */
  #readEpochFile(): number | null {
    let text: string;
    try {
      text = readFileSync(this.epochFile, 'utf8');
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error;
      return null;
    }
    const raw = Number.parseInt(text.trim(), 10);
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }

  /**
   * يرفع عدّاد العهد ذرياً.
   * @param epoch - العهد المبلوغ
   */
  #writeEpoch(epoch: number): void {
    this.#writeAtomic(this.epochFile, String(epoch) + '\n');
    // الرفعُ في الموضعينِ معاً: من محا الداخلَ لم يمحُ الخارج.
    this.#epochFloor?.raise(epoch);
  }

  /**
   * مسار إقرار عقدة في عهد.
   * @param nodeId - معرّف العقدة
   * @param epoch - العهد
   * @returns المسار
   */
  #ackPath(nodeId: string, epoch: number): string {
    return join(this.acksDir, `${this.#key(nodeId)}-${epoch}.json`);
  }

  /**
   * مفتاح ملفٍ من معرّف: تجزئته لا نصّه، لأن المعرّف قد يحمل محارف مسارات.
   * @param value - المعرّف
   * @returns المفتاح
   */
  #key(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 32);
  }

  /**
   * يرفض معرّف عقدة فارغاً — عقدةٌ بلا اسم تصير «كل العقد» فيسقط التحقق.
   * @param nodeId - المعرّف
   * @returns المعرّف بعد تشذيبه
   */
  #assertNodeId(nodeId: string): string {
    if (typeof nodeId !== 'string' || nodeId.trim().length === 0) {
      throw new HaltError('INVALID_HALT_NODE');
    }
    return nodeId.trim();
  }

  /**
   * يقرأ كائن JSON من ملف، أو `null` إن غاب أو تلف.
   * @param path - المسار
   * @returns الكائن أو `null`
   */
  #readJson<T>(path: string): T | null {
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  /**
   * يكتب ملفاً ذرياً: مؤقت ثم `rename`. فلا يرى قارئٌ ملفاً نصفه مكتوب — وهو
   * لازمٌ هنا بالذات لأن القارئ يقرأ في كل فعل، والفشل المغلق يعني أن ملفاً
   * نصفه مكتوب كان سيوقف الدولة ظلماً.
   * @param path - المسار
   * @param text - المحتوى
   */
  #writeAtomic(path: string, text: string): void {
    beforeDurableWrite(path, 'replace');
    const temporary = `${path}.writing-${process.pid}-${randomUUID()}`;
    const fd = openSync(temporary, 'wx');
    try {
      this.#writeAll(fd, text);
      if (this.#fsync) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    this.#fsyncDir(dirname(path));
  }

  /**
   * يُلحق سطراً مُزامَناً في ملف.
   * @param path - المسار
   * @param text - السطر بنهايته
   */
  #appendLine(path: string, text: string): void {
    beforeDurableWrite(path, 'append');
    const fd = openSync(path, 'a');
    try {
      this.#writeAll(fd, text);
      if (this.#fsync) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * يكتب النص كاملاً ولا يقبل كتابة جزئية صامتة.
   * @param fd - مِقبض الملف
   * @param text - النص
   */
  #writeAll(fd: number, text: string): void {
    const buffer = Buffer.from(text, 'utf8');
    let written = 0;
    while (written < buffer.length) written += writeSync(fd, buffer, written);
  }

  /**
   * يُزامن مجلداً كي يصمد اسمُ الملف نفسه لانقطاع الطاقة، لا محتواه وحده.
   * **يفشل مغلقاً (`LIVE-66`)**: كان الالتفافُ بـ`catch {}` («بعضُ الأنظمةِ لا
   * تُزامِنُ مجلداً») يبتلعُ `EIO`/`ENOSPC`/`EROFS` فيُعَدُّ تبديلُ مفتاحِ الإيقافِ
   * (‏`#writeAtomic`) مكتوباً واسمُه غيرُ مضمونِ الدوام — والمسارُ هنا دستوريٌّ: زرُّ
   * الإيقافِ والسيادة. الآن يُستعمَلُ المصدرُ الواحدُ `fsyncDirectoryOrFail`
   * (‏`commit-barrier.mjs`، `LIVE-65`) الذي يرفعُ كلَّ خطأِ فتحٍ أو مزامنةٍ أو إغلاق،
   * فلا يُعَدُّ الإيقافُ ولا الاستئنافُ دائماً قبلَ تحقُّقِ المتانةِ، وترتيبُ الكتابةِ
   * (‏مؤقتٌ ثمَّ `fsync` ثمَّ `rename` ثمَّ مزامنةُ المجلد) بلا تغيير.
   * @param path - مسار المجلد
   */
  #fsyncDir(path: string): void {
    if (!this.#fsync) return;
    fsyncDirectoryOrFail(path);
  }

  /**
   * يقول إن كانت العملية حيّة. الإشارة صفر تفحص الوجود ولا تُرسل شيئاً.
   * @param pid - رقم العملية
   * @returns حياتها
   */
  #pidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as { code?: string }).code === 'EPERM';
    }
  }
}
