/**
 * ناقلُ `https` لبوابةِ الخروج — `WL-686` (‏`WL-673/T1`، الفجوة ف4، `M6.05`/G6).
 *
 * **العيبُ الذي يُغلقه هذا الملفّ:** مُوائمُ الاستدلالِ `src/inference/adapters/https.mjs`
 * كان يستوردُ `node:https` ويفتحُ المِقبسَ بنفسِه، فكان أوّلُ خروجٍ إنتاجيٍّ مُحتمَلٍ
 * للدولةِ **لا يمرُّ ببوابةِ الخروجِ** التي يشترطُها G6 («كلُّ خروجٍ خارجيٍّ مُصرَّحٌ
 * ومسجَّل»). فصارَ النقلُ هنا: **ناقلٌ تُبنى به بوابةُ الخروجِ** (‏`transport` في
 * `EgressGate`)، ولا يُنادى إلا من داخلِ `EgressGate.send` بعدَ مطابقةِ الجهةِ وقياسِ
 * الحجمِ وحدِّ المعدَّلِ والتفويضِ واستهلاكِ التذكرة.
 *
 * **أربعةُ حدودٍ لا تُخفَّف:**
 *   1. **العنوانُ من سجلِّ الجهاتِ لا من المُنادي.** الهدفُ هو `destination.uri` المسجَّلُ
 *      في البوابة؛ وإن أعلنَ المُنادي عنواناً متوقَّعاً (‏`envelope.expectedUri`) فخالفَه
 *      رُفِضَ النقلُ قبلَ فتحِ مِقبس (‏`EGRESS_HTTPS_DESTINATION_MISMATCH`) — فلا يُفوَّضُ
 *      الخروجُ إلى جهةٍ ثمّ يُنقَلُ إلى غيرِها.
 *   2. **لا نقلَ بلا تعميةٍ مُتحقَّقٍ منها.** عنوانٌ غيرُ `https:` يُرفَض
 *      (‏`EGRESS_HTTPS_INSECURE`)، وخياراتُ العميلِ من `secureClientOptions` وحدَها — ولا
 *      تُقبَلُ خياراتُ تعميةٍ من المُنادي إلا **مسارَ** شهادةِ جهةِ إصدار.
 *   3. **لا جسمَ بلا سقف.** يُقطَعُ الردُّ عندَ السقفِ ويُعادُ `overflow: true` (‏الطلبُ
 *      خرجَ فعلاً، فيُسجَّلُ خروجُه، والمُنادي يرفضُ الردّ).
 *   4. **لا سلطةَ في الناقل.** لا تفويضَ ولا سجلَّ ولا تصنيف: ذاك للبوابة. والناقلُ لا
 *      يقرأُ مفتاحاً؛ الترويساتُ تأتيه في الظرفِ (‏`envelope.headers`)، وتقيسُها البوابةُ
 *      مع الحمولةِ لأنّها تخرجُ معها.
 *
 * **حدٌّ مُعلَن:** هذا الناقلُ لا يُركَّبُ في مسارٍ يُشغَّلُ في هذه الدفعة، ولا جهةَ مسجَّلةً
 * له في الإعداد: الجهاتُ المأذونةُ وقرارُ المزوِّدِ ومفتاحُه مدخلاتُ المالكِ (‏م1/م2/م7
 * في `docs/decisions/WL-673-live-81-vision-and-inputs.md`).
 */

import { request as httpsRequest } from 'node:https';
import process from 'node:process';

import { secureClientOptions } from '../transport/tls.mjs';

import { EgressError } from './egress-gate.mjs';

/** سقفُ الردِّ الصلبُ للناقل؛ والمُنادي يُخفِّضُه ولا يرفعُه. */
export const EGRESS_HTTPS_MAX_RESPONSE_BYTES = 1_048_576;

export const EGRESS_HTTPS_ERRORS = Object.freeze({
  INSECURE: 'EGRESS_HTTPS_INSECURE',
  DESTINATION_MISMATCH: 'EGRESS_HTTPS_DESTINATION_MISMATCH',
  ENVELOPE_INVALID: 'EGRESS_HTTPS_ENVELOPE_INVALID',
});

/**
 * ظرفُ النقلِ: ما يلزمُ الناقلَ وليس بياناتٍ للدولة. يُمرَّرُ عبرَ `EgressRequest.envelope`.
 * @typedef {object} HttpsEgressEnvelope
 * @property {Record<string, string>} [headers] ترويساتٌ تخرجُ مع الحمولة (‏تقيسُها البوابة)
 * @property {string} [expectedUri] العنوانُ الذي يتوقّعُه المُنادي؛ يُطابَقُ بالمسجَّل
 * @property {string} [caFile] **مسارُ** شهادةِ جهةِ إصدارٍ موثوقة
 * @property {AbortSignal} [signal] إشارةُ الإجهاض (‏المُهلة)
 * @property {number} [maxResponseBytes] سقفٌ أدنى من سقفِ الناقلِ إن أُريد
 */

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [detail]
 * @returns {never}
 */
function refuse(code, message, detail = {}) {
  // الرمزُ في صدرِ الرسالةِ أيضاً: البوابةُ تلفُّ خطأَ الناقلِ في `EGRESS_TRANSPORT_FAILED`
  // برسالتِه، فيبقى السببُ المُسمّى مقروءاً في سجلِّ الرفضِ وعندَ المُنادي.
  throw new EgressError(code, `${code}: ${message}`, detail);
}

