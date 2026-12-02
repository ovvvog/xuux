#!/usr/bin/env node
// scripts/bench/ceremony-pid-reuse-probe.mjs — WL-656 (LIVE-52، الشقّ 1).
//
// مسبارٌ قابلٌ لإعادةِ التشغيل: سباقُ إعادةِ استخدامِ PID بينَ المسحِ والإشارةِ في `tests/helpers/ceremony-swtpm.mjs`
// (‏killSim). إعادةُ الاستخدامِ **حتميّةٌ لا احتماليّة**: في فضاءِ PID خاصٍّ (‏`unshare -Urpf --mount-proc`) يُنشأُ «فخٌّ»
// بالرقمِ نفسِه عبرَ `clone3(set_tid)` بعدَ موتِ المالكِ وإلقائِه. أربعةُ سيناريوهات:
//   S1  مسحٌ يرى المالك ← موتُه وإعادةُ رقمِه لفخٍّ بريء ← killSim بالقارئِ الحقيقيّ.
//   S2  كـS1 لكنّ قراءةَ JS الأولى قديمةٌ (‏ترى المالك) فالحاجزُ الوحيدُ إعادةُ الإثباتِ عبرَ pidfd.
//   S3  كـS2 والفخُّ شبيهٌ: argv[0]=swtpm و`--tpmstate dir=<مجلّدٌ آخر>`.
//   S4  مالكٌ يتجاهلُ SIGTERM؛ يموتُ أثناءَ مهلةِ killSim ويُعادُ رقمُه لفخٍّ شبيه ⇒ التصعيدُ (‏SIGKILL) يُعيدُ الإثبات.
// المعيار: لا إشارةَ تبلغُ فخّاً قطّ (‏لا ملفَّ علامةِ SIGTERM ولا موتٌ قبلَ أن يُنهيَه المسبار)؛ وفي S1–S3 لا يُعيدُ killSim
// ‏true (‏الفخُّ قائمٌ قبلَ النداء)، وفي S4 يُعيدُ true صادقاً إن رأى زوالَ المالكِ قبلَ نشوءِ الفخّ — يُعَدُّ المسلكانِ.
// الحمل: `--load` يُشغِّلُ `stress-ng --cpu <n>` طوالَ المسبار. الخرجُ JSON سطراً لكلِّ تكرارٍ ثمّ خلاصة.
//
// الاستعمال: node scripts/bench/ceremony-pid-reuse-probe.mjs [--n 50] [--load 2]
// يتطلّب: Linux ≥ 5.5 (‏clone3/set_tid)، userns غيرَ مقيّد، gcc، python3، stress-ng (‏لـ--load).

// @ts-nocheck — أداةُ قياسٍ تُشغَّلُ يدوياً لا وحدةٌ تُستدعى (‏`WL-656`): سجلّاتُها كائناتٌ حرّةُ الشكلِ تُكتَبُ JSON خامّاً.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killSim, discoverSimPids } from '../../tests/helpers/ceremony-swtpm.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const N = Number(arg('--n', '50'));
const LOAD = Number(arg('--load', '0'));

if (process.env.XUUX_PID_PROBE_INNER !== '1') {
  const r = spawnSync(
    'unshare',
    [
      '-Urpf',
      '--mount-proc',
      process.execPath,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, XUUX_PID_PROBE_INNER: '1' },
    },
  );
  process.exit(r.status ?? 1);
}

const work = mkdtempSync(join(tmpdir(), 'xuux-pid-reuse-'));
const SETTID_C = `#define _GNU_SOURCE
#include <linux/sched.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
int main(int c, char **v) {
  pid_t want = atoi(v[1]); struct clone_args a; memset(&a, 0, sizeof a);
  a.exit_signal = SIGCHLD; a.set_tid = (uint64_t)(uintptr_t)&want; a.set_tid_size = 1;
  long r = syscall(SYS_clone3, &a, sizeof a);
  if (r < 0) { perror("clone3"); return 1; }
  if (r == 0) { execvp(v[2], v + 2); _exit(127); }
  printf("%ld\\n", r); fflush(stdout);
  int st; waitpid((pid_t)r, &st, 0);
  if (WIFSIGNALED(st)) printf("signalled %d\\n", WTERMSIG(st)); else printf("exited %d\\n", WEXITSTATUS(st));
  return 0;
}
`;
writeFileSync(join(work, 'settid.c'), SETTID_C);
const cc = spawnSync('gcc', ['-O2', '-o', join(work, 'settid'), join(work, 'settid.c')], {
  encoding: 'utf8',
});
if (cc.status !== 0) throw new Error('gcc: ' + cc.stderr);

