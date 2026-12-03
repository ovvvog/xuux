// src/authn/factor-secrets-credential-dir.mjs
//
// `LIVE-80` (‏`WL-673`، الخيارُ B في `docs/decisions/WL-670-live-80-factor-secrets.md`): مزوِّدُ أسرارِ
// العاملِ الثاني من **دليلِ اعتمادٍ** (‏systemd `LoadCredential=`/`LoadCredentialEncrypted=` ⇒
// `$CREDENTIALS_DIRECTORY`، أو tmpfs يكتبُه المُنسِّق). يحقّقُ عقدَ `FactorSecretsLike` في
// `src/authn/king-auth.mjs` (‏`read(name) → string`) ويُقرأُ **عندَ كلِّ مصادقة** فالتدويرُ استبدالُ ملفٍّ
// بلا إعادةِ تشغيل.
//
// **ليس موصولاً بنقطةِ الدخولِ الإنتاجيّة** — الوصلُ فرقٌ محميٌّ بإذنِ المالكِ بعدَ قرارِ المصدر.
// ولا يُنشئُ سرّاً ولا يكتبُ ملفّاً: القراءةُ وحدَها.
//
// الفشلُ رفعٌ برمزٍ مسمّى ورسالةٍ **لا تحملُ المادّةَ أبداً** (‏`KingAuthenticator` يضعُ نصَّ الخطأِ في
// `AUTHN_SECRET_MISSING`، وذاك يُسجَّل). كلُّ رفعٍ هنا يصيرُ هناك رفضَ مصادقةٍ مغلقاً.

import fs from 'node:fs';
import path from 'node:path';

/** رموزُ الرفضِ المسمّاة. */
export const CREDENTIAL_DIR_ERRORS = Object.freeze({
  DIR_MISSING: 'FACTOR_CREDENTIALS_DIR_MISSING',
  DIR_UNSAFE: 'FACTOR_CREDENTIALS_DIR_UNSAFE',
  NAME_REFUSED: 'FACTOR_SECRET_NAME_REFUSED',
  ABSENT: 'FACTOR_SECRET_ABSENT',
  NOT_REGULAR: 'FACTOR_SECRET_NOT_REGULAR_FILE',
  MODE: 'FACTOR_SECRET_MODE_TOO_WIDE',
  OWNER: 'FACTOR_SECRET_OWNER_MISMATCH',
  SIZE: 'FACTOR_SECRET_SIZE',
  ENCODING: 'FACTOR_SECRET_ENCODING',
});

/** اسمُ المرجعِ كما في `config/king-authentication.yaml` (`factorRef`) — لا مسارَ ولا نقطة. */
const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
/** أقصى حجمٍ يُقرأ — سرُّ HMAC لا يحتاجُ أكثر، وملفٌّ أكبرُ علامةُ خطأٍ في التركيب. */
const MAX_BYTES = 4096;

export class CredentialDirError extends Error {
  /**
   * @param {string} code
   * @param {string} message - **بلا مادّة**
   */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'CredentialDirError';
    this.code = code;
  }
}

/**
 * @param {object} options
 * @param {string | undefined} options.dir - الدليلُ المطلق (‏عادةً `process.env.CREDENTIALS_DIRECTORY`)
 * @param {Iterable<string>} options.allowedNames - أسماءُ `factorRef` المعلنةُ في السياسة؛ غيرُها يُرفَضُ قبلَ لمسِ القرص
 * @param {number} [options.minBytes] - أدنى طولٍ للمادّة بالبايت (‏افتراضاً 32 — مفتاحُ HMAC-SHA256 كامل)
 * @param {number | null} [options.expectedUid] - مالكُ الملفِّ المطلوب (‏افتراضاً مستخدمُ العمليّة)
 * @returns {{ read(name: string): string }}
 */
