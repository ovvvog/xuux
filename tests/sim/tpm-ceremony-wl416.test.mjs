// @ts-nocheck
// tests/sim/tpm-ceremony-wl416.test.mjs
//
// WL-416 — إغلاقُ ثغراتِ متابعةِ المراجعةِ المستقلّةِ على e23bd431 (قرارا المالكِ + FUP-SOL-03 + سياقُ الردّ).
//   (أ) دورةُ حياةِ startSim: غيابُ ملفِ PID ليسَ برهانَ توقّفٍ؛ استثناءُ probe/onAbandon لا يتجاوزُ التنظيفَ؛
//        الحذفَ بعدَ إثباتِ الزوالِ حدَّه؛ الهويّةُ مربوطةٌ بمسارِ الحالةِ من سطرِ الأوامرِ؛ لا قتلَ لعمليّةٍ
//        لا تُثبَتُ ملكيّتُها؛ والتوقّفُ لا يُعلَنُ بلا قرينةٍ.
//   (ب) دورةُ حياةِ سياقِ الردّ (ResponseContext): إزالةٌ مسمّاةٌ عندَ إثباتِ انتهاءِ العمرِ (تحريرٌ مؤكَّدٌ،
//        غيابٌ مُثبَتٌ بجردٍ قرائيّ، استهلاكُ جلسةِ السياسةِ)؛ لا وراثةَ لمقابضَ أُعيدَ استخدامُها؛ والسياقُ
//        المفقودُ لا يتحوّلُ قبولًا افتراضيًّا (رفضٌ مسمّى مقيسٌ في CTX: RESPONSE_CREATION_PARENT_UNKNOWN للفحصِ، وRESPONSE_POLICY_CONTEXT_UNKNOWN
//        لردِّ PolicySigned الحقيقيِّ بعدَ استهلاكِ جلسةِ السياسةِ — WL-656).
//   (ج) قرارُ المالكِ (more=0): الإبقاءُ على السلوكِ الحاليّ مع توثيقِ حدِّهِ — الردُّ الصحيحُ البنيةِ الذي
//        يُعلنُ more=0 نهايةُ جردٍ بحسبِ العقدِ لا برهانَ خلوٍّ: فهرسٌ حقيقيٌّ يُحجبُ من الصفحاتِ والبروفةُ
//        تكتملُ، والجردُ المباشرُ يُثبتُ وجودَهُ بعدَها.
//   (د) حاجزُ إرهاقِ فهارسِ NV (قرارُ المالكِ المحافِظ): فهرسٌ واحدٌ داخلَ مجالِ المالكِ لا يمكنُ إثباتُ
//        أنّ هذه البروفةَ أنشأتهُ ⇒ إيقافٌ مسمّى قبلَ أيِّ أمرٍ مُغيِّرٍ، بلا حذفٍ، سواءٌ وُجدَ قبلَ خطِّ
//        الأساسِ أو ظهرَ بعدَهُ.
// كلُّ اختبارٍ يشغّلُ محاكيَه الخاصَّ. لا TBS، ولا /dev/tpm*، ولا عتاد.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, chmodSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  startSim as startSimShared,
  stopSim,
  killSim,
  terminateAttempt,
  discoverSimPids,
  stateDirExists,
} from '../helpers/ceremony-swtpm.mjs';
import { isSimEnabled } from '../../sim/tpm/tcti_guard.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const harness = join(root, 'tests/helpers/tpm-ceremony-harness.ps1');

const pwshAvailable =
  spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0;
const sim = isSimEnabled();
const simTest = (name, fn) => test(name, { skip: !sim ? 'swtpm/XUUX_TPM_SIM unavailable' : false }, fn);
const simPwshTest = (name, fn) =>
  test(name, { skip: !sim ? 'swtpm/XUUX_TPM_SIM unavailable' : (!pwshAvailable ? 'pwsh unavailable' : false) }, fn);

function startSim() {
  return startSimShared({ prefix: 'xuux-wl416-', portBase: 3300, label: 'WL-416' });
}

function harnessRun(s, args) {
  const r = spawnSync(
    'pwsh',
    ['-NoProfile', '-NonInteractive', '-File', harness, '-SimPort', String(s.port), ...args],
    { encoding: 'utf8', maxBuffer: 64 << 20 },
  );
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

const fault = (s, mode) => harnessRun(s, ['-Mode', 'fault', '-Fault', mode]);

// كلُّ اختبارٍ يملكُ محاكيَه وينهيهِ في finally — وفشلُ الإيقافِ يُفشلُ الاختبارَ بعدَ نجاحِ الجسمِ (لا يُبتلَعُ).
function withSim(fn) {
  const s = startSim();
  let ok = false;
  try {
    fn(s);
    ok = true;
  } finally {
    const st = stopSim(s);
    if (ok) assert.equal(st, true, 'stopSim must prove termination and remove the state dir');
  }
}

// WL-421: كلُّ ابنٍ غيرِ متزامنٍ يُطلقُه اختبارٌ يُسجَّلُ، وبعدَ كلِّ اختبارٍ يُلقّى ما خرجَ منها (زومبي أو زائل)
// بدورةِ حلقةِ أحداثٍ حقيقيّة — الاختباراتُ المتزامنةُ لا تُديرُ الحلقةَ فيبقى الابنُ الخارجُ زومبي في عمليّةِ
// الاختبارِ، فيحجبُ (بحقٍّ) إثباتَ توقّفٍ لاحقٍ: stopSim لا يعلنُ التوقّفَ مع زومبي غيرِ مُلقّاة.
const trackedChildren = new Set();
function spawn(...args) {
  const c = spawnChild(...args);
  trackedChildren.add(c);
  return c;
}
function childExitedOrZombie(pid) {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return st.slice(st.lastIndexOf(')') + 2).split(' ')[0] === 'Z';
  } catch {
    return true;
  }
}
afterEach(async () => {
  for (const c of trackedChildren) {
    if (c.exitCode !== null || c.signalCode !== null) {
      trackedChildren.delete(c);
      continue;
    }
    if (!c.pid || !childExitedOrZombie(c.pid)) continue; // ما زالَ حيًّا: لا يُنتظرُ ولا يُقتَل
    await Promise.race([
      new Promise((r) => c.once('exit', r)),
      new Promise((r) => setTimeout(r, 2000).unref()),
    ]);
    if (c.exitCode !== null || c.signalCode !== null) trackedChildren.delete(c);
  }
});

// ESRCH وحدها غيابٌ مؤكَّدٌ لرقمِ مقبضٍ معروفٍ: أيُّ خطأٍ آخر (EPERM مثلًا) حالةٌ مجهولةٌ لا دليلَ موتٍ.
// والزومبي (Z) منتهيةٌ فعليًا وإن بقي مدخلُها في /proc حتى يُلقَّ — «ميّتةٌ» لا «حيّةٌ».
function pidProvenDead(pid) {
  try {
    process.kill(pid, 0);
    return false; // العمليّةُ موجودةٌ: ليس دليلَ موتٍ — ESRCH وحدها الدليلُ المقبولُ (حسمُ المراجعةِ 3)
  } catch (e) {
    return e && e.code === 'ESRCH';
  }
}
const list = (x) => (x === null || x === undefined ? [] : Array.isArray(x) ? x : [x]);

// أوامرُ البروفةِ المُغيِّرةُ للحالةِ (مثلُ wl413-r3): لا يجوزُ ظهورُها قبلَ الفشلِ المسمّى.
const STATE_CHANGING = new Set([
  '0x0000012a', '0x00000134', '0x00000122', '0x00000131', '0x00000153',
  '0x00000157', '0x00000176', '0x00000160', '0x0000016c', '0x00000165',
]);

// عمليّةُ نومٍ بريئةٌ (node) تحملُ رقمًا في ملفِ PID: يجبُ ألّا تُقتَلَ عندَ التحقّقِ من هويّةِ المحاكي.
function spawnSleeper() {
  const p = spawn(process.execPath, ['-e', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);'], {
    stdio: 'ignore',
    detached: true,
  });
  p.unref();
  return p.pid;
}

function pgrepSwtpmCount() {
  const r = spawnSync('pgrep', ['-c', '--', 'swtpm'], { encoding: 'utf8' });
  return Number(String(r.stdout || '').trim()) || 0;
}

// ── (أ) دورةُ حياةِ startSim ──

// L1: غيابُ ملفِ PID ليسَ برهانَ توقّفٍ — الاكتشافُ البديلُ يربطُ العمليّةَ بمسارِ الحالةِ ويُنهيها.
simTest('L1: فقدُ ملفِ PID بعدَ الإطلاقِ لا يُعلَنُ توقّفًا والاكتشافُ البديلُ يُنهي المحاكي', () => {
  const abandoned = [];
  let launchedPid = null;
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l1-',
      portBase: 3340,
      label: 'WL-416/L1',
      attempts: 1,
      probe: () => false,
      afterSpawn: ({ pid, pidFile }) => {
        launchedPid = pid; // المقبضُ يُقرأُ قبلَ الحذفِ: هويةٌ محفوظةٌ للتحققِ المستقلِّ
        unlinkSync(pidFile); // الملفُّ يختفي: الهويّةُ من /proc فقط
      },
      onAbandon: (a) => abandoned.push(a),
    });
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, 'startSim must reject when readiness never succeeds');
  assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
  const a = abandoned[0];
  assert.equal(a.reason, 'not-ready');
  assert.equal(a.stopped, true, 'discovery-bound termination must prove the stop');
  // تحقّقٌ مستقلٌّ عن آليةِ الاكتشافِ التي يُختبرُ سلوكُها: العمليّةُ المُطلَقةُ نفسُها زالت (ESRCH وحدَها).
  assert.ok(launchedPid !== null, 'afterSpawn must hand over the pid before the pid file is deleted');
  assert.ok(pidProvenDead(launchedPid), 'the launched swtpm must be provably dead (ESRCH only)');
  assert.equal(stateDirExists(a.dir), false, 'state dir removed only after proven termination');
});

// L2: استثناءُ probe لا يتجاوزُ التنظيفَ — المحاكي يُنهى ولا يتيمَ.
simTest('L2: رميُ probe بعدَ الإطلاقِ يمرُّ عبرَ التنظيفِ المضمونِ فلا يتيمَ', () => {
  const abandoned = [];
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l2-',
      portBase: 3360,
      label: 'WL-416/L2',
      attempts: 1,
      probe: () => {
        throw new Error('probe exploded (WL-416 test)');
      },
      onAbandon: (a) => abandoned.push(a),
    });
  } catch (e) {
    threw = e;
  }
  assert.ok(threw);
  assert.match(String(threw.message), /probe exploded/);
  assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
  assert.equal(abandoned[0].stopped, true);
  assert.equal(abandoned[0].reason, 'exception-after-launch');
  assert.equal(discoverSimPids(abandoned[0].dir).length, 0, 'no orphan despite probe throwing');
  assert.equal(stateDirExists(abandoned[0].dir), false);
});

// L3: رميُ onAbandon لا يتجاوزُ التنظيفَ — الإنهاءُ يكتملُ والخطأُ يظهرُ بعدهُ.
simTest('L3: رميُ onAbandon لا يمنعُ التنظيفَ ولا يُخفي فشلَهُ', () => {
  const abandoned = [];
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l3-',
      portBase: 3380,
      label: 'WL-416/L3',
      attempts: 1,
      probe: () => false,
      onAbandon: (a) => {
        abandoned.push(a);
        throw new Error('onAbandon exploded (WL-416 test)');
      },
    });
  } catch (e) {
    threw = e;
  }
  assert.ok(threw);
  assert.match(String(threw.message), /onAbandon exploded/);
  assert.equal(abandoned.length, 1);
  assert.equal(abandoned[0].stopped, true, 'termination must complete before the monitor error surfaces');
  assert.equal(discoverSimPids(abandoned[0].dir).length, 0, 'no orphan despite onAbandon throwing');
  assert.equal(stateDirExists(abandoned[0].dir), false);
});