// المتحكِّم: يُطلقُ المالكَ ويُلقيه، ثمّ يُطلقُ الفخَّ بالرقمِ نفسِه (‏settid يبقى أباه فيلقيه)، ويُبلِّغُ بسطور.
const CONTROLLER = `
import os, sys, subprocess, time, signal
mode, d, other, mark, settid, ignore = sys.argv[1:7]
delay = float(sys.argv[7])
oc = 'import signal,time\\n' + ('signal.signal(signal.SIGTERM, signal.SIG_IGN)\\n' if ignore == '1' else '') + 'open(%r,"w").close()\\ntime.sleep(60)' % (d + '/owner-ready')
owner = subprocess.Popen(['swtpm', '-c', oc, '--tpmstate', 'dir=' + d], executable=sys.executable)
while not os.path.exists(d + '/owner-ready'): time.sleep(0.002)
print('owner', owner.pid, flush=True)
sys.stdin.readline()
time.sleep(delay)
owner.kill(); owner.wait()
# ‏\`WL-662\` البند 3: الحكمُ من الفخِّ نفسِه لا من توقيت. إشارةٌ ختاميّةٌ (‏SIGRTMIN+1، رقمُها > 15) تُنهيه بـ0 إن لم يرَ
# SIGTERM وبـ3 إن رآه: النواةُ تُسلِّمُ المعلَّقَ الأصغرَ رقماً أوّلاً، وPython يُشغِّلُ المعالِجاتِ تصاعدياً — فـSIGTERM أُرسِلَ قبلَها
# (‏killSim متزامن) يُعالَجُ قبلَها حتماً. و\`settid\` (‏أبوه) يُبلِّغُ كيفَ انتهى: «exited 0» نظيف، «exited 3» بلغَه SIGTERM،
# «signalled 9» قتلَه أحدٌ بـSIGKILL. كانَ: نومٌ ثابتٌ 50 م‌ث ثمّ \`trap.poll()\` — وذاكَ يفحصُ settid لا الفخّ.
tc = ('import signal,os,time\\nseen=[]\\n'
      'def h(*a):\\n  open(%r,"w").close(); seen.append(1)\\n'
      'signal.signal(signal.SIGTERM, h)\\n'
      'signal.signal(signal.SIGRTMIN + 1, lambda *a: os._exit(3 if seen else 0))\\n'
      'print("ready", flush=True)\\n'
      'while True: time.sleep(60)') % mark
targv = ['swtpm', '-c', tc, '--tpmstate', 'dir=' + other] if mode in ('S3', 'S4') else ['python3', '-c', tc, 'innocent']
if targv[0] == 'swtpm':
    trap = subprocess.Popen([settid, str(owner.pid), 'bash', '-c', 'exec -a swtpm "$0" "$@"', sys.executable] + targv[1:], stdout=subprocess.PIPE, text=True)
else:
    trap = subprocess.Popen([settid, str(owner.pid)] + targv, stdout=subprocess.PIPE, text=True)
# ‏سطرانِ بأيِّ ترتيب: رقمُ الفخِّ من settid و«ready» من الفخِّ بعدَ تثبيتِ معالِجَيه (‏قبلَه SIGTERM يقتلُه بالفعلِ الافتراضيّ).
tp = None
ready = False
while tp is None or not ready:
    line = trap.stdout.readline()
    if line == '': break
    line = line.strip()
    if line == 'ready': ready = True
    elif line.isdigit(): tp = line
    else: print('trap-early', line, flush=True)
print('trap', tp, 'ready' if ready else 'not-ready', flush=True)
sys.stdin.readline()
try: os.kill(int(tp), signal.SIGRTMIN + 1)
except Exception: pass
rest = trap.stdout.read().strip()
trap.wait()
print('end', rest, flush=True)
`;
writeFileSync(join(work, 'controller.py'), CONTROLLER);

function lineReader(stream) {
  let buf = '';
  const waiters = [];
  const lines = [];
  stream.setEncoding('utf8');
  stream.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (waiters.length) waiters.shift()(l);
      else lines.push(l);
    }
  });
  return () =>
    lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => waiters.push(r));
}

