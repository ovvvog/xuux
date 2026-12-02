// @ts-nocheck
// `WL-663` (‏`LIVE-71`/`LIVE-73`): عمليّةٌ فرعيّةٌ تُقلِعُ الجذرَ الإنتاجيَّ الحقيقيَّ (‏بمقبسِ الاختبار)
// وتُصدِرُ أمراً ملكيّاً (‏`halt`/`resume`) ثمّ تموتُ بـSIGKILL في نقطةٍ مسمّاة:
//   kill.intent + kill.stage — مرحلةٌ من مراحلِ الحاجزِ (‏S2…S5، ACK) في معاملةٍ بقصدِها
//                              (‏`halt`/`resume` للحجز، `<op>.publish` للنشر)
//   kill.sign = 'before' | 'after' — قبلَ توقيعِ التوجيهِ داخلَ التوكن أو بعدَه
// وكلُّ عهدٍ يُوقَّعُ يُلحَقُ بملفِّ `signedLog` (‏خارجَ الجذر) **قبلَ** أن يُرجَعَ التوقيع،
// فتعدُّ الأمُّ التواقيعَ لكلِّ عهدٍ عبرَ الانهيارِ وإعادةِ الإقلاع.
// الوسيط: مسارُ ملفِّ JSON: { root, keys, socketFile, op, kill, signedLog }

import { appendFileSync, readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const kill = config.kill ?? {};
const die = () => process.kill(process.pid, 'SIGKILL');

const { FileStateBoundSocket, bootRoot, royalCommand } = await import('./wl-326-root.mjs');
const { recordSignedEpochs } = await import('./wl-663-signed-log.mjs');
const socket = new FileStateBoundSocket(config.socketFile);
const runtime = await bootRoot(config.root, config.keys, socket);
recordSignedEpochs(runtime, config.signedLog, {
  before: () => {
    if (kill.sign === 'before') die();
  },
  after: () => {
    if (kill.sign === 'after') die();
  },
});
runtime.commitBarrier.onStage = (stage, intent) => {
  if (kill.intent === intent && kill.stage === stage) die();
};
const epoch = runtime.haltSwitch.read().epoch;
const method = config.op === 'halt' ? 'haltAsync' : 'resumeAsync';
await runtime.haltSwitch[method](config.op, royalCommand(config.keys, config.op, config.op, epoch));
appendFileSync(config.signedLog, '');
process.stdout.write('DONE\n');
await runtime.close();
process.exit(0);