// L4: ترتيبُ زوالِ-العمليّةِ-قبلَ-الحذفِ: المراقبُ يرى العمليّةَ منتهيةً والمجلّدَ ما زالَ موجودًا.
simTest('L4: المجلّدُ لا يُحذفُ إلّا بعدَ زوالِ العمليّةِ (المراقبُ شاهدُ الترتيبِ)', () => {
  const observations = [];
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l4-',
      portBase: 3400,
      label: 'WL-416/L4',
      attempts: 1,
      probe: () => false,
      onAbandon: (a) => {
        observations.push({
          pid: a.pid,
          dirStillOnDisk: stateDirExists(a.dir),
          simGone: discoverSimPids(a.dir).length === 0,
        });
      },
    });
  } catch (e) {
    threw = e;
  }
  assert.ok(threw);
  assert.equal(observations.length, 1);
  const o = observations[0];
  assert.equal(o.dirStillOnDisk, true, 'state dir must still exist when the monitor runs');
  assert.equal(o.simGone, true, 'the intended process must already be gone when the monitor runs');
  // pid الذي رآه المراقبُ (قُرئ قبلَ الإنهاءِ) لم يبقَ حيًّا — وESRCH وحدها الغيابُ المؤكَّدُ:
  assert.ok(pidProvenDead(o.pid), 'the launched swtpm pid must be provably dead (ESRCH only) before dir deletion');
});

// L5: فشلُ الإشارةِ (EPERM محقونٌ) ليسَ إثباتَ موتٍ: stopped=false صادقةٌ والمجلّدُ يُحفَظُ دليلًا.
simTest('L5a: فشلُ إرسالِ الإشارةِ يُعلَنُ فشلًا صادقًا ويُحفَظُ مجلّدُ الحالةِ ولا يُقتَلُ شىءٌ زورًا', () => {
  const abandoned = [];
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l5a-',
      portBase: 3420,
      label: 'WL-416/L5a',
      attempts: 1,
      probe: () => false,
      injectKillFailure: true,
      onAbandon: (a) => abandoned.push(a),
    });
  } catch (e) {
    threw = e;
  }
  // الحمايةُ تغطّي **جسمَ الاختبارِ كلَّهُ بعدَ الاستحواذِ** (كلَّ تأكيدٍ بما فيها threw وabandoned —
  // حسمُ الجولتَينِ 3 و4): فشلُ أيِّ تأكيدٍ لا يتجاوزُ التنظيفَ.
  try {
    assert.ok(threw);
    assert.match(String(threw.message), /not proven stopped/);
    assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
    const a = abandoned[0];
    assert.equal(a.stopped, false, 'EPERM is not proof of death: stopped must stay false');
    assert.equal(stateDirExists(a.dir), true, 'state dir kept as evidence when death is unproven');
    assert.ok(discoverSimPids(a.dir).length >= 1, 'the unproven simulator must still be alive');
    assert.equal(killSim(a.pid, { dir: a.dir }), true);
    assert.equal(stateDirExists(a.dir), true, 'dir remains until the caller decides after honest report');
    assert.equal(stopSim({ pid: a.pid, dir: a.dir }), true);
    assert.equal(stateDirExists(a.dir), false);
  } finally {
    const a = abandoned[0];
    if (a && stateDirExists(a.dir) && discoverSimPids(a.dir).length > 0) {
      try { killSim(a.pid, { dir: a.dir }); } catch { /* زالت سلفًا */ }
    }
  }
});

// L5b: ملفُّ PID يشيرُ إلى عمليّةٍ بريئةٍ (نائمةٍ) — لا تُقتَلُ، والمحاكيُّ الحقيقيُّ يُنهى بالاكتشافِ.
simTest('L5b: ملفُّ PID مشوّشٌ نحوَ عمليّةٍ بريئةٍ لا يُقتلُها والاكتشافُ يُنهي الملكَ الحقيقيّ', () => {
  const sleeperPid = spawnSleeper();
  const abandoned = [];
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-l5b-',
      portBase: 3440,
      label: 'WL-416/L5b',
      attempts: 1,
      probe: () => false,
      afterSpawn: ({ pidFile }) => writeFileSync(pidFile, String(sleeperPid)),
      onAbandon: (a) => abandoned.push(a),
    });
  } catch (e) {
    threw = e;
  }
  // الحمايةُ تغطّي جسمَ الاختبارِ كلَّهُ بعدَ الاستحواذِ — والنائمُ البريءُ يُحمى من أولِ تأكيدٍ (جولتا 3 و4).
  try {
    assert.ok(threw);
    assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
    const a = abandoned[0];
    assert.equal(a.stopped, true, 'the real simulator (state-dir-bound) is terminated by discovery');
    assert.equal(discoverSimPids(a.dir).length, 0, 'no orphan swtpm');
    assert.equal(stateDirExists(a.dir), false);
    let sleeperAlive;
    try {
      process.kill(sleeperPid, 0);
      sleeperAlive = true;
    } catch {
      sleeperAlive = false;
    }
    assert.equal(sleeperAlive, true, 'the innocent sleeper pointed at by the pid file must not be killed');
  } finally {
    try {
      process.kill(sleeperPid, 'SIGKILL');
    } catch {
      /* زالت سلفًا */
    }
  }
});

// L6: إخفاقاتُ جاهزيّةٍ متكرّرةٌ لا تُخلّفُ يتامى ولا تُراكمُ عملياتٍ.
simTest('L6: ثلاثُ إخفاقاتِ جاهزيّةٍ متتاليةٍ تنتهي بلا أيِّ يتيمٍ', () => {
  const before = pgrepSwtpmCount();
  const dirs = [];
  for (let i = 0; i < 3; i++) {
    let threw = null;
    try {
      startSimShared({
        prefix: 'xuux-wl416-l6-',
        portBase: 3460 + 20 * i,
        label: 'WL-416/L6',
        attempts: 1,
        probe: () => false,
        onAbandon: (a) => dirs.push(a.dir),
      });
    } catch (e) {
      threw = e;
    }
    assert.ok(threw, 'each failed start must reject');
  }
  for (const d of dirs) assert.equal(discoverSimPids(d).length, 0, 'no orphan for ' + d);
  const after = pgrepSwtpmCount();
  assert.ok(after <= before, `swtpm count must not grow (before=${before} after=${after})`);
});

// ── (ب) دورةُ حياةِ سياقِ الردّ (ResponseContext) — قياسٌ مباشرٌ على swtpm ──

simPwshTest('CTX: فقدُ ردِّ التحريرِ وإثباتُ الغيابِ وإعادةُ الاستخدامِ واستهلاكُ الجلسةِ كما قِيسَ', () => {
  withSim((s) => {
    const o = harnessRun(s, ['-Mode', 'ctx-lifetime']);
    const cases = list(o.cases);
    assert.ok(cases.includes('probe: done'), JSON.stringify(cases));
    const line = (prefix) => {
      const found = cases.filter((c) => c.startsWith(prefix));
      assert.equal(found.length, 1, 'exactly one line for ' + prefix + ': ' + JSON.stringify(cases));
      return found[0];
    };
    // الحالةُ 1: فقدُ ردِّ التحريرِ ⇒ غيابٌ مُثبَتٌ بجردٍ قرائيّ، ثمّ EndOfLife يزيلُ السياقَ.
    assert.match(line('record:'), /known=True hier=0x40000001 nameLen=34/);
    assert.match(line('flush-loss:'), /presentAfterLoss=False/);
    assert.match(line('endoflife:'), /contextRemoved=True/);
    // إعادةُ استخدامٍ غيرُ مسجَّلةٍ: لا وراثةَ، ورفضٌ مسمّى لا ادّعاءُ تلفٍ.
    assert.match(line('reuse-unrecorded: handle='), /inheritedContext=False/);
    assert.match(
      line('reuse-unrecorded: createCheck='),
      /createCheck=REJECT RESPONSE_CREATION_PARENT_UNKNOWN/,
      'unrecorded reuse must fail with the named missing-context failure (RESPONSE_CREATION_PARENT_UNKNOWN), not default-accept',
    );
    // الحالةُ 2: إعادةُ الاستخدامِ معَ التسجيلِ ⇒ مقبولٌ (الاسمُ يُبنى من الردِّ الجديدِ لا يُورَّثُ).
    assert.match(line('reuse-recorded: known='), /known=True/);
    assert.match(line('reuse-recorded: createCheck='), /createCheck=ACCEPT/);
    // الحالةُ 3: المقبضُ الباقي ⇒ السياقُ محفوظٌ (لا EndOfLife بلا قرينةِ زوالٍ).
    assert.match(line('still-present:'), /flushFailed=True present=True contextKept=True/);
    // الحالةُ 4: جلسةُ السياسةِ تُستهلَكُ بالأمرِ المُفوِّزِ الناجحِ (قياسٌ مباشرٌ فوريّ) ثمّ يزولُ سياقُها.
    assert.match(line('policy-session:'), /known=True type=1/);
    assert.match(line('consumed:'), /sessionGoneImmediately=True contextRemoved=True/);
    // WL-656 (LIVE-52 الشقّ 2، LIVE-50): ردُّ PolicySigned الحقيقيُّ (تذكرةٌ بـexpiration سالب) يُقبَلُ والجلسةُ معروفة،
    // ويُرفَضُ بالاسمِ نفسِه بعدَ استهلاكِها وزوالِ سياقِها — قياسٌ لا استنتاج.
    const pol = line('consumed-policy-response:');
    assert.match(pol, /before=ACCEPT /, 'the real policy response is accepted while the session context is known: ' + pol);
    assert.match(
      pol,
      /after=REJECT RESPONSE_POLICY_CONTEXT_UNKNOWN: session 0x03[0-9a-f]{6} at expiration=-600$/i,
      'the same response after consumption is rejected by name, not default-accepted: ' + pol,
    );
  });
});

// ── (ج) قرارُ المالكِ (more=0): السلوكُ باقٍ وحدُّهُ موثَّقٌ بالقياسِ ──

// CTX2: شاهدُ المسارِ الحقيقيّ لا القياسَ اليدويّ فحسب: فقدُ ردِّ FlushContext داخلَ دورةِ البروفةِ نفسِها
// يُفعّلُ المصالحةَ القرائيّةَ التي تُثبِتُ الغيابَ فتُزيلُ السياقَ من المسارِ الإنتاجيّ (ReconcileOne→EndOfLife)،
// ورفضُ التحريرِ (المقبضُ باقٍ) لا يُزيلُ شيئًا — والفرقُ بينَ الحالتَينِ مُثبَتٌ في حقائقِ التقرير.
simPwshTest('CTX2: فقدُ ردِّ التحريرِ داخلَ البروفةِ يُزيلُ السياقَ عبرَ مسارِ المصالحةِ الحقيقيّ', () => {
  withSim((s) => {
    const o = fault(s, 'flush-response-loss');
    const r = o.report;
    // المصالحةُ جرتْ وأثبتَتِ الغيابَ فمُسِحَ السياقُ من المسارِ الحقيقيِّ — والشاهدُ **حالةُ السياقِ نفسُهُ**
    // (contextGone تُشتَقُّ من الخرائطِ بعدَ الاستدعاءِ: حذفُ EndOfLife مع إبقاءِ الحقيقةِ يُسقطُ الشاهدَ — جولةُ 4):
    const eol = String(r.facts['ctx.endOfLife.flush'] || '');
    assert.match(
      eol,
      /verified-absent 0x[0-9a-f]+ contextGone=True/i,
      'the real path must prove context end-of-life (state, not adjacency) after flush response loss: ' + JSON.stringify(r.facts['ctx.endOfLife.flush']),
    );
    const rec = list(r.reconciliation);
    assert.ok(
      rec.some((x) => /verified absent \(release took effect\)/.test(String(x))),
      'reconciliation must record the read-only proof of absence: ' + JSON.stringify(rec),
    );
    // وبفقدِ الردّ دون تنفيذٍ (المقبضُ باقٍ بحقٍّ): لا إزالةَ ولا شاهدَ — والفرقُ بينَ الحالتَينِ مُقاسٌ
    // بجردٍ قرائيّ لا مُدّعى: العَرَضُ الخارجيُّ واحدٌ والحقيقةُ مُتمايزةٌ بالقراءةِ وحدَها:
    const o2 = fault(s, 'flush-response-loss-noexec');
    const r2 = o2.report;
    assert.doesNotMatch(
      String(r2.facts['ctx.endOfLife.flush'] || ''),
      /verified-absent/,
      'a flush whose response was lost without execution (handle still present) must not claim context end-of-life',
    );
    // والشاهدُ الموجبُ للحفظِ: حالةُ السياقِ نفسُهُ (contextKnown=True من الخرائطِ — جولةُ 4):
    assert.match(
      String(r2.facts['ctx.endOfLife.flushKept'] || ''),
      /present contextKnown=True/i,
      'the still-present handle must provably keep its context (state, not adjacency)',
    );
    assert.ok(
      list(r2.reconciliation).some((x) => /still present; release outcome unknown/.test(String(x))),
      'reconciliation must honestly record the unknown release outcome: ' + JSON.stringify(list(r2.reconciliation)),
    );
  });
});

