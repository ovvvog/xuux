// ‏`WL-636` (‏SUP-06): العاملُ «العنيدُ» في الحزامِ يبقى حيّاً إن أرسلَ إلى مُشرِفٍ ماتَ قبلَ أن تُعالَجَ `disconnect`.
//
// رسوبُ SUP-06 في خطّافِ `WL-628` (‏«العنيدُ حيٌّ بلا مُشرِف»، العاملُ ماتَ بعدَ قتلِ المُشرِف) سببُه أنّ `process.send`
// بلا نداءٍ راجعٍ يُطلِقُ `EPIPE` حدثَ `error` على `process` غيرَ متزامن — لا يمسكُه try/catch ولا يمنعُه `process.connected`
// (‏ما زالَ صادقاً حتى تُعالَجَ نهايةُ القناة). هنا يُصنَعُ هذا الترتيبُ حتميّاً: العاملُ يحجبُ حلقةَ أحداثِه بينما يُقتَلُ أبوه
// (‏`SIGKILL`)، ثمّ يُرسِلُ قبلَ أن يرى `disconnect`. لا قاعدةَ بيانات.
//
// التشغيل: node --test tests/fence/l75-worker-send.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { L75_SEND_SRC } from '../helpers/fence-harness.mjs';

/** الإرسالُ كما كانَ قبلَ `WL-636` حرفيّاً (‏الضابطُ السلبيّ: يجبُ أن يموت، وإلّا فالاختبارُ لا يصنعُ النافذة). */
const OLD_SEND_SRC = `const send = (m) => { if (process.connected) { try { process.send(m); } catch {} } };`;

/**
 * عاملٌ: يحجبُ 600 ms (‏أبوه يُقتَلُ عندَ 200 ms) ثمّ يُرسِلُ، ويكتبُ `survived` بعدَ 400 ms إن بقيَ حيّاً ثمّ يخرج.
 * @param {string} sendSrc
 */
const workerSrc = (sendSrc) => `
${sendSrc}
process.on('disconnect', () => {});
setTimeout(() => {
  const until = Date.now() + 600;
  while (Date.now() < until) { /* حلقةُ الأحداثِ محجوبة: نهايةُ القناةِ لم تُعالَج */ }
  process.stderr.write('connected=' + process.connected + '\\n');
  send({ type: 'l75/wrote', n: 1 });
  setTimeout(() => {
    process.stderr.write('survived\\n');
    process.exit(0);
  }, 400);
}, 50);
`;

/**
 * أبٌ وسيطٌ يُطلِقُ العاملَ بقناةِ IPC ويُبلِغُ رقمَه ثمّ يقتلُ نفسَه. ‏stderr العاملِ موروثٌ (‏كما في `fence-lab.mjs
 * supervise`: `['ignore', 'ignore', 'inherit', 'ipc']`) فيبقى مفتوحاً إلى هذه العمليّةِ بعدَ موتِ الأب.
 */
const PARENT_SRC = `
import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['--input-type=module', '-e', process.env.L75_SEND_WORKER], {
  stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
});
child.on('message', () => {});
process.stdout.write(String(child.pid) + '\\n');
setTimeout(() => process.kill(process.pid, 'SIGKILL'), 200);
`;

/**
 * @param {string} sendSrc
 * @returns {Promise<{ timedOut: boolean, stderr: string }>}
 */
function orphanedWorkerOutcome(sendSrc) {
  return new Promise((resolve, reject) => {
    const parent = spawn(process.execPath, ['--input-type=module', '-e', PARENT_SRC], {
      env: { ...process.env, L75_SEND_WORKER: workerSrc(sendSrc) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let stderr = '';
    parent.stdout.setEncoding('utf8');
    parent.stderr.setEncoding('utf8');
    parent.stdout.on('data', (d) => (out += d));
    // ‏العاملُ يرثُ هذا الأنبوبَ من الأب، فيبقى مفتوحاً بعدَ موتِه.
    parent.stderr.on('data', (d) => (stderr += d));
    parent.on('error', reject);
    parent.on('exit', () => {
      const pid = Number(out.trim());
      if (!Number.isInteger(pid) || pid <= 0) {
        reject(new Error(`الأبُ لم يُبلِغْ رقمَ العامل: ${out}`));
        return;
      }
      // ‏العاملُ ليس ابناً لهذه العمليّة: يُراقَبُ بالإشارة 0 حتى يخرجَ أو تنقضيَ المهلة.
      const deadline = Date.now() + 5_000;
      const poll = () => {
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        if (!alive) {
          // ‏مهلةٌ قصيرةٌ كي يصلَ آخرُ ما كتبَه العاملُ في الأنبوب.
          setTimeout(() => resolve({ timedOut: false, stderr }), 100);
          return;
        }
        if (Date.now() > deadline) {
          process.kill(pid, 'SIGKILL');
          resolve({ timedOut: true, stderr });
          return;
        }
        setTimeout(poll, 25);
      };
      poll();
    });
  });
}

test('WL-636 SUP-06: الإرسالُ القديمُ إلى مُشرِفٍ ميّتٍ قبلَ disconnect ⇒ EPIPE غيرُ متزامنٍ يقتلُ العاملَ (الضابطُ: النافذةُ مصنوعة)', async () => {
  const r = await orphanedWorkerOutcome(OLD_SEND_SRC);
  assert.match(r.stderr, /connected=true/u, `النافذةُ لم تُصنَع:\n${r.stderr}`);
  assert.match(r.stderr, /Unhandled 'error' event[\s\S]*EPIPE/u, r.stderr);
  assert.doesNotMatch(r.stderr, /survived/u, r.stderr);
  assert.equal(r.timedOut, false);
});

test('WL-636 SUP-06: L75_SEND_SRC في النافذةِ نفسِها ⇒ لا EPIPE غيرُ معالَج، والعاملُ يبقى حتى يخرجَ بنفسِه', async () => {
  const r = await orphanedWorkerOutcome(L75_SEND_SRC);
  assert.match(r.stderr, /connected=true/u, `النافذةُ لم تُصنَع:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /EPIPE|Unhandled/u, r.stderr);
  assert.match(r.stderr, /survived/u, r.stderr);
  assert.equal(r.timedOut, false);
});
