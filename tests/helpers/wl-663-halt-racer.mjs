// `WL-663` (‏`LIVE-71`): متسابقٌ على مفتاحِ الإيقافِ في **عمليّةٍ مستقلّة**. يُركِّبُ `HaltSwitch`
// على الملفِّ نفسِه بمفتاحِ الملكِ نفسِه (‏مادّةٌ تُمرَّرُ من الأمّ)، ويطبعُ `ready`، ثمّ ينتظرُ
// سطرَ `go` على stdin ويُصدِرُ الانتقالَ المطلوبَ فوراً (‏`halt` أو `resume` متزامناً، أو
// `haltAsync`)، ويطبعُ النتيجةَ JSON سطراً واحداً: `{ ok, epoch }` أو `{ ok:false, code }`.
// لا ساعةَ ولا نومَ: الأمُّ تُطلِقُ المتسابقَين بسطرٍ واحدٍ لكلٍّ بعدَ جاهزيّتِهما.

import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { HaltSwitch, KingIdentity } from '../../src/root-of-trust/index.mjs';

const [file, keyFile, operation] = process.argv.slice(2);
if (!file || !keyFile || !operation) {
  process.stderr.write('WL663_RACER_ARGS_MISSING\n');
  process.exit(2);
}
const privateKey = createPrivateKey(readFileSync(keyFile, 'utf8'));
const king = new KingIdentity({ privateKey, publicKey: createPublicKey(privateKey) });
const halt = new HaltSwitch(file, king, { fsync: false, allowUnsignedTestHalt: true });

process.stdin.setEncoding('utf8');
process.stdin.once('data', async () => {
  let result;
  try {
    const directive =
      operation === 'haltAsync'
        ? await halt.haltAsync('سباق')
        : operation === 'resume'
          ? halt.resume('سباق')
          : halt.halt('سباق');
    result = { ok: true, epoch: directive.epoch };
  } catch (error) {
    result = { ok: false, code: /** @type {{ code?: string }} */ (error)?.code ?? String(error) };
  }
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exit(0);
});
process.stdout.write('ready\n');