// SC1 (WL-421 — المسارُ المباشرُ SessionConsumed): بروفةٌ حقيقيّةٌ كاملةٌ على swtpm، والناقلُ شاهدٌ قرائيٌّ فقط
// (لا يغيّرُ بايتًا): يجردُ مقابضَ جلساتِ السياسةِ المحمّلةِ قبلَ NV_Increment بجلسةِ السياسةِ وبعدَه. الخاصيّةُ
// المقيسةُ: المحاكي نفسُه يُثبتُ أنّ الجلسةَ كانت محمّلةً ثمّ زالت باستهلاكِها، والنواةُ في المسارِ الإنتاجيِّ
// (StageS2Validation → SessionConsumed) أزالت سياقَها — contextGone تُشتقُّ من الخرائطِ (Knows) بعدَ الإزالةِ لا من
// تجاورِ نصٍّ، فحذفُ _ctx.EndOfLife من SessionConsumed يُسقطُ هذا الاختبار (قيسَ بالطفرةِ في WL-421). حدُّه: يقيسُ
// الإزالةَ لا الرفضَ — ورفضُ ردِّ سياسةٍ لاحقٍ على المقبضِ المستهلكِ (RESPONSE_POLICY_CONTEXT_UNKNOWN عبرَ
// TrySessionType) مقيسٌ في CTX (‏`consumed-policy-response`، WL-656) لا هنا.
simPwshTest('SC1: SessionConsumed في المسارِ الحقيقيِّ — المحاكي يُثبتُ الاستهلاكَ والسياقُ يُزالُ', () => {
  withSim((s) => {
    const o = fault(s, 'consumed-session-witness');
    const r = o.report;
    assert.equal(r.status, 'COMPLETE', 'a witness-only transport must not change the outcome: ' + JSON.stringify(r.failure || null));
    assert.equal(Number(o.fault.changes), 1, 'the witness engaged exactly once (the policy-session NV_Increment)');
    const h = String(o.fault.witnessSession);
    assert.match(h, /^0x03[0-9a-f]{6}$/i, 'the consumed handle is a policy session');
    assert.equal(o.fault.witnessPresentBefore, true, 'the policy session was loaded on the TPM before the increment');
    assert.equal(o.fault.witnessPresentAfter, false, 'the TPM consumed the policy session (absent after the increment)');
    const fact = String(r.facts['ctx.endOfLife.sessionConsumed'] || '');
    assert.equal(
      fact.toLowerCase(),
      ('session-consumed ' + h + ' contextGone=True').toLowerCase(),
      'the production path must remove the consumed session context (state-derived): ' + JSON.stringify(fact),
    );
  });
});

simPwshTest('M0: more=0 يُنهي الجردَ بحسبِ العقدِ لا بحسبِ الحقيقةِ — فهرسٌ محجوبٌ يبقى موجودًا', () => {
  withSim((s) => {
    const o = fault(s, 'inventory-more0-hide');
    const r = o.report;
    // البروفةُ تكتملُ: الجردُ المحجوبُ لا يُفسدُ العقدَ (نهايةُ الجردِ more=0 عقدُ ردٍّ لا برهانَ خلوٍّ).
    assert.equal(r.status, 'COMPLETE', r.failure || JSON.stringify(r).slice(0, 400));
    assert.ok(Number(o.fault.changes) >= 1, 'the hiding rewrite must have engaged');
    // البرهانُ المباشرُ: الجردُ عبرَ النقلِ الداخليّ (بلا حجبٍ) يُثبتُ أنّ الفهرسَ ما زالَ موجودًا.
    const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
    assert.ok(
      nvAfter.includes('0x01000001'),
      'hidden index must provably still exist by direct inventory: ' + JSON.stringify(o.nvAfter),
    );
    // وحدودُ القرارِ: الردودُ المُشوَّهةُ و more=1/count=0 تبقى فشلًا مغلقًا (تُغطّيها اختباراتُ wl413-r3
    // على الأوضاعِ inventory-no-progress و inventory-wrong-class — لا يُكرَّر قياسُها هنا).
  });
});

// M0b (WL-656، LIVE-51 — WL418-grok_4_7-02): M0 لا يعزلُ فرعَ more == 0 (الصفحةُ بعدَ الحجبِ فارغةٌ فيتحقّقُ
// n == 0 معَه). هنا فهرسانِ حقيقيّانِ يُحجَبُ ثانيهما فتبقى الصفحةُ غيرَ فارغةٍ و more=0 كما ردَّ المحاكي، فلا يوقفُ
// الجردَ إلّا فرعُ more == 0: يُؤكَّدُ ألّا تُطلَبَ صفحةُ جردِ NV تاليةٌ قطّ. قرارُ المالكِ في more=0 (R3-A-01) لا يتغيّر.
simPwshTest('M0b: صفحةٌ غيرُ فارغةٍ بـmore=0 تُنهي الجردَ بفرعِ more == 0 وحدَه — لا طلبَ صفحةٍ تالية', () => {
  withSim((s) => {
    const o = fault(s, 'inventory-more0-nonempty');
    const r = o.report;
    assert.equal(r.status, 'COMPLETE', r.failure || JSON.stringify(r).slice(0, 400));
    assert.ok(Number(o.fault.changes) >= 1, 'the hiding rewrite must have engaged');
    assert.ok(Number(r.facts['baseline.nvHandles']) >= 1, 'the page after hiding is non-empty (the kept index is seen)');
    assert.equal(Number(o.fault.nvFollowUpPages), 0, 'no next NV inventory page is requested after more=0');
    const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
    assert.ok(nvAfter.includes('0x01000001') && nvAfter.includes('0x01000003'), JSON.stringify(o.nvAfter));
  });
});

// ── (د) حاجزُ ملكيّةِ مجالِ المالكِ (قرارُ المالكِ المحافِظ: عتبةُ فهرسٍ واحدٍ) ──

simPwshTest('NV1: فهرسٌ داخلَ مجالِ المالكِ قبلَ البروفةِ يُوقفُها مسمّىً بلا أيِّ أمرٍ مُغيِّرٍ ولا حذفٍ', () => {
  withSim((s) => {
    const o = fault(s, 'nv-preseed-unattributable');
    const r = o.report;
    assert.equal(r.status, 'FAILED_CLOSED');
    assert.match(
      r.failure,
      /^NV_INDEX_UNATTRIBUTABLE_OWNER_REVIEW_REQUIRED/,
      'named conservative halt: ' + (r.failure || '').slice(0, 200),
    );
    // لا أمرًا مُغيّرًا للحالةِ إطلاقًا قبلَ الفشلِ المسمّى:
    assert.ok(
      !r.steps.some((x) => STATE_CHANGING.has(x.commandCode)),
      'no state-changing command before the named failure',
    );
    // WL-656 (LIVE-49): النصُّ لا يدّعي إرسالًا لم يقع — كانَ يقولُ «already sent» والقائمةُ فارغة.
    assert.doesNotMatch(r.failure, /already sent/, 'must not claim a send that did not happen');
    assert.match(r.failure, /; no state-changing command was sent in this run/);
    // الفهرسُ لم يُحذَفْ (تنظيفُ ما لا يُثبَتُ ملكُهُ ممنوعٌ):
    const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
    assert.ok(nvAfter.includes('0x01807777'), 'planted owner-range index must survive untouched');
    // الحقائقُ المُسجَّلةُ للمراجعةِ:
    assert.equal(r.facts['nvOwnershipGuard.stopThreshold'], '1');
    assert.ok(Number(r.facts['nvOwnershipGuard.unresolvedCount']) >= 1);
    assert.match(r.facts['nvOwnershipGuard.ownerRange'], /^0x01800000-0x01bfffff$/i);
    // قائمةُ الفهارسِ غيرِ المنسوبةِ مسجَّلةٌ للمراجعةِ (سجلٌّ كاملٌ لا عددًا وحدَهُ):
    assert.match(r.facts['nvOwnershipGuard.unresolvedIndices'] || '', /0x01807777/i);
  });
});

simPwshTest('NV2: فهرسٌ من طرفٍ ثالثٍ يظهرُ بعدَ خطِّ الأساسِ يُوقفُ البروفةَ قبلَ أيِّ تعريفٍ', () => {
  withSim((s) => {
    const o = fault(s, 'nv-appear-midrun');
    const r = o.report;
    assert.equal(r.status, 'FAILED_CLOSED');
    assert.match(r.failure, /^NV_INDEX_UNATTRIBUTABLE_OWNER_REVIEW_REQUIRED/);
    assert.ok(
      !r.steps.some((x) => STATE_CHANGING.has(x.commandCode)),
      'no state-changing command before the named failure',
    );
    // WL-656 (LIVE-49): النصُّ لا يدّعي إرسالًا لم يقع — كانَ يقولُ «already sent» والقائمةُ فارغة.
    assert.doesNotMatch(r.failure, /already sent/, 'must not claim a send that did not happen');
    assert.match(r.failure, /; no state-changing command was sent in this run/);
    const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
    assert.ok(nvAfter.includes('0x01807777'), 'the third-party index must not be deleted by the rehearsal');
    // الحاجزُ قامَ بعدَ جردٍ كاملٍ لخطِّ الأساسِ (قياسُ more يُوثَّقُ في الحقائقِ):
    assert.equal(r.facts['nvOwnershipGuard.stopThreshold'], '1');
  });
});

// ── (هـ) جولةُ المراجعةِ الثانيةِ (WL-416-R2): عائقانِ عاليانِ — الاكتشافُ الفارغُ ليسَ إثباتَ موتٍ،
// والتصعيدُ لا يقعُ على رقمِ PID وحدَهُ. الشاهدانِ بحقنٍ مضبوطٍ كما طلَبَ المراجعُ (القراءةُ غيرُ المقروءةِ
// وتغيّرُ الهويّةِ بينَ الإشارتَينِ لا يحدثانِ طبيعيًا في بيئةِ الاختبارِ — قيدٌ موثَّقٌ في سجلِّ العملِ).

