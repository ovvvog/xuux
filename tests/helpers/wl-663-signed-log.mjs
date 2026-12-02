// @ts-nocheck
// `WL-663`: يلفُّ موقّعَ مفتاحِ الإيقافِ في جذرٍ مُقلَعٍ فيسجّلُ كلَّ عهدٍ يُوقَّعُ في ملفٍّ خارجَ
// الجذر (‏سطرٌ لكلِّ توقيع: `{ epoch, hash }`) قبلَ أن يُرجَعَ التوقيع. للقياسِ وحدَه.

import { appendFileSync } from 'node:fs';
import { hashHaltBody } from '../../src/root-of-trust/index.mjs';

/**
 * @param {object} runtime - الجذرُ المُقلَع
 * @param {string} file - ملفُّ السجلّ
 * @param {{ before?: () => void, after?: () => void }} [hooks] - خطّافا ما قبلَ التوقيعِ وما بعدَه
 */
export function recordSignedEpochs(runtime, file, hooks = {}) {
  const signer = runtime.haltSwitch.king;
  const original = signer.signAsync.bind(signer);
  signer.signAsync = async (body) => {
    // الموقّعُ نفسُه يوقّعُ المراسيَ أيضاً؛ توجيهُ الإيقافِ وحدَه يحملُ `previousDirectiveHash`.
    const halt = typeof body?.epoch === 'number' && 'previousDirectiveHash' in body;
    if (halt) hooks.before?.();
    const signature = await original(body);
    if (halt) {
      appendFileSync(file, JSON.stringify({ epoch: body.epoch, hash: hashHaltBody(body) }) + '\n');
      hooks.after?.();
    }
    return signature;
  };
}