export function createCredentialDirFactorSecrets(options) {
  const dir = options?.dir;
  if (typeof dir !== 'string' || dir === '') {
    throw new CredentialDirError(
      CREDENTIAL_DIR_ERRORS.DIR_MISSING,
      'دليلُ الاعتمادِ غيرُ معلَن (‏CREDENTIALS_DIRECTORY) — لا مصدرَ للأسرار، والغيابُ رفض.',
    );
  }
  if (!path.isAbsolute(dir)) {
    throw new CredentialDirError(
      CREDENTIAL_DIR_ERRORS.DIR_UNSAFE,
      'دليلُ الاعتمادِ ليس مساراً مطلقاً.',
    );
  }
  const allowed = new Set(options.allowedNames ?? []);
  for (const name of allowed) {
    if (!NAME_PATTERN.test(name)) {
      throw new CredentialDirError(
        CREDENTIAL_DIR_ERRORS.NAME_REFUSED,
        `اسمٌ معلَنٌ غيرُ صالح: ${name}`,
      );
    }
  }
  const minBytes = options.minBytes ?? 32;
  const expectedUid =
    options.expectedUid === undefined
      ? typeof process.getuid === 'function'
        ? process.getuid()
        : null
      : options.expectedUid;

  return {
    /**
     * @param {string} name
     * @returns {string}
     */
    read(name) {
      if (typeof name !== 'string' || !NAME_PATTERN.test(name) || !allowed.has(name)) {
        throw new CredentialDirError(
          CREDENTIAL_DIR_ERRORS.NAME_REFUSED,
          `مرجعٌ غيرُ معلَنٍ في السياسة: ${JSON.stringify(String(name)).slice(0, 80)}`,
        );
      }
      // الدليلُ يُفحَصُ عندَ كلِّ قراءة: استبدالُه بدليلٍ يكتبُه غيرُ المالكِ يُكتشَفُ ولو بعدَ الإقلاع.
      let dirStat;
      try {
        dirStat = fs.lstatSync(dir);
      } catch {
        throw new CredentialDirError(
          CREDENTIAL_DIR_ERRORS.DIR_MISSING,
          'دليلُ الاعتمادِ غيرُ موجود.',
        );
      }
      if (!dirStat.isDirectory() || (dirStat.mode & 0o022) !== 0) {
        throw new CredentialDirError(
          CREDENTIAL_DIR_ERRORS.DIR_UNSAFE,
          'دليلُ الاعتمادِ ليس دليلاً، أو يكتبُ فيه غيرُ مالكِه (‏مجموعةٌ أو غيرُهم).',
        );
      }
      const file = path.join(dir, name);
      let fd;
      try {
        // ‏O_NOFOLLOW: رابطٌ رمزيٌّ في موضعِ السرِّ يُرفَضُ لا يُتبَع.
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      } catch (error) {
        const code = /** @type {NodeJS.ErrnoException} */ (error).code;
        if (code === 'ELOOP') {
          throw new CredentialDirError(CREDENTIAL_DIR_ERRORS.NOT_REGULAR, `${name} رابطٌ رمزيّ.`);
        }
        throw new CredentialDirError(
          CREDENTIAL_DIR_ERRORS.ABSENT,
          `${name} غائبٌ أو لا يُقرأ (${code}).`,
        );
      }
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) {
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.NOT_REGULAR,
            `${name} ليس ملفّاً عاديّاً.`,
          );
        }
        // ‏0400 وحدَها: لا كتابةَ ولا تنفيذَ للمالك، ولا شيءَ لغيرِه.
        if ((st.mode & 0o777) !== 0o400) {
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.MODE,
            `${name} بصلاحيّاتٍ ${(st.mode & 0o777).toString(8)} والمطلوبُ 400.`,
          );
        }
        if (expectedUid !== null && st.uid !== expectedUid) {
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.OWNER,
            `${name} مملوكٌ لـ${st.uid} لا لمستخدمِ الخدمة.`,
          );
        }
        if (st.size < minBytes || st.size > MAX_BYTES + 1) {
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.SIZE,
            `${name} بحجمٍ خارجَ [${minBytes}, ${MAX_BYTES}] بايتاً.`,
          );
        }
        const buf = Buffer.alloc(MAX_BYTES + 2);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        let bytes = buf.subarray(0, n);
        // سطرٌ جديدٌ واحدٌ في الآخرِ من `echo` يُقطَع؛ وغيرُه جزءٌ من المادّةِ أو خطأ.
        if (bytes.length > 0 && bytes[bytes.length - 1] === 0x0a) bytes = bytes.subarray(0, -1);
        if (bytes.length < minBytes || bytes.length > MAX_BYTES) {
          buf.fill(0);
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.SIZE,
            `${name} بحجمٍ خارجَ [${minBytes}, ${MAX_BYTES}] بايتاً.`,
          );
        }
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        // الفحصُ برموزِ المحارفِ لا بنمطٍ خامٍ (‏قاعدةُ `no-control-regex`، كما في `email.mjs`).
        const hasControl = [...text].some((ch) => {
          const code = /** @type {number} */ (ch.codePointAt(0));
          return code <= 0x1f || code === 0x7f;
        });
        const valid = !text.includes('\uFFFD') && !hasControl && text.trim() === text;
        buf.fill(0);
        if (!valid) {
          throw new CredentialDirError(
            CREDENTIAL_DIR_ERRORS.ENCODING,
            `${name} ليس نصّاً UTF-8 بلا محارفِ تحكّمٍ ولا فراغٍ في طرفيه.`,
          );
        }
        return text;
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}