// R2-01: عمليّةُ محاكٍ حيّةٌ لا تُقرأُ هويّتُها (سطرُ أوامرٍ غيرُ مقروءٍ) — لا يُعلَنَ التوقّفُ ولا يُحذَفُ
// المجلّدُ، ويُرفَضُ التقدّمُ (بدلَ الاكتشافِ الفارغِ الزائفِ الذي كانَ يُعلِنُ التوقّفَ).
simTest('R2-01: محاكٍ حيٌّ بهويّةٍ غيرِ مقروءةٍ يُبقي الحالةَ غيرَ محسومةٍ — لا توقّفَ ولا حذفَ', () => {
  const abandoned = [];
  let launchedPid = null;
  let threw = null;
  try {
    startSimShared({
      prefix: 'xuux-wl416-r201-',
      portBase: 3480,
      label: 'WL-416/R2-01',
      attempts: 1,
      probe: () => false,
      afterSpawn: ({ pid, pidFile }) => {
        launchedPid = pid;
        unlinkSync(pidFile); // ملفُّ PID مفقودٌ والهويّةُ غيرُ مقروءةٍ: أسوأ حالةِ مجهولةٍ
      },
      // حقنُ قراءةٍ غيرِ مقروءةٍ للمحاكي المُطلَقِ وحدَهُ؛ وسائطُ سليمةٌ لغيرِهِ (أجانبُ لا يُمسّونَ):
      readCmdline: (pid) => (pid === launchedPid ? null : ['bash', '-lc', 'innocent']),
      onAbandon: (a) => abandoned.push(a),
    });
  } catch (e) {
    threw = e;
  }
  // الحمايةُ تغطّي جسمَ الاختبارِ كلَّهُ بعدَ الاستحواذِ — والمقبضُ المحفوظُ عندَ الإطلاقِ هو المرجعُ
  // للتنظيفِ لا ملفٌّ قد يزولَ (جولتا 3 و4).
  try {
    assert.ok(threw, 'unreadable identity must not be declared stopped');
    assert.match(String(threw.message), /not proven stopped/);
    assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
    const a = abandoned[0];
    assert.equal(a.stopped, false, 'empty discovery is not proof of death: stopped must stay false');
    assert.equal(stateDirExists(a.dir), true, 'state dir kept as evidence');
    assert.ok(!pidProvenDead(launchedPid), 'the alive unreadable simulator must not be declared dead');
    assert.ok(discoverSimPids(a.dir).length >= 1, 'the simulator is really still alive (real read)');
    assert.equal(killSim(launchedPid, { dir: a.dir }), true);
    assert.equal(stopSim({ pid: launchedPid, dir: a.dir }), true);
    assert.equal(stateDirExists(a.dir), false);
  } finally {
    const a = abandoned[0];
    if (a && stateDirExists(a.dir) && discoverSimPids(a.dir).length > 0) {
      try { killSim(launchedPid, { dir: a.dir }); } catch { /* زالت سلفًا */ }
    }
  }
});