async function iteration(mode, i) {
  const d = mkdtempSync(join(work, `own-${mode}-${i}-`));
  const other = mkdtempSync(join(work, `other-${mode}-${i}-`));
  const mark = join(work, `trap-term-${mode}-${i}`);
  const delay = mode === 'S4' ? '0.15' : '0';
  const ctl = spawn(
    'python3',
    [
      join(work, 'controller.py'),
      mode,
      d,
      other,
      mark,
      join(work, 'settid'),
      mode === 'S4' ? '1' : '0',
      delay,
    ],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const next = lineReader(ctl.stdout);
  const ownerPid = Number((await next()).split(' ')[1]);
  const scanned = discoverSimPids(d);
  const ownerArgs = ['swtpm', '-c', 'x', '--tpmstate', `dir=${d}`];
  let result;
  let trapPid;
  if (mode === 'S4') {
    ctl.stdin.write('go\n');
    result = killSim(ownerPid, { dir: d, graceMs: 600 });
    trapPid = Number((await next()).split(' ')[1]);
  } else {
    ctl.stdin.write('go\n');
    trapPid = Number((await next()).split(' ')[1]);
    let first = true;
    const stale = (pid) => {
      if (first && mode !== 'S1') {
        first = false;
        return ownerArgs; // قراءةُ JS الأولى قديمة: رأت المالكَ قبلَ إعادةِ الاستخدام
      }
      const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      return raw.split('\0').filter((s) => s.length > 0);
    };
    result = killSim(ownerPid, { dir: d, graceMs: 600, readCmdline: stale });
  }
  ctl.stdin.write('done\n');
  const end = await next();
  await new Promise((r) => ctl.once('exit', r));
  const rec = {
    mode,
    i,
    ownerPid,
    trapPid,
    reused: trapPid === ownerPid,
    scannedOwner: scanned.length === 1 && scanned[0] === ownerPid,
    killSim: result,
    trapGotSigterm: existsSync(mark) || /\bexited 3\b/u.test(end),
    // ‏«exited 0» = الفخُّ عاشَ حتى الإشارةِ الختاميّةِ ولم يرَ SIGTERM؛ «signalled 9» = قتلَه SIGKILL (‏killSim).
    trapAliveUntilProbeEnd: /\bexited [03]\b/u.test(end),
    trapExit: end.replace(/^end\s*/u, ''),
    end,
  };
  // S1–S3: الفخُّ قائمٌ قبلَ النداء فلا يجوزُ true. S4: المالكُ يموتُ أثناءَ المهلة، فـtrue صادقٌ إن رأى ESRCH في الفجوةِ
  // قبلَ نشوءِ الفخّ، وfalse إن نشأ الفخُّ فرفضَ التصعيدُ؛ والخاصّيّةُ في الحالتَين: لا إشارةَ تبلغُ الفخّ.
  const noSignal = !rec.trapGotSigterm && rec.trapAliveUntilProbeEnd;
  rec.ok = rec.reused && rec.scannedOwner && noSignal && (mode === 'S4' || rec.killSim !== true);
  return rec;
}

let load = null;
if (LOAD > 0)
  load = spawn('stress-ng', ['--cpu', String(LOAD), '--timeout', '3600s', '--quiet'], {
    stdio: 'ignore',
  });
const summary = {};
try {
  for (const mode of ['S1', 'S2', 'S3', 'S4']) {
    summary[mode] = { n: 0, ok: 0, reused: 0, killSimTrue: 0, killSimFalse: 0 };
    for (let i = 0; i < N; i++) {
      const rec = await iteration(mode, i);
      console.log(JSON.stringify(rec));
      summary[mode].n++;
      if (rec.ok) summary[mode].ok++;
      if (rec.reused) summary[mode].reused++;
      if (rec.killSim === true) summary[mode].killSimTrue++;
      else summary[mode].killSimFalse++;
    }
  }
} finally {
  if (load) load.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
}
console.log(
  JSON.stringify({
    summary,
    load: LOAD,
    kernel: readFileSync('/proc/sys/kernel/osrelease', 'utf8').trim(),
  }),
);
const allOk = Object.values(summary).every((s) => s.ok === s.n);
process.exit(allOk ? 0 : 1);