/**
 * يُنشئُ ناقلَ `https` لبوابةِ الخروج. **يُمرَّرُ إلى `createEgressGate({ transport })` ولا
 * يُنادى مباشرةً**: الحاجزُ `scripts/guard-inference.mjs` (‏`I13`) يحرسُ ألّا يستوردَه أحدٌ في
 * `src/inference`.
 *
 * @param {{ requestFn?: typeof httpsRequest, env?: NodeJS.ProcessEnv, maxResponseBytes?: number }} [options]
 * @returns {(record: { destination: import('./egress-gate.mjs').EgressDestination, bytes: number, payload: string | Uint8Array, envelope?: HttpsEgressEnvelope }) => Promise<{ status: number, text: string, overflow: boolean }>}
 */
export function createHttpsEgressTransport(options = {}) {
  const requestFn = options.requestFn ?? httpsRequest;
  const env = options.env ?? process.env;
  const hardCap = Math.min(
    options.maxResponseBytes ?? EGRESS_HTTPS_MAX_RESPONSE_BYTES,
    EGRESS_HTTPS_MAX_RESPONSE_BYTES,
  );

  return async function httpsEgressTransport({ destination, payload, envelope = {} }) {
    /** @type {URL} */
    let target;
    try {
      target = new URL(destination.uri);
    } catch {
      refuse(
        EGRESS_HTTPS_ERRORS.INSECURE,
        `عنوانُ الجهةِ المسجَّلةِ «${destination.id}» لا يُحلَّل؛ ولا يُنقَلُ إلى نصٍّ لا يُعرَفُ مضيفُه.`,
        { destination: destination.id },
      );
    }
    if (target.protocol !== 'https:') {
      refuse(
        EGRESS_HTTPS_ERRORS.INSECURE,
        `الجهةُ «${destination.id}» مسجَّلةٌ بـ«${target.protocol}» لا «https:»؛ وخروجٌ بلا تعميةٍ خروجٌ مقروءٌ على الطريق.`,
        { destination: destination.id, protocol: target.protocol },
      );
    }
    if (target.username !== '' || target.password !== '') {
      refuse(
        EGRESS_HTTPS_ERRORS.INSECURE,
        `عنوانُ الجهةِ «${destination.id}» يحمِلُ اسماً أو كلمةَ مرورٍ في نفسِه؛ والعنوانُ يُكتَبُ في سجلِّ الخروج.`,
        { destination: destination.id },
      );
    }
    if (envelope.expectedUri !== undefined) {
      /** @type {string} */
      let expected;
      try {
        expected = new URL(envelope.expectedUri).href;
      } catch {
        expected = String(envelope.expectedUri);
      }
      if (expected !== target.href) {
        refuse(
          EGRESS_HTTPS_ERRORS.DESTINATION_MISMATCH,
          `المُنادي يتوقّعُ عنواناً غيرَ المسجَّلِ للجهةِ «${destination.id}»؛ ولا يُفوَّضُ خروجٌ إلى جهةٍ ثمّ يُنقَلُ إلى غيرِها.`,
          { destination: destination.id },
        );
      }
    }
    const headers = envelope.headers ?? {};
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value !== 'string' || /[\r\n]/u.test(value) || /[\r\n:]/u.test(key)) {
        refuse(
          EGRESS_HTTPS_ERRORS.ENVELOPE_INVALID,
          `الترويسةُ «${key}» في ظرفِ النقلِ ليست نصّاً سليماً؛ ولا تُحقَنُ أسطرٌ في طلبٍ خارج.`,
          { destination: destination.id, header: key },
        );
      }
    }
    const cap = Math.min(envelope.maxResponseBytes ?? hardCap, hardCap);
    const body = payload instanceof Uint8Array ? payload : Buffer.from(String(payload), 'utf8');
    // التعميةُ من موضعِها الواحدِ في الدولة؛ ومن المُنادي **مسارُ** جهةِ الإصدارِ وحدَه.
    const tls = secureClientOptions({
      ...(envelope.caFile === undefined ? {} : { caFile: envelope.caFile }),
      env,
    });

    return new Promise((resolve, reject) => {
      const call = requestFn(
        {
          ...tls,
          method: 'POST',
          hostname: target.hostname,
          ...(target.port === '' ? {} : { port: Number(target.port) }),
          path: `${target.pathname}${target.search}`,
          headers: { ...headers, 'content-length': String(body.byteLength) },
          ...(envelope.signal === undefined ? {} : { signal: envelope.signal }),
        },
        (response) => {
          /** @type {Buffer[]} */
          const chunks = [];
          let size = 0;
          let overflow = false;
          response.on('data', (/** @type {Buffer} */ chunk) => {
            if (overflow) return;
            size += chunk.byteLength;
            if (size > cap) {
              overflow = true;
              response.destroy();
              call.destroy();
              resolve({ status: response.statusCode ?? 0, text: '', overflow: true });
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            if (overflow) return;
            resolve({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
              overflow: false,
            });
          });
          response.on('error', (/** @type {Error} */ error) => {
            if (!overflow) reject(error);
          });
        },
      );
      call.on('error', (/** @type {Error} */ error) => reject(error));
      call.end(body);
    });
  };
}