// R2-01k (WL-656، LIVE-52 الشقّ 3): مالكٌ حيٌّ غيرُ مقروءٍ **من النواة** لا بحقنِ قارئ — عمليّةٌ تحملُ مسارَ الحالةِ
// ثمّ تمحو منطقةَ وسائطِها (‏process.title = ''، كما يفعلُ setproctitle) فيقرأُ /proc/<pid>/cmdline أصفاراً وهي حيّةٌ
// ليست زومبي ولا خيطَ نواة. stopSim لا يُعلِنُ التوقّفَ ولا يحذفُ المجلّدَ ولا يُشيرُ إليها؛ وبعدَ إنهائِها بمقبضِ
// الابنِ نفسِه يُعلَنُ التوقّفُ ويُحذَف.
// ‏`WL-662` البند 1: كانَ «لم يُشَر إليها» يقرأُ `child.exitCode/signalCode` متزامناً بعدَ stopSim — والزائفُ يتجاهلُ SIGTERM،
// والحقلانِ لا يتحدّثانِ إلّا في دورةِ حدثٍ لاحقة ⇒ التوكيدُ فارغٌ لـSIGTERM ولـSIGKILL معاً (‏طفرتانِ تمرّانِ عليه).
// الآن الزائفُ يسجّلُ كلَّ إشارةٍ قابلةٍ للالتقاط، ويُجيبُ نداءً على stdin بما رآه — بعدَ \`setImmediate\` مضاعف، وإشارةٌ
// أُرسِلَت **قبلَ** النداءِ (‏stopSim متزامن) جاهزةٌ في الاستطلاعِ نفسِه فيُعالَجُ معالِجُها قبلَ الردّ. وSIGKILL يمنعُ الردَّ فيسبقُه الخروج.
const R201K_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2'];
simTest('R2-01k: مالكٌ حيٌّ سطرُ أوامرِه فارغٌ من النواة ⇒ لا توقّفَ ولا حذفَ ولا إشارة', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl416-r201k-'));
  const fakeScript = join(dir, 'fake-swtpm.js');
  const blanked = join(dir, 'blanked');
  writeFileSync(
    fakeScript,
    `const seen = []; for (const s of ${JSON.stringify(R201K_SIGNALS)}) process.on(s, () => seen.push(s));` +
      ` process.title = ''; require('node:fs').writeFileSync(${JSON.stringify(blanked)}, '1');` +
      " process.stdin.on('data', () => setImmediate(() => setImmediate(() => process.stdout.write(JSON.stringify(seen) + '\\n'))));" +
      ' setTimeout(() => {}, 60000);',
  );
  const child = spawnChild(process.execPath, [fakeScript, '--tpmstate', `dir=${dir}`], {
    stdio: ['pipe', 'pipe', 'ignore'],
    argv0: 'swtpm',
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  /** سجلُّ الإشاراتِ من الزائفِ نفسِه، أو خروجُه (‏SIGKILL) — أيُّهما أوّلاً، بحدٍّ لا يُعلِّقُ الحزمة. */
  const signalsSeen = () =>
    new Promise((resolve, reject) => {
      let buf = '';
      const onData = (c) => {
        buf += c;
        const i = buf.indexOf('\n');
        if (i >= 0) done(() => resolve(JSON.parse(buf.slice(0, i))));
      };
      const timer = setTimeout(() => done(() => reject(new Error('no reply from the fake within 10s'))), 10_000);
      const done = (fn) => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        fn();
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', onData);
      exited.then((e) => done(() => reject(new Error('the unreadable owner died: ' + JSON.stringify(e)))));
      child.stdin.write('ping\n');
    });
  try {
    for (let i = 0; i < 250 && !existsSync(blanked); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(blanked), 'the owner must have blanked its argument area');
    assert.deepEqual(await signalsSeen(), [], 'control: the reply channel works and nothing was signalled yet');
    const raw = readFileSync(`/proc/${child.pid}/cmdline`);
    assert.ok(raw.length > 0 && raw.every((b) => b === 0), 'kernel reports an all-NUL command line');
    const stat = readFileSync(`/proc/${child.pid}/stat`, 'utf8');
    assert.notEqual(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0], 'Z', 'the owner is alive, not a zombie');
    assert.deepEqual(discoverSimPids(dir), [], 'identity is unreadable: no proven owner');
    assert.equal(stopSim({ pid: child.pid, dir }), false, 'an unreadable live owner is not declared stopped');
    assert.equal(stateDirExists(dir), true, 'the state dir is kept');
    assert.deepEqual(await signalsSeen(), [], 'the unreadable process received no signal (neither catchable nor SIGKILL)');
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
  assert.equal(stopSim({ pid: child.pid, dir }), true, 'after the owner is gone the stop is proven');
  assert.equal(stateDirExists(dir), false);
});

// R2-02: تغيّرُ الهويّةِ بينَ SIGTERM والتصعيدِ (إعادةُ استخدامِ PID لعمليّةٍ أخرى) — لا يصلُ SIGKILLُ
// إلى الهويّةِ البديلةِ، وتُعادُ false بصدقٍ ويبقى التنظيفُ بيدِ المتصلِ.
simTest('R2-02: تغيّرُ الهويّةِ عندَ التصعيدِ يمنعُ SIGKILL ويُعيدُ فشلًا صادقًا', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl416-r202-'));
  // محاكٍ زائفٌ يتجاهلُ SIGTERM (كما قد يفعلُ محاكٍ معلّقٌ) ويمتلكُ مسارَ الحالةِ في وسائطِهِ: ملفُّ
  // سكربتٍ مؤقتٌ (وسائطُ node بعدَ -e تُفسَّرُ كخياراتِ node لا كوسائطِ السكربتِ — قيدٌ مُقاسٌ):
  const fakeScript = join(dir, 'fake-swtpm.js');
  const readyMarker = join(dir, 'term-handler-ready');
  writeFileSync(
    fakeScript,
    `process.on("SIGTERM", () => {}); require('node:fs').writeFileSync(${JSON.stringify(readyMarker)}, '1');` +
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);',
  );
  // الحمايةُ تغطّي **جسمَ الاختبارِ كلَّهُ بعدَ الإطلاقِ** (اكتشافًا وتأكيداتٍ — جولتا 3 و4): فشلُ أيِّ
  // تأكيدٍ — بما فيها تأكيدا الاكتشافِ قبلَ try سابقًا — لا يتجاوزُ التنظيفَ، والتنظيفُ يعيدُ الاكتشافَ
  // بنفسِهِ فلا يعتمدُ على متغيّرٍ قد يبقى null.
  try {
    spawn(
      'bash',
      ['-c', `exec -a swtpm ${process.execPath} ${fakeScript} --tpmstate dir=${dir} x &`],
      { stdio: 'ignore' },
    );
    // الوسمُ بـ & يجعلُ الوالدَ (bash) يخرجُ سريعًا فيُودَعُ المحاكيُّ الزائفُ لعملِ init (ppid=1)
    // فيُلقَّ عندَ موتِهِ — تمامًا كسلوكِ swtpm-daemon الحقيقيّ — ويتحقّقُ زوالُهُ بـ ESRCH دونَ توسيعِ
    // معيارِ الموتِ (حسمُ المراجعةِ 3): لا يُدّعى موتُ زومبيٍّ لم يُلقَّ بعدُ.
    // انتظارُ ظهورِ الوسائطِ في /proc وانتظارِ جاهزيّةِ معالجِ SIGTERM (سباقٌ مُقاسٌ: الاكتشافُ قد يسبقُ
    // تسجيلَ المعالجِ فيُميتُ الإشارةُ الأولى العمليةَ البريئةَ عن سباقٍ لا عن قصدٍ):
    let fakePid = null;
    for (let i = 0; i < 250; i++) {
      const found = discoverSimPids(dir);
      if (found.length === 1) {
        fakePid = found[0];
        if (existsSync(readyMarker)) break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(fakePid !== null, 'fake swtpm must be discoverable by its state dir');
    assert.ok(existsSync(readyMarker), 'fake swtpm must have its SIGTERM handler armed before the kill test');
    // القراءةُ الأولى (قبلَ SIGTERM) سليمةٌ؛ وعندَ التصعيدِ تغيّرَتِ الهويّةُ (رقمٌ أُعيدَ استخدامُهُ):
    let readCount = 0;
    const statefulRead = (_pid) => {
      readCount++;
      if (readCount === 1) return ['swtpm', '--tpmstate', `dir=${dir}`];
      return ['bash', '-lc', 'reused-pid-innocent']; // الهويّةُ البديلةُ عندَ التصعيدِ
    };
    const r = killSim(fakePid, { dir, graceMs: 60, readCmdline: statefulRead });
    assert.equal(r, false, 'escalation must be refused when identity changed');
    assert.ok(readCount >= 2, 'identity must be re-proven at escalation');
    // الهويّةُ البديلةُ لم تُقتَلْ — العمليّةُ ما زالت حيّةً (SIGKILL لم يُرسَلْ):
    assert.ok(!pidProvenDead(fakePid), 'the identity-changed process must not have been SIGKILLed');
    // وبالقارئِ الحقيقيّ: الهويّةُ ما زالت مطابقةً فيقتلهُ SIGKILLُ بعدَ إعادةِ إثباتِها — المسارُ السليمُ:
    assert.equal(killSim(fakePid, { dir, graceMs: 60 }), true);
    assert.ok(pidProvenDead(fakePid), 'the fake simulator must be dead after honest escalation');
  } finally {
    // الإيقافُ أولًا ثمّ الحذفُ — ولا يُحذَفُ المجلّدُ إلّا بعدَ إثباتِ زوالِ كلِّ عمليّةٍ تملكُهُ. والاكتشافُ
    // يُعادُ هنا بنفسِهِ فلا يتيمَ حتى لو فشلَ تأكيدُ الاكتشافِ أعلاهُ (جولتا 3 و4).
    let allStopped = true;
    for (const pid of discoverSimPids(dir)) {
      try {
        allStopped = killSim(pid, { dir, graceMs: 60 }) && allStopped;
      } catch {
        /* زالت سلفًا */
      }
    }
    try {
      if (allStopped && discoverSimPids(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* أفضلُ جهدٍ */
    }
  }
});

// NV3: الحاجزُ المتكرّرُ داخلَ PickVacantHandle — فهرسٌ يظهرُ بعدَ اجتيازِ حاجزِ ما بعدِ الأساسِ
// (الجردُ الثالثُ هو جردُ PickVacantHandle نفسِهِ) يُوقفُ البروفةَ قبلَ أيِّ تعريفٍ.
simPwshTest('NV3: فهرسٌ يظهرُ بعدَ اجتيازِ الحاجزِ الأولِ يُوقفُ البروفةَ عندَ حاجزِ التعريفِ المتكرّرِ', () => {
  withSim((s) => {
    const o = fault(s, 'nv-appear-late');
    const r = o.report;
    assert.equal(r.status, 'FAILED_CLOSED');
    assert.match(r.failure, /^NV_INDEX_UNATTRIBUTABLE_OWNER_REVIEW_REQUIRED/);
    assert.ok(
      !r.steps.some((x) => STATE_CHANGING.has(x.commandCode)),
      'no state-changing command before the named failure',
    );
    // WL-656 (LIVE-49): النصُّ لا يدّعي إرسالًا لم يقع — كانَ يقولُ «already sent» والقائمةُ فارغة.
    assert.doesNotMatch(r.failure, /already sent/, 'must not claim a send that did not happen');
    assert.match(r.failure, /; no state-changing command was sent in this run/);
    const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
    assert.ok(nvAfter.includes('0x01807777'), 'third-party index must survive untouched');
    assert.match(r.facts['nvOwnershipGuard.unresolvedIndices'] || '', /0x01807777/i);
  });
});

// الإيقافُ النهائيُّ للمحاكي المشتركِ ليسَ من هذا الملفِ: كلُّ اختبارٍ يملكُ محاكيَه وينهيه في finally.

// ── جولةُ المراجعةِ الخامسةِ ──

// CHANNEL: شاهدُ القناةِ على killSim نفسِهِ — الإشارتانِ (SIGTERM ثمّ التصعيدُ SIGKILL) تمرّانِ عبرَ
// مقبضةِ pidfd وحدَها: يُرقَّعُ process.kill فيُسمَحُ باستعلاماتِ الوجودِ (الإشارةُ 0) فقط، وأيُّ إشارةٍ
// غيرِ صفريةٍ عبرَهُ تُفشلُ الاختبارَ (قبلَ إصلاحِ عقدِ تمثيلِ الإشارةِ كانَ الاسمُ 'SIGTERM' يُفشلُ int()
// في طرفِ python فتتحوّلُ القناةُ إلى unsupported ويقعُ الرجوعُ إلى process.kill — فيفشلُ هذا الشاهدُ).
simTest('CHANNEL: إشارتا killSim (SIGTERM والتصعيد) عبرَ pidfd وحدَها — لا process.kill غيرَ صفريٍ', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl416-channel-'));
  const fakeScript = join(dir, 'fake-swtpm.js');
  const readyMarker = join(dir, 'term-handler-ready');
  const termReceived = join(dir, 'term-received');
  writeFileSync(
    fakeScript,
    `process.on("SIGTERM", () => { require('node:fs').writeFileSync(${JSON.stringify(termReceived)}, '1'); });` +
      `require('node:fs').writeFileSync(${JSON.stringify(readyMarker)}, '1');` +
      `setTimeout(() => {}, 60000);`,
  );
  const origKill = process.kill.bind(process);
  let nonzeroKillCalls = 0;
  try {
    spawn(
      'bash',
      ['-c', `exec -a swtpm ${process.execPath} ${fakeScript} --tpmstate dir=${dir} x &`],
      { stdio: 'ignore' },
    );
    let fakePid = null;
    for (let i = 0; i < 250; i++) {
      const found = discoverSimPids(dir);
      if (found.length === 1) {
        fakePid = found[0];
        if (existsSync(readyMarker)) break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(fakePid !== null, 'fake swtpm must be discoverable by its state dir');
    assert.ok(existsSync(readyMarker), 'fake swtpm must have its SIGTERM handler armed');
    // الرقعةُ: استعلامُ الوجودِ (0) يمرُّ؛ أيُّ إشارةٍ غيرِ صفريةٍ عبرَ process.kill تُسجَّلُ وتُرمي —
    // فلو رجعَ killSim إلى الرقمِ البحتِ لَفَشَلَ (لا true ولا إيقافٌ مُثبَتٌ).
    process.kill = (pid, sig) => {
      const s = typeof sig === 'number' ? sig : ({ SIGTERM: 15, SIGKILL: 9, SIGINT: 2 }[sig] ?? -1);
      if (s !== 0) {
        nonzeroKillCalls++;
        throw new Error(`WITNESS: nonzero process.kill attempted (${sig})`);
      }
      return origKill(pid, sig);
    };
    // الهويّةُ لا تتغيّرُ: SIGTERM يُتجاهَلُ (معالجٌ مسلّحٌ) فينتظرُ killSim ثمّ يُصعّدُ SIGKILL عبرَ
    // المقبضةِ — المسارُ الكاملُ بالإشارتَينِ داخلَ pidfd.
    const r = killSim(fakePid, { dir, graceMs: 300 });
    assert.equal(r, true, 'killSim must stop the simulator through the pidfd channel alone');
    assert.ok(
      existsSync(termReceived),
      'the fake must PROVE it received SIGTERM while alive (handler writes the witness) — a wrong signal number (e.g. SIGKILL) would kill it without ever running the handler',
    );
    assert.equal(nonzeroKillCalls, 0, 'no nonzero process.kill may be used by killSim');
    assert.ok(pidProvenDead(fakePid), 'the fake simulator must be provably dead (ESRCH only)');
  } finally {
    process.kill = origKill; // تُعادُ الرقعةُ مهما حدثَ — لا تتسرّبُ إلى اختبارٍ آخرَ
    let allStopped = true;
    for (const pid of discoverSimPids(dir)) {
      try {
        allStopped = killSim(pid, { dir, graceMs: 60 }) && allStopped;
      } catch {
        /* زالت سلفًا */
      }
    }
    try {
      if (allStopped && discoverSimPids(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* أفضلُ جهدٍ */
    }
  }
});

// CHANNEL2: الحالةُ المستجيبةُ — SIGTERM وحدها تُنهي المحاكيَ (معالجُهُ يكتبُ شاهدَ استلامٍ ثمّ
// يخرجُ نظيفًا) فلا تصعيدَ أصلًا: killSim يعودُ true داخلَ المهلةِ الكريمةِ، وشاهدُ الاستلامِ يُثبِتُ
// أنّ الإشارةَ كانت 15 فعلًا (معالجُ الزائفِ لا يعملُ بغيرِها) — فلو تُرجمتْ إلى 9 لماتَ بلا معالجٍ
// ولا شاهدِ استلامٍ وفشلَ الاختبارُ. الرقعةُ على process.kill باقيةٌ: لا إشارةَ غيرَ صفريةٍ إطلاقًا.
simTest('CHANNEL2: SIGTERM وحدها تُنهي المحاكيَ المستجيبَ — لا تصعيدَ ولا process.kill غيرَ صفريٍ', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl416-channel2-'));
  const fakeScript = join(dir, 'fake-swtpm.js');
  const readyMarker = join(dir, 'term-handler-ready');
  const termReceived = join(dir, 'term-received');
  writeFileSync(
    fakeScript,
    `process.on("SIGTERM", () => { require('node:fs').writeFileSync(${JSON.stringify(termReceived)}, '1'); process.exit(0); });` +
      `require('node:fs').writeFileSync(${JSON.stringify(readyMarker)}, '1');` +
      `setTimeout(() => {}, 60000);`,
  );
  const origKill = process.kill.bind(process);
  let nonzeroKillCalls = 0;
  try {
    spawn(
      'bash',
      ['-c', `exec -a swtpm ${process.execPath} ${fakeScript} --tpmstate dir=${dir} x &`],
      { stdio: 'ignore' },
    );
    let fakePid = null;
    for (let i = 0; i < 250; i++) {
      const found = discoverSimPids(dir);
      if (found.length === 1) {
        fakePid = found[0];
        if (existsSync(readyMarker)) break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(fakePid !== null, 'fake swtpm must be discoverable by its state dir');
    assert.ok(existsSync(readyMarker), 'fake swtpm must have its SIGTERM handler armed');
    process.kill = (pid, sig) => {
      const s = typeof sig === 'number' ? sig : ({ SIGTERM: 15, SIGKILL: 9, SIGINT: 2 }[sig] ?? -1);
      if (s !== 0) {
        nonzeroKillCalls++;
        throw new Error(`WITNESS: nonzero process.kill attempted (${sig})`);
      }
      return origKill(pid, sig);
    };
    // مهلةٌ كريمةٌ: المستجيبُ يموتُ من SIGTERM وحدها داخلَها — عودةُ true قبلَ التصعيدِ أصلًا.
    const r = killSim(fakePid, { dir, graceMs: 5000 });
    assert.equal(r, true, 'killSim must stop a SIGTERM-responsive simulator via SIGTERM alone');
    assert.ok(
      existsSync(termReceived),
      'the responsive fake must PROVE it received SIGTERM (handler ran and wrote the witness) — a wrong signal would kill it without the handler',
    );
    assert.equal(nonzeroKillCalls, 0, 'no nonzero process.kill may be used by killSim');
    assert.ok(pidProvenDead(fakePid), 'the fake simulator must be provably dead (ESRCH only)');
  } finally {
    process.kill = origKill;
    let allStopped = true;
    for (const pid of discoverSimPids(dir)) {
      try {
        allStopped = killSim(pid, { dir, graceMs: 60 }) && allStopped;
      } catch {
        /* زالت سلفًا */
      }
    }
    try {
      if (allStopped && discoverSimPids(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* أفضلُ جهدٍ */
    }
  }
});

// ZOMBIE: زومبيُّ خرجَ ولم يُلقَّ أثرُهُ، وملفُّ PID مفقودٌ، ورقمُها محفوظٌ لدى الشاهدِ — تخطّيها في
// المسحِ لا يجوزُ أن يُنتجَ stopped=true: ESRCH وحدها دليلُ الزوالِ، والزومبيُّ ليست ESRCH (جولةُ 5).
// الوالدُ الحارسُ (python) لا يُلقّيها عمدًا فتبقى زومبيًّا قابلةً للقياسِ حتى نهايةِ الشاهدِ.
simTest('ZOMBIE: زومبيٌّ بلا ملفِ PID لا يُعلَنُ معها توقّفٌ — الحالةُ غيرُ محسومةٍ', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl416-zomb-'));
  const fakeScript = join(dir, 'fake-swtpm.js');
  const childPidFile = join(dir, 'guardian-child.pid');
  writeFileSync(fakeScript, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);');
  // الوالدُ الحارسُ (python) يُطلقُ الابنَ الزائفَ ويكتبُ رقمَهُ في ملفٍّ فورَ الولادةِ ثمّ ينامُ —
  // لا يُلقّيه عمدًا فتبقى زومبيًّا قابلةً للقياسِ، ورقمُهُ لا يضيعُ منّا ولو أخفقَ الاكتشافُ.
  // الإطلاقُ نفسُهُ داخلَ الحمايةِ (جولةُ 7): فشلُ الإطلاقِ يُسجَّلُ خطأً للجسمِ ولا يُتجاوَزُ
  // التنظيفُ أبدًا — فلا يتيمَ من مسارِ الإخفاقِ.
  let parent = null;
  let zombiePid = null;
  let bodyError = null;
  const cleanupFailures = [];
  try {
    parent = spawn(
      'python3',
      [
        '-c',
        'import subprocess, time\n' +
          `p = subprocess.Popen(['swtpm', ${JSON.stringify(fakeScript)}, '--tpmstate', 'dir=' + ${JSON.stringify(dir)}], executable=${JSON.stringify(process.execPath)})\n` +
          `open(${JSON.stringify(childPidFile)}, 'w').write(str(p.pid))\n` +
          'time.sleep(120)',
      ],
      { stdio: 'ignore' },
    );
    // العمليّةُ حيّةٌ وتُكتشَفُ بهويّتِها (swtpm يملكُ مسارَ الحالةِ) ثمّ تُقتَلُ من الشاهدِ نفسِهِ —
    // فتبقى زومبيًّا بلا مُلقّي (الوالدُ الحارسُ لا ينتظرُها) وملفُّ PID لا وجودَ لهُ أصلًا.
    for (let i = 0; i < 250; i++) {
      const found = discoverSimPids(dir);
      if (found.length === 1) {
        zombiePid = found[0];
        break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(zombiePid !== null, 'fake swtpm must be discoverable before it becomes a zombie');
    // اتساقُ الإسنادِ: رقمُ الابنِ المسجَّلُ لدى الحارسِ فورَ ولادتِهِ هو نفسُهُ المكتشَفُ من الوسائطِ —
    // ورقمٌ صحيحٌ أكبرُ من 1 حصرًا (قراءةُ ملفٍّ فارغٍ تُعطي 0 — لا يُقبلُ رقمٌ غيرُ صالحٍ إسنادًا).
    let guardianRecorded = null;
    for (let i = 0; i < 250; i++) {
      try {
        guardianRecorded = Number(readFileSync(childPidFile, 'utf8').trim());
        if (Number.isInteger(guardianRecorded) && guardianRecorded > 1) break;
        guardianRecorded = null;
      } catch {
        /* لم يُكتَبْ بعدُ */
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(
      guardianRecorded !== null,
      'guardian must record a valid child pid (> 1) at birth (attribution survives discovery failure)',
    );
    assert.equal(
      guardianRecorded,
      zombiePid,
      'guardian-recorded child pid must equal the discovered fake swtpm pid',
    );
    process.kill(zombiePid, 'SIGKILL'); // الشاهدُ يقتلُها بنفسِهِ — الإسنادُ عندَ الموتِ يضيعُ (لا سطرَ أوامرَ)
    let becameZombie = false;
    for (let i = 0; i < 250; i++) {
      try {
        const stat = readFileSync(`/proc/${zombiePid}/stat`, 'utf8');
        const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
        if (state === 'Z') {
          becameZombie = true;
          break;
        }
      } catch {
        break; // زالت كليًا — لا زومبيَ (فشلُ إعدادِ الشاهدِ)
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(becameZombie, 'the killed fake must remain a zombie (guardian parent does not reap)');
    // ملفُّ PID مفقودٌ (لا يُكتبُ أصلًا) والرقمُ محفوظٌ لدى الشاهدِ: قرارُ الإيقافِ من المسحِ وحدَهُ.
    const r = terminateAttempt({ pidFile: join(dir, 'swtpm.pid'), dir });
    assert.equal(r.stopped, false, 'a lingering zombie must never allow stopped=true (ESRCH only)');
    assert.equal(r.identityUnknown, true, 'the unattributable zombie must keep the state undecided');
  } catch (e) {
    bodyError = e;
    throw e;
  } finally {
    // التنظيفُ المُثبَتُ لا الافترائيُّ (جولتا 6 و7): مساراتٌ مستقلةٌ — فشلُ مسارٍ لا يُعطّلُ
    // المساراتِ الأخرى؛ تُجمعُ الأخطاءُ كلُّها ولا يُختصرُ المسارُ عندَ أولِّ رميةٍ. رقمُ الابنِ
    // يُحصَّلُ ويُتحقَّقُ (عددٌ صحيحٌ > 1 — قراءةُ ملفٍّ فارغٍ تُعطي 0) قبلَ أيِّ إشارةٍ للحارسِ.
    let childPid = null;
    if (Number.isInteger(zombiePid) && zombiePid > 1) childPid = zombiePid;
    // انتظارٌ محدودٌ غيرُ حاجبٍ لسجلٍّ صالحٍ للابنِ قبلَ أيِّ إشارةٍ للحارسِ (جولةُ 8):
    // القراءةُ الواحدةُ تتركُ نافذةً يُقتَلُ فيها الحارسُ قبلَ نشرِ رقمِ الابنِ فيضيعَ
    // إسنادُهُ — والاكتشافُ قد يرمي بينَ إطلاقِ الابنِ وكتابةِ رقمِهِ. الحارسُ ينشرُ الرقمَ
    // فورَ الولادةِ فعادةً يعودُ الانتظارُ فورًا؛ وإن انقضى الحدُّ (5 ثوانٍ) بلا سجلٍّ صالحٍ
    // فالإسنادُ متعذِّرٌ: يُعلَنُ الفشلُ ويُحفَظُ المجلّدُ — لا تنظيفَ بلا برهانٍ.
    if (childPid === null) {
      const deadline = Date.now() + 5000;
      while (childPid === null && Date.now() < deadline) {
        try {
          const recorded = Number(readFileSync(childPidFile, 'utf8').trim());
          if (Number.isInteger(recorded) && recorded > 1) childPid = recorded;
        } catch {
          /* لا ملفَ بعدُ */
        }
        if (childPid === null) await new Promise((r) => setTimeout(r, 20));
      }
    }
    // (1) الحارسُ — مسارٌ مستقلٌّ: فشلُهُ لا يمنعُ تنظيفَ الابنِ. بوابةٌ صريحةٌ (جولةُ 9):
    // لا تُنهى الحارسَ إلا بإسنادٍ مُثبَتٍ للابنِ (childPid صالحٌ) — انقضاءُ الانتظارِ ليسَ
    // تحققًا للشرطِ: قتلُ الحارسِ بلا إسنادٍ يتيمُ الابنَ ويُضيعُهُ للأبدِ. عندَ تعذُّرِ الإسنادِ:
    // رفضٌ معلَنٌ لإنهاءِ الحارسِ وفشلٌ معلَنٌ ومجلّدٌ محفوظٌ — لا إشارةَ غيرَ مشروطةٍ أبدًا.
    if (parent !== null) {
      const guardianPid = parent.pid;
      if (!pidProvenDead(guardianPid)) {
        if (childPid === null) {
          // تحريرُ مقبضةِ الحارسِ الحيِّ (unref): الرفضُ لا يجوزُ أن يُعلّقَ حلقةَ أحداثِ
          // المشغّلِ حتى موتِهِ الطبيعيِّ — الاختبارُ يُبلّغُ الفشلَ برقمِهِ ويخرجُ،
          // والتنظيفُ المُسنَدُ يتمُّ بعدَ توفرِ الإسنادِ (السجلُ يُنشرُ بعدَ تأخيرِهِ).
          parent.unref();
          cleanupFailures.push(
            `guardian termination REFUSED: child pid unprovable — killing the guardian now would orphan the child and lose its attribution forever (pid ${guardianPid})`,
          );
        } else {
          try {
            let guardianOurs = false;
            try {
              guardianOurs = readFileSync(`/proc/${guardianPid}/cmdline`, 'utf8').includes(childPidFile);
            } catch {
              /* زال سلفًا */
            }
            if (!guardianOurs) {
              cleanupFailures.push(`guardian identity not provable before signalling (pid ${guardianPid})`);
            } else {
              // الحصادُ الفعليُّ للوالدِ: حدثُ exit يُطلقُهُ libuv بعدَ waitpid — انتظارٌ يُديرُ حلقةَ
              // الأحداثِ (الإشارةُ المتزامنةُ الحاجبةُ تُؤجّلُ الحصادَ فلا يُثبَتُ الزوالُ أبدًا).
              const exited = new Promise((resolve) => {
                parent.once('exit', resolve);
              });
              process.kill(guardianPid, 'SIGKILL');
              await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
            }
          } catch (e) {
            cleanupFailures.push(`guardian cleanup threw: ${e && e.message}`);
          }
          if (!pidProvenDead(guardianPid)) {
            try {
              for (let i = 0; i < 250; i++) {
                if (pidProvenDead(guardianPid)) break;
                await new Promise((r) => setTimeout(r, 20));
              }
            } catch (e) {
              cleanupFailures.push(`guardian wait threw: ${e && e.message}`);
            }
            if (!pidProvenDead(guardianPid))
              cleanupFailures.push(`guardian not provably dead after SIGKILL (pid ${guardianPid})`);
          }
        }
      }
    }
    // (2) الابنُ — مسارٌ مستقلٌّ لا يُعطَّلُ بفشلِ مسارِ الحارسِ (جولةُ 7): حيٌّ ⇒ يُنهى عبرَ
    // القناةِ بهويّتِهِ؛ زومبي ⇒ init يُلقّيهِ بعدَ موتِ والدِهِ.
    if (childPid === null) {
      if (parent !== null)
        cleanupFailures.push('child pid unprovable (no discovery, no valid guardian record)');
    } else if (!pidProvenDead(childPid)) {
      try {
        let st = null;
        try {
          const s = readFileSync(`/proc/${childPid}/stat`, 'utf8');
          const cl = s.lastIndexOf(')');
          if (cl >= 0) st = s.slice(cl + 2).split(' ')[0];
        } catch {
          /* زالت */
        }
        if (st !== 'Z') {
          if (!killSim(childPid, { dir, graceMs: 500 }))
            cleanupFailures.push(`child not stopped via the channel (pid ${childPid})`);
        }
        for (let i = 0; i < 250; i++) {
          if (pidProvenDead(childPid)) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        if (!pidProvenDead(childPid))
          cleanupFailures.push(`child not provably dead (pid ${childPid})`);
      } catch (e) {
        cleanupFailures.push(`child cleanup threw: ${e && e.message}`);
      }
    }
    // (3) بقايا المسارِ: نتائجٌ في الاكتشافِ بعدَ التنظيفِ ⇒ فشلُ تنظيفٍ صريحٌ معلَنٌ يُفشِلُ
    // الاختبارَ — لا مجردَ منعِ الحذفِ (جولةُ 7).
    let remaining = [];
    try {
      remaining = discoverSimPids(dir);
    } catch (e) {
      cleanupFailures.push(`final scan threw: ${e && e.message}`);
    }
    if (remaining.length > 0)
      cleanupFailures.push(`processes still own the state dir after cleanup: ${remaining.join(',')}`);
    // الحذفُ لا يقعُ إلّا ببرهانٍ كاملٍ: لا فشلَ تنظيفٍ ولا عمليّةَ تملكُ المسارَ بعدَ التنظيفِ.
    if (cleanupFailures.length === 0 && remaining.length === 0) {
      rmSync(dir, { recursive: true, force: true });
    }
    // فشلُ التنظيفِ مع فشلِ الجسمِ: يُسجَّلُ صراحةً في الخرجِ (الاختبارُ فاشلٌ أصلًا
    // باستثناءِ الجسمِ فلا يُحجبُ)؛ ومع نجاحِ الجسمِ يُفشِلُ التنظيفُ الاختبارَ صراحةً بعدَ finally.
    if (cleanupFailures.length > 0 && bodyError !== null) {
      console.error(`ZOMBIE cleanup also failed — state dir preserved: ${dir} — ${cleanupFailures.join(' | ')}`);
    }
  }
  if (cleanupFailures.length > 0) {
    throw new Error(
      `ZOMBIE cleanup failed — state dir preserved: ${dir} — ${cleanupFailures.join(' | ')}`,
    );
  }
});


// خاتمةُ الملفِ: كلُّ اختبارٍ يُنهي محاكيَه في finally — لا يتامى.

// ── WL-418: ملاحظتا المراجعةِ المستقلّةِ على a3f1505d (أُعيدَ إنتاجُهما قبلَ الإصلاحِ؛ الأدلّةُ في
// docs/external-review/reports/adr0007-ceremony-wl416-closure/) ──

// NV4/NV5 (WL418-gpt_6_1_sol-01): فهرسٌ غيرُ منسوبٍ يظهرُ بعدَ أمرٍ مُغيِّرٍ ناجحٍ ⇒ حاجزُ بوابةِ الإرسالِ يوقفُ
// الأمرَ المُغيِّرَ التاليَ (لا الجردَ النهائيَّ وحدَه)، والنصُّ لا يدّعي «قبلَ أيِّ أمرٍ مُغيِّرٍ»، والفهرسُ باقٍ.
// المسموحُ بعدَ الظهورِ تحريرُ ما ثبتت ملكيّتُه لهذا التشغيلِ وحدَه (FlushContext وNV_UndefineSpace).
for (const [id, mode, haltedCc, haltedName] of [
  ['NV4', 'nv-appear-after-define', '0x00000134', /before the next state-changing command \(s1\.probe:NV_Increment#1\)/],
  ['NV5', 'nv-appear-after-primary', '0x00000153', /before the next state-changing command \(s2:Create\(service-key,ECDSA-P256\)\)/],
]) {
  simPwshTest(`${id}: فهرسٌ يظهرُ بعدَ أمرٍ مُغيِّرٍ ناجحٍ (${mode}) يوقفُ الأمرَ المُغيِّرَ التاليَ ولا يُحذَف`, () => {
    withSim((s) => {
      const o = fault(s, mode);
      const r = o.report;
      assert.equal(r.status, 'FAILED_CLOSED');
      assert.match(r.failure, /^NV_INDEX_UNATTRIBUTABLE_OWNER_REVIEW_REQUIRED/);
      assert.match(r.failure, haltedName, 'the halt names the command it stopped: ' + (r.failure || '').slice(0, 400));
      assert.doesNotMatch(r.failure, /halted before any state-changing command/, 'must not claim nothing was sent');
      // WL-656 (LIVE-49): العددُ المذكورُ في النصِّ هو عددُ الأوامرِ المغيِّرةِ المرسَلةِ قبلَ الإيقافِ فعلًا.
      const sentBefore = r.steps.filter(
        (x) => x.stage !== 'cleanup' && x.stage !== 'post-run' && STATE_CHANGING.has(x.commandCode),
      ).length;
      assert.ok(sentBefore > 0, 'a state-changing command precedes the halt in ' + mode);
      const claimed = /; (\d+) state-changing command\(s\) were already sent in this run/.exec(r.failure || '');
      assert.ok(claimed, 'the halt states how many state-changing commands were sent: ' + (r.failure || '').slice(0, 400));
      assert.equal(Number(claimed[1]), sentBefore, 'the stated count is the measured count');
      assert.ok(!r.steps.some((x) => x.commandCode === haltedCc), 'the next state-changing command is not sent');
      const allowedAfter = new Set(['0x00000165', '0x00000122']); // تحريرُ مواردِ هذا التشغيلِ المثبتةِ وحدَها
      const mutatingAfter = r.steps
        .filter((x) => x.stage === 'cleanup' || x.stage === 'post-run')
        .filter((x) => STATE_CHANGING.has(x.commandCode) && !allowedAfter.has(x.commandCode));
      assert.deepEqual(mutatingAfter, [], 'only proven-own releases after the halt');
      const nvAfter = list(o.nvAfter).map((h) => h.toLowerCase());
      assert.ok(nvAfter.includes('0x01807777'), 'the late third-party index must survive untouched');
      assert.match(r.facts['nvOwnershipGuard.unresolvedIndices'] || '', /0x01807777/i);
    });
  });
}

// WL-421 (WL420-gpt_6_1_sol-02): حارسُ تنظيفٍ لاختباراتِ الرجوعِ. كلُّ مسارِ حالةٍ يُسجَّلُ فورَ معرفتِه، وبعدَ
// الجسمِ — نجحَ أو رمى — يُنهى كلُّ مالكٍ مثبَتِ الهويّةِ (killSim: هويّةٌ قبلَ الإشارة) ويُحذفُ المجلّدُ إن خلا.
// خطأُ الجسمِ الأصليُّ يُعادُ رميُه (مع ذكرِ أيِّ يتيمٍ تعذّرَ إنهاؤه)، وعندَ نجاحِه يُشترطُ ألّا يبقى يتيم.
// WL-656 (LIVE-48 — WL422-gpt_6_1_sol-01): كانَ rmSync خارجَ أيِّ التقاطٍ، فخطأُ تنظيفٍ (EACCES حقيقيّ) يحلُّ محلَّ خطأِ
// الجسم. الآنَ كلُّ عمليّةِ تنظيفٍ تُلتقَطُ ويستمرُّ تنظيفُ الباقي، ويبقى خطأُ الجسمِ هو المرميَّ وأخطاءُ التنظيفِ مُرفَقةٌ به
// (‏cleanupErrors والرسالة)؛ وبلا خطأِ جسمٍ يُرمى خطأُ التنظيفِ نفسُه (AggregateError) فلا ينجحُ اختبارٌ لم يُنظِّف.
function cleanupOwned(dir, errors) {
  if (!dir) return []; // لا يُشترَطُ بقاءُ المجلّد: تنفيذٌ معيبٌ قد يحذفُه ومالكُه حيٌّ — الاكتشافُ بسطرِ الأوامر
  for (const p of discoverSimPids(dir)) {
    try {
      killSim(p, { dir });
    } catch (e) {
      errors.push(e);
    }
  }
  const left = discoverSimPids(dir);
  if (left.length === 0) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      errors.push(e);
    }
  }
  return left;
}
function withCleanupGuard(body) {
  const dirs = new Set();
  let err = null;
  try {
    body((d) => {
      if (d) dirs.add(d);
      return d;
    });
  } catch (e) {
    err = e;
  }
  const cleanupErrors = [];
  const leftovers = [...dirs].flatMap((d) => cleanupOwned(d, cleanupErrors));
  if (err) {
    if (leftovers.length > 0) err.message += ' | orphan swtpm left after cleanup: ' + JSON.stringify(leftovers);
    if (cleanupErrors.length > 0) {
      err.message += ' | cleanup errors: ' + cleanupErrors.map((e) => `${e.code ?? e.name}: ${e.message}`).join('; ');
      err.cleanupErrors = cleanupErrors;
    }
    throw err;
  }
  if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'cleanup failed after a passing body');
  assert.deepEqual(leftovers, [], 'no orphan swtpm after the test');
  for (const d of dirs) assert.deepEqual(discoverSimPids(d), [], 'no live owner of ' + d);
}

// L10 (WL-656، LIVE-48): EACCES حقيقيٌّ في التنظيف (‏مجلّدٌ فرعيٌّ 0500 فيه ملفّ، لغيرِ root) — الملتقَطُ خطأُ الجسمِ
// الأصليّ وخطأُ التنظيفِ مُرفَقٌ به، والمحاكي أُنهيَ فلا يتيم. كانَ يُرمى EACCES بدلَ خطأِ الجسم (‏caughtOriginal=false).
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
// ‏`WL-662` البند 2: كانَ L10 **يُتخطّى** تحتَ root (‏root تتجاوزُ أذوناتِ المجلّد) فتُشغَّلُ الحزمةُ خضراءَ بلا هذا التوكيد.
// الآن تحتَ root يُعادُ تشغيلُ **الاختبارِ نفسِه** بهويّةٍ غيرِ مميَّزة (‏`setpriv` إلى مالكِ الشجرة، أو nobody) حيثُ EACCES حقيقيّ، ويُشترَطُ
// أن يمرَّ فيه مرّةً بلا تخطٍّ ولا رسوب. تعذُّرُ خفضِ الصلاحيّاتِ رسوبٌ لا تخطٍّ.
function l10Body() {
    const s = startSim();
    const locked = join(s.dir, 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, 'f'), 'x');
    chmodSync(locked, 0o500);
    let caught = null;
    let liveAfterGuard;
    try {
      withCleanupGuard((track) => {
        track(s.dir);
        throw new Error('BODY-ORIGINAL');
      });
    } catch (e) {
      caught = e;
    } finally {
      liveAfterGuard = discoverSimPids(s.dir);
      chmodSync(locked, 0o700);
      for (const p of discoverSimPids(s.dir)) killSim(p, { dir: s.dir });
      rmSync(s.dir, { recursive: true, force: true });
    }
    assert.ok(caught, 'the guard must rethrow');
    assert.match(caught.message, /^BODY-ORIGINAL/, 'the caught error is the body error: ' + caught.message);
    assert.ok(Array.isArray(caught.cleanupErrors) && caught.cleanupErrors.some((e) => e.code === 'EACCES'), caught.message);
    assert.match(caught.message, /cleanup errors: EACCES/);
    assert.doesNotMatch(caught.message, /orphan swtpm/, 'the owned simulator was terminated before the failed removal');
    assert.deepEqual(liveAfterGuard, [], 'no live swtpm owns the state dir after the guard');
    assert.equal(stateDirExists(s.dir), false);
}
test(
  'L10: خطأُ تنظيفٍ حقيقيٌّ (EACCES) لا يحجبُ خطأَ الجسمِ الأصليّ ولا يتركُ يتيماً',
  { skip: !sim ? 'swtpm/XUUX_TPM_SIM unavailable' : false },
  () => {
    if (!isRoot) return l10Body();
    // ‏مالكُ ملفِّ الاختبارِ (‏غيرُ root يقرأُ الشجرةَ؛ ومالكُ المجلّدِ لا يتجاوزُ 0500 فـEACCES حقيقيّ) — وإلّا nobody.
    const st = statSync(fileURLToPath(import.meta.url));
    const [uid, gid] = st.uid === 0 ? [65534, 65534] : [st.uid, st.gid];
    const r = spawnSync(
      'setpriv',
      [
        `--reuid=${uid}`,
        `--regid=${gid}`,
        '--clear-groups',
        process.execPath,
        '--test',
        '--test-reporter=tap',
        '--test-name-pattern=^L10:',
        fileURLToPath(import.meta.url),
      ],
      {
        encoding: 'utf8',
        // ‏‏`NODE_TEST_CONTEXT` الموروثُ يجعلُ node يرفضُ التشغيلَ المتداخل («run() is being called recursively») — يُنزَع.
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), HOME: tmpdir() },
        timeout: 90_000,
      },
    );
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    assert.equal(r.error, undefined, `setpriv تعذّر: ${r.error?.message}`);
    assert.equal(r.status, 0, 'L10 بهويّةٍ غيرِ مميَّزةٍ رسبَ أو تعذّر:\n' + out);
    assert.match(out, /^# pass 1$/m, out);
    // ‏البقيّةُ «تُتخطّى» لعدمِ مطابقةِ النمط؛ أمّا L10 نفسُه فـ`ok` بلا `# SKIP`.
    const l10 = out.split('\n').filter((l) => /^(not )?ok \d+ - L10:/u.test(l));
    assert.equal(l10.length, 1, out);
    assert.match(l10[0] ?? '', /^ok /u, out);
    assert.doesNotMatch(l10[0] ?? '', /# SKIP/u, out);
    assert.match(out, /^# fail 0$/m, out);
  },
);

// L7a (WL418-grok_4_7-01): ملفُّ PID يحملُ رقمًا لا يملكُ مسارَ الحالةِ بعدَ الجاهزيّةِ ⇒ لا يُسلَّمُ الرقمُ (كانَ
// يُسلَّمُ فيقيسُ stopSim عمليّةً أخرى ويحذفُ المجلّدَ ويتركُ المالكَ حيًّا) — يُعاملُ كمحاولةٍ لم تُسلَّم.
// WL-421: الجسمُ كلُّه تحتَ حارسِ التنظيفِ — مسارُ الحالةِ يُسجَّلُ عندَ الإطلاقِ فلا يتيمَ ولو سُلِّمَ المقبضُ خطأً.
simTest('L7a: رقمُ ملفِ PID لا يملكُ مسارَ الحالةِ بعدَ الجاهزيّةِ ⇒ لا تسليمَ والمالكُ الحقيقيُّ يُنهى', () => {
  withCleanupGuard((track) => {
    const abandoned = [];
    let launched = null;
    let threw = null;
    try {
      const handed = startSimShared({
        prefix: 'xuux-wl418-l7a-',
        portBase: 3520,
        label: 'WL-418/L7a',
        attempts: 1,
        readyTries: 2,
        readyDelayMs: 50,
        probe: () => true,
        afterSpawn: ({ pid, dir, pidFile }) => {
          launched = pid;
          track(dir);
          writeFileSync(pidFile, '2147483001');
        },
        onAbandon: (a) => abandoned.push(a),
      });
      track(handed && handed.dir);
    } catch (e) {
      threw = e;
    }
    assert.ok(threw, 'a pid that does not own the state dir must not be handed over');
    assert.equal(abandoned.length, 1, JSON.stringify(abandoned));
    assert.equal(abandoned[0].reason, 'pid-not-owner');
    assert.equal(abandoned[0].stopped, true, 'the real (state-dir-bound) simulator is terminated');
    assert.equal(discoverSimPids(abandoned[0].dir).length, 0, 'no orphan swtpm');
    assert.equal(stateDirExists(abandoned[0].dir), false);
    assert.ok(Number.isInteger(launched) && launched > 1);
    assert.equal(pidProvenDead(launched), true, 'the launched owner is gone');
  });
});

// L7b (WL418-grok_4_7-01): stopSim بمقبضٍ رقمُه زائلٌ والمالكُ حيٌّ ⇒ لا يُعلَنُ التوقّفُ قبلَ إنهاءِ المالكِ
// المُثبَتِ ملكُه بالمسحِ (كانَ يعيدُ true ويحذفُ المجلّدَ والمالكُ حيٌّ). WL-421: تحتَ حارسِ التنظيف.
simTest('L7b: stopSim لا يعلنُ التوقّفَ ولا يحذفُ المجلّدَ ومالكُه حيٌّ وإن زالَ الرقمُ المسلَّم', () => {
  withCleanupGuard((track) => {
    const s = startSimShared({ prefix: 'xuux-wl418-l7b-', portBase: 3540, label: 'WL-418/L7b', attempts: 1 });
    track(s.dir);
    assert.deepEqual(discoverSimPids(s.dir), [s.pid], 'startSim hands over the proven owner');
    const st = stopSim({ ...s, pid: 2147483000 });
    assert.deepEqual(discoverSimPids(s.dir), [], 'a stop claim requires the state-dir owner to be gone');
    assert.equal(st, true);
    assert.equal(stateDirExists(s.dir), false);
  });
});

// L7c (WL-421، WL420-gpt_6_1_sol-01): مالكٌ حقيقيٌّ لمسارِ الحالةِ صارَ زومبي (SIGKILL لابنٍ لم يُلقَّ بعدُ) ⇒
// stopSim برقمٍ زائلٍ لا يعلنُ التوقّفَ ولا يحذفُ المجلّد (كانَ يعيدُ true ويحذفُ والمالكُ زومبي). ثمّ يُلقّى
// الابنُ ويُثبَتُ غيابُه بـESRCH ويُحذفُ المجلّدُ في finally — لا يتيمَ في نجاحٍ ولا فشل.
simTest('L7c: مالكٌ زومبي غيرُ مُلقًّى ⇒ stopSim يعيدُ false ويحفظُ المجلّد', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl421-l7c-'));
  const pidFile = join(dir, 'swtpm.pid');
  const port = 3580 + 2 * Math.floor(Math.random() * 40);
  const child = spawn(
    'swtpm',
    [
      'socket', '--tpm2', '--tpmstate', `dir=${dir}`,
      '--server', `type=tcp,port=${port},bindaddr=127.0.0.1`,
      '--ctrl', `type=tcp,port=${port + 1},bindaddr=127.0.0.1`,
      '--flags', 'not-need-init,startup-clear', '--pid', `file=${pidFile}`,
    ],
    { stdio: 'ignore' },
  );
  const exited = new Promise((r) => child.once('exit', r));
  try {
    let owned = false;
    for (let i = 0; i < 100 && !owned; i++) {
      owned = discoverSimPids(dir).includes(child.pid);
      if (!owned) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.ok(owned, 'the real swtpm owns the state dir');
    child.kill('SIGKILL'); // لا حصادَ قبلَ دورانِ حلقةِ الأحداث ⇒ زومبي
    let state = null;
    for (let i = 0; i < 100 && state !== 'Z'; i++) {
      const st = readFileSync(`/proc/${child.pid}/stat`, 'utf8');
      state = st.slice(st.lastIndexOf(')') + 2).split(' ')[0];
      if (state !== 'Z') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.equal(state, 'Z', 'the owner is an unreaped zombie');
    assert.equal(stopSim({ pid: 2147483000, dir, pidFile }), false, 'an owned zombie is not proof of termination');
    assert.equal(stateDirExists(dir), true, 'state dir kept while the owner is unresolved');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(pidProvenDead(child.pid), true, 'the reaped owner is absent (ESRCH)');
  assert.deepEqual(discoverSimPids(dir), []);
});

// L7d (WL-421، WL420-grok_4_7-01): الرقمُ المسلَّمُ حيٌّ لكنه ليس المالكَ ⇒ لا إشارةَ إليه، والمالكُ المُثبَتُ
// يُنهى رغمَ ذلك (كانَ stopSim يعودُ مبكّرًا ويتركُه حيًّا)، ولا يُعلَنُ التوقّفُ فيُحفَظُ المجلّد.
simTest('L7d: رقمٌ مسلَّمٌ حيٌّ غيرُ مالكٍ ⇒ المالكُ المثبتُ يُنهى ولا يُعلَنُ التوقّف', async () => {
  const decoy = spawn('sleep', ['120'], { stdio: 'ignore' });
  const decoyExited = new Promise((r) => decoy.once('exit', r));
  try {
    withCleanupGuard((track) => {
      const s = startSimShared({ prefix: 'xuux-wl421-l7d-', portBase: 3660, label: 'WL-421/L7d', attempts: 1 });
      track(s.dir);
      const owner = s.pid;
      assert.equal(stopSim({ ...s, pid: decoy.pid }), false, 'an unproven delivered pid is not a stop proof');
      assert.equal(pidProvenDead(decoy.pid), false, 'no signal to a pid whose identity is not ours');
      assert.deepEqual(discoverSimPids(s.dir), [], 'the proven owner is terminated anyway');
      assert.equal(pidProvenDead(owner), true);
      assert.equal(stateDirExists(s.dir), true, 'dir kept: the claim is unproven');
    });
  } finally {
    decoy.kill('SIGKILL');
    await decoyExited; // يُلقّى الطُّعمُ قبلَ الاختبارِ التالي فلا يبقى زومبي يحجبُ إثباتَ توقّفٍ لاحق
  }
});

// L8 (WL-421، WL420-gpt_6_1_sol-02): حارسُ التنظيفِ نفسُه في مسارِ الفشل — جسمٌ يرمي بعدَ إطلاقِ محاكٍ حقيقيٍّ
// ⇒ الخطأُ الأصليُّ يصلُ كما هو، ولا تبقى عمليّةُ swtpm تملكُ المسار، ويُحذفُ المجلّد.
simTest('L8: حارسُ التنظيفِ ينهي المحاكي ويعيدُ الخطأَ الأصليَّ عندَ فشلِ الجسم', () => {
  let dir = null;
  let pid = null;
  assert.throws(
    () =>
      withCleanupGuard((track) => {
        const s = startSimShared({ prefix: 'xuux-wl421-l8-', portBase: 3700, label: 'WL-421/L8', attempts: 1 });
        dir = track(s.dir);
        pid = s.pid;
        assert.deepEqual(discoverSimPids(dir), [pid]);
        throw new Error('WL421-injected-body-failure');
      }),
    /^Error: WL421-injected-body-failure$/,
  );
  assert.ok(dir && Number.isInteger(pid));
  assert.deepEqual(discoverSimPids(dir), [], 'no orphan after a failing body');
  assert.equal(pidProvenDead(pid), true);
  assert.equal(stateDirExists(dir), false);
});

// ── (هـ) LIVE-64 (WL-507): الفشلُ المتقطّعُ الحقيقيُّ في فحصِ طلبِ البوتِ #497 (التشغيلةُ 41213586471،
// المحاولةُ 2): عمليّةُ swtpm أُنهيتْ وزالتْ في ملّي ثوانٍ (مدّةُ L3 كلُّها 9 ثوانٍ هي انتظارُ الجاهزيّةِ)،
// لكنّ مسحًا آليًّا واحدًا صادفَ زومبيً عابرةً على مستوى الجهازِ كلِّهِ (زومبي يُلقّيها أبوها في ملّي
// ثوانٍ — قياسُ اليتيمةِ منها: 1-2ms) فحوّلَ «تنظيفٌ نظيفٌ» إلى «غيرُ مثبتِ التوقّفِ» وأخفى خطأَ onAbandon.
// هذا الاختبارُ يعيدُ إنتاجَ الحالةَ حتميًّا: زومبيٌ أجنبيّةٌ عابرةٌ (ابنُ مساعدٍ مستقلٍّ يُلقّيهِ بعدَ
// ~700ms) موجودةٌ أثناءَ إنهاءِ محاكينا الحقيقيِّ — والإثباتُ يجبُ ألّا يُسمَّمَ بها، وألّا تتحوّلَ زومبيٌ
// ثابتةٌ (L7c) إلى نجاحٍ: التمييزُ بالاستقرارِ المحدودِ المبرَّرِ بالقياسِ، لا بتخفيفِ الشرطِ.
const LIVE64_FOREIGN_ZOMBIE_HELPER = `
const { spawn } = require('node:child_process');
const child = spawn('sleep', ['30'], { stdio: 'ignore' });
setTimeout(() => {
  child.kill('SIGKILL');
  process.stdout.write(String(child.pid));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); // الزومبي ثابتةٌ ما دامَ المساعدُ محجوزًا
}, 40);
setTimeout(() => process.exit(0), 3000); // يبقى حيًّا بعدَ إلقاءِ ابنِه: خروجُه هو نفسُه كانَ سيصنعُ زومبيً
`;
function procStateIs(pid, state) {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return st.slice(st.lastIndexOf(')') + 2).split(' ')[0] === state;
  } catch {
    return false;
  }
}
simTest('L9: زومبيٌ أجنبيّةٌ عابرةٌ لا تمنعُ إثباتَ توقّفِ المحاكي (LIVE-64)', async () => {
  const s = startSimShared({ prefix: 'xuux-wl416-l9-', portBase: 3780, label: 'WL-416/L9', attempts: 1 });
  // مساعدٌ مستقلٌّ يصنعُ زومبيً أجنبيّةً عابرةً (لا تملكُ مسارَ حالتِنا ولا تعرفُهُ) ويُلقّيها بعدَ ~700ms
  const helper = spawn(process.execPath, ['-e', LIVE64_FOREIGN_ZOMBIE_HELPER], { stdio: ['ignore', 'pipe', 'ignore'] });
  let zombiePid = 0;
  helper.stdout.on('data', (d) => { zombiePid = Number(String(d).trim()); });
  const t0 = Date.now();
  while (!(zombiePid > 1 && procStateIs(zombiePid, 'Z'))) {
    if (Date.now() - t0 > 8000) throw new Error('LIVE-64 repro: the foreign zombie never appeared');
    await new Promise((r) => setTimeout(r, 10));
  }
  // النافذةُ: الزومبي الأجنبيّةُ موجودةٌ الآنَ — إثباتُ توقّفِ محاكينا لا يجوزُ أن يُسمَّمَ بها
  const result = terminateAttempt({ pidFile: s.pidFile, dir: s.dir });
  assert.equal(result.stopped, true, 'LIVE-64: a foreign transient zombie must not poison our stop proof: ' + JSON.stringify(result));
  assert.equal(pidProvenDead(s.pid), true, 'our simulator is ESRCH-proven gone');
  assert.equal(procStateIs(zombiePid, 'Z') || pidProvenDead(zombiePid), true, 'the foreign zombie is gone (reaped by its own helper)');
  assert.equal(stateDirExists(s.dir), true, 'terminateAttempt لا يحذفُ المجلّدَ — الحذفُ شأنُ المستدعي');
  rmSync(s.dir, { recursive: true, force: true });
  // انتظارُ خروجِ المساعدِ كي لا يبقى أثرًا للاختباراتِ اللاحقةِ (يُلقّى في afterEach كإخوانِه)
  const helperGone = Date.now() + 8000;
  while (!(helper.exitCode !== null || helper.signalCode !== null)) {
    if (Date.now() > helperGone) throw new Error('LIVE-64 repro: helper did not exit');
    await new Promise((r) => setTimeout(r, 20));
  }
});
