// ‏`WL-636` (‏SUP-06): العاملُ «العنيدُ» في الحزامِ يبقى حيّاً إن أرسلَ إلى مُشرِفٍ ماتَ قبلَ أن تُعالَجَ `disconnect`.
//
// رسوبُ SUP-06 في خطّافِ `WL-628` (‏«العنيدُ حيٌّ بلا مُشرِف»، العاملُ ماتَ بعدَ قتلِ المُشرِف) سببُه المرجَّحُ (‏السجلُّ لم يُفحَص) أنّ `process.send`
// بلا نداءٍ راجعٍ يُسلِّمُ `EPIPE` (‏الكتابةُ متزامنة، والتسليمُ في `nextTick`) حدثَ `error` على `process` — لا يمسكُه try/catch ولا يمنعُه `process.connected`
// (‏ما زالَ صادقاً حتى تُعالَجَ نهايةُ القناة). هنا يُصنَعُ هذا الترتيبُ بلا افتراضِ توقيت: العاملُ يحجبُ حلقةَ أحداثِه حتى
// يموتَ أبوه (‏`SIGKILL`) ويُتبنّى، ثمّ يُرسِلُ قبلَ أن يرى `disconnect`. لا قاعدةَ بيانات.
//
// التشغيل: node --test tests/fence/l75-worker-send.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { L75_SEND_SRC } from '../helpers/fence-harness.mjs';

/** الإرسالُ كما كانَ قبلَ `WL-636` حرفيّاً (‏الضابطُ السلبيّ: يجبُ أن يموت، وإلّا فالاختبارُ لا يصنعُ النافذة). */
const OLD_SEND_SRC = `const send = (m) => { if (process.connected) { try { process.send(m); } catch {} } };`;

/**
 * عاملٌ: يُبلِغُ أباه `ready` ثمّ يحجبُ حلقةَ أحداثِه حتى يتبنّاه غيرُه (‏`process.ppid` يتغيّر) — النواةُ تُغلِقُ ملفّاتِ
 * الأبِ الميّتِ قبلَ التبنّي، فالقناةُ مكسورةٌ حتماً ولم تُعالَجْ `disconnect` بعد — ثمّ يُرسِل، ويكتبُ `survived` بعدَ
 * 400 ms إن بقيَ حيّاً. لا افتراضَ توقيتٍ للإقلاع (‏المراجعةُ A، F1: نسخةُ الـ200 ms كانت ترسبُ تحتَ الحمل).
 * @param {string} sendSrc
 */
const workerSrc = (sendSrc) => `
${sendSrc}
process.on('disconnect', () => {});
const orig = process.ppid;
process.send({ type: 'ready' });
const until = Date.now() + 20000;
while (process.ppid === orig && Date.now() < until) { /* حلقةُ الأحداثِ محجوبة: نهايةُ القناةِ لم تُعالَج */ }
process.stderr.write('reparented=' + (process.ppid !== orig) + ' connected=' + process.connected + '\\n');
send({ type: 'l75/wrote', n: 1 });
setTimeout(() => {
  process.stderr.write('survived\\n');
  process.exit(0);
}, 400);
`;

/**
 * أبٌ وسيطٌ يُطلِقُ العاملَ بقناةِ IPC ويقتلُ نفسَه بـSIGKILL حينَ يصلُه `ready`. ‏stderr العاملِ موروثٌ (‏كما في
 * `fence-lab.mjs supervise`: `['ignore', 'ignore', 'inherit', 'ipc']`) فيبقى مفتوحاً إلى هذه العمليّةِ بعدَ موتِ الأب.
 */
const PARENT_SRC = `
import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', process.env.L75_SEND_WORKER], {
  stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
});
child.once('message', () => process.kill(process.pid, 'SIGKILL'));
`;

/**
 * يكتملُ حينَ يُغلَقُ أنبوبُ stderr (‏كلُّ حامليه — الأبُ والعاملُ — خرجوا)؛ لا مراقبةَ بالرقمِ ولا مهلةَ تخمين.
 * @param {string} sendSrc
 * @returns {Promise<string>} stderr
 */
function orphanedWorkerOutcome(sendSrc) {
  return new Promise((resolve, reject) => {
    const parent = spawn(process.execPath, ['--input-type=module', '-e', PARENT_SRC], {
      env: { ...process.env, L75_SEND_WORKER: workerSrc(sendSrc) },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    parent.stderr.setEncoding('utf8');
    parent.stderr.on('data', (d) => (stderr += d));
    parent.on('error', reject);
    parent.stderr.on('close', () => resolve(stderr));
  });
}

test('WL-636 SUP-06: الإرسالُ القديمُ إلى مُشرِفٍ ميّتٍ قبلَ disconnect ⇒ EPIPE غيرُ متزامنٍ يقتلُ العاملَ (الضابطُ: النافذةُ مصنوعة)', async () => {
  const stderr = await orphanedWorkerOutcome(OLD_SEND_SRC);
  assert.match(stderr, /reparented=true connected=true/u, `النافذةُ لم تُصنَع:\n${stderr}`);
  assert.match(stderr, /Unhandled 'error' event[\s\S]*EPIPE/u, stderr);
  assert.doesNotMatch(stderr, /survived/u, stderr);
});

test('WL-636 SUP-06: L75_SEND_SRC في النافذةِ نفسِها ⇒ لا EPIPE غيرُ معالَج، والعاملُ يبقى حتى يخرجَ بنفسِه', async () => {
  const stderr = await orphanedWorkerOutcome(L75_SEND_SRC);
  assert.match(stderr, /reparented=true connected=true/u, `النافذةُ لم تُصنَع:\n${stderr}`);
  assert.doesNotMatch(stderr, /EPIPE|Unhandled/u, stderr);
  assert.match(stderr, /survived/u, stderr);
});
