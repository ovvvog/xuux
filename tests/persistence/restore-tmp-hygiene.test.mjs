// نظافةُ النسخةِ الخاصّةِ المؤقّتة لـ`restore.mjs` — `WL-643` (‏عيبٌ مستقلٌّ كشفَه فشلُ CI على `54af261a`).
//
// العيب: `snapshotVerifiedArchive` ينسخُ الأرشيفَ كلَّه (‏بياناتُ الدولة) إلى `os.tmpdir()/xuux-restore-*` ويمحوه في
// `finally`. وهذا لا يجري عندَ `SIGINT`/`SIGTERM`/`SIGHUP` (‏العمليّةُ تموتُ بلا `finally`) ولا عندَ `SIGKILL`
// فتبقى نسخةُ الدولةِ على القرصِ بلا مالك. وفي CI ظهر `بقيت 1 مدخلةً في /tmp` بعدَ قتلِ المُشغِّلِ للأداةِ عندَ حدِّ الانتظار.
//
// كلُّ اختبارٍ هنا يعملُ على `TMPDIR` خاصٍّ فلا يرى إلّا ما أنشأه هو. فروعُ الاختبارِ:
//   • كنسٌ (‏وحدة، بلا قاعدة): ما يُحذَفُ وما **لا** يُحذَفُ (‏بلا علامة، مالكٌ حيّ، وصلةٌ رمزيّة، صلاحيّةٌ مختلفة، اسمٌ آخر).
//   • تشغيلٌ فعليٌّ: نجاحٌ، إخفاقٌ (‏هدفٌ غيرُ نظيف)، انقطاعُ اتّصال، `SIGTERM` و`SIGINT` أثناءَ ضخٍّ مُعلَّق
//     (‏وسيطٌ يبتلعُ كلَّ شيء)، `SIGKILL` ثمّ كنسُ التشغيلِ التالي لبقاياه.
//
// التشغيل: DATABASE_URL=... node --test tests/persistence/restore-tmp-hygiene.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import pg from 'pg';
import {
  SNAPSHOT_DIR_PREFIX,
  SNAPSHOT_OWNER_FILE,
  cleanupLiveSnapshots,
  createBackup,
  snapshotVerifiedArchive,
  sweepStaleSnapshots,
} from '../../scripts/backup.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { startFaultProxy } from '../helpers/pg-fault-proxy.mjs';
import { l78AdminUrl, l78BusyTarget, l78Source, l78Url } from '../helpers/live78-restore.mjs';

const CLI = new URL('../../scripts/restore.mjs', import.meta.url).pathname;

/** @param {string} label */
function privateTmp(label) {
  return registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), `xuux-wl643-${label}-`)));
}

/** @param {string} root @returns {string[]} */
const snapshots = (root) =>
  fs.readdirSync(root).filter((name) => name.startsWith(SNAPSHOT_DIR_PREFIX));

/** مُنشئُ مجلّدِ نسخةٍ يبدو كما تُنشئُه الأداةُ. @param {string} root @param {object | null} owner */
function fakeSnapshot(root, owner, suffix = 'AbCdEf') {
  const dir = path.join(root, `${SNAPSHOT_DIR_PREFIX}${suffix}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, 'archive.dump'), 'x');
  if (owner !== null) {
    fs.writeFileSync(path.join(dir, SNAPSHOT_OWNER_FILE), JSON.stringify(owner), { mode: 0o600 });
  }
  return dir;
}

/** pid لعمليّةٍ ماتت فعلاً. */
function deadPid() {
  const child = spawnSync(process.execPath, ['-e', '0']);
  assert.ok(typeof child.pid === 'number');
  return child.pid;
}

test('WL-643 الكنس: يحذفُ مجلّدَ مالكٍ ميّتٍ وحدَه، ولا يمسُّ أيَّ شيءٍ آخر', () => {
  const root = privateTmp('sweep');
  const stale = fakeSnapshot(root, { pid: deadPid(), start: null }, 'Dead01');
  // ‏وقتُ بدءٍ مغايرٌ لعمليّةٍ حيّة = pid أُعيدَ استعمالُه ⇒ المالكُ الأصليُّ ميّت.
  const hasProc = fs.existsSync('/proc/self/stat');
  const reused = fakeSnapshot(root, { pid: process.ppid, start: '1' }, 'Reuse1');
  const own = fakeSnapshot(root, { pid: process.pid, start: '1' }, 'Own001'); // ‏عمليّتُنا: لا تُكنَس أبداً
  // ‏ما لا يجوزُ حذفُه:
  const live = fakeSnapshot(root, { pid: process.ppid, start: null }, 'Live01'); // ‏المُشغِّلُ حيّ
  const noMarker = fakeSnapshot(root, null, 'NoMark');
  const otherName = path.join(root, 'xuux-other-dirAB');
  fs.mkdirSync(otherName, { mode: 0o700 });
  fs.writeFileSync(
    path.join(otherName, SNAPSHOT_OWNER_FILE),
    JSON.stringify({ pid: deadPid(), start: null }),
  );
  const wrongMode = fakeSnapshot(root, { pid: deadPid(), start: null }, 'Mode01');
  fs.chmodSync(wrongMode, 0o755);
  // ‏وصلةٌ رمزيّةٌ باسمٍ مطابقٍ إلى مجلّدٍ خارجيٍّ فيه علامةُ مالكٍ ميّت: لا تُتَّبَعُ ولا يُمَسُّ هدفُها.
  const outside = path.join(root, 'outside-user-data');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'بيانُ مستخدم');
  fs.writeFileSync(
    path.join(outside, SNAPSHOT_OWNER_FILE),
    JSON.stringify({ pid: deadPid(), start: null }),
  );
  fs.symlinkSync(outside, path.join(root, `${SNAPSHOT_DIR_PREFIX}Link01`));
  // ‏علامةٌ تالفةٌ ورقمُ pid غيرُ صالح: يُترَكان.
  const garbage = fakeSnapshot(root, null, 'Garbg1');
  fs.writeFileSync(path.join(garbage, SNAPSHOT_OWNER_FILE), '{not json');
  const badPid = fakeSnapshot(root, { pid: -5, start: null }, 'BadPid');

  const removed = sweepStaleSnapshots(root).sort();
  assert.deepEqual(
    removed,
    hasProc ? ['xuux-restore-Dead01', 'xuux-restore-Reuse1'] : ['xuux-restore-Dead01'],
    'الميّتُ (‏ومَن أُعيدَ استعمالُ رقمِه) وحدَه يُحذَف',
  );
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(reused), !hasProc);
  for (const kept of [own, live, noMarker, otherName, wrongMode, garbage, badPid, outside]) {
    assert.equal(fs.existsSync(kept), true, `حُذِفَ ما لا يجوزُ حذفُه: ${kept}`);
  }
  assert.equal(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'بيانُ مستخدم');
});

test('WL-643 الكنس (مراجعة #653، 9): مالكٌ من مضيفٍ أو فضاءِ عمليّاتٍ آخر لا يُحكَمُ بموتِه — يُترَك', () => {
  const root = privateTmp('hostid');
  const boot = (() => {
    try {
      return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    } catch {
      return null;
    }
  })();
  if (boot === null) return; // ‏بلا /proc لا هويّةَ مضيف: الحالةُ غيرُ قابلةٍ للقياسِ هنا.
  const pidns = fs.readlinkSync('/proc/self/ns/pid');
  const otherBoot = fakeSnapshot(
    root,
    { pid: deadPid(), start: null, boot: 'other-boot', pidns },
    'Boot01',
  );
  const otherNs = fakeSnapshot(
    root,
    { pid: deadPid(), start: null, boot, pidns: 'pid:[1]' },
    'Pidns1',
  );
  const same = fakeSnapshot(root, { pid: deadPid(), start: null, boot, pidns }, 'Same01');
  assert.deepEqual(sweepStaleSnapshots(root), ['xuux-restore-Same01']);
  assert.equal(fs.existsSync(otherBoot), true, 'مالكٌ من إقلاعٍ آخرَ حُذِف');
  assert.equal(fs.existsSync(otherNs), true, 'مالكٌ من فضاءِ pid آخرَ حُذِف');
  assert.equal(fs.existsSync(same), false);
});

test('WL-643 الكنس: جذرٌ غيرُ موجودٍ لا يرفعُ استثناءً', () => {
  assert.deepEqual(sweepStaleSnapshots(path.join(os.tmpdir(), 'xuux-wl643-absent-root')), []);
});

/**
 * @param {string[]} args
 * @param {Record<string, string>} env
 */
function startCli(args, env) {
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => (stdout += c));
  child.stderr.on('data', (c) => (stderr += c));
  const exited = /** @type {Promise<{ code: number | null, signal: string | null }>} */ (
    new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
  );
  const killGroup = () => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* خرجت */
    }
  };
  return {
    child,
    exited,
    killGroup,
    out: () => ({ stdout, stderr }),
  };
}

/** @param {() => boolean | Promise<boolean>} cond @param {number} ms */
async function until(cond, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
}

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** أبناءُ عمليّةٍ مباشرون. @param {number} pid @returns {number[]} */
function childrenOf(pid) {
  const r = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
  return r.stdout.split('\n').filter(Boolean).map(Number);
}

/** @param {string} label */
async function productionSource(label) {
  const fixture = await l78Source(label);
  const dump = path.join(fixture.dir, 'prod.dump');
  await createBackup(dump, l78Url(fixture.source.name));
  return { fixture, dump };
}

test(
  'WL-643 نجاحٌ طبيعيٌّ، وإخفاقٌ (‏هدفٌ غيرُ نظيف)، وانقطاعُ اتّصال ⇒ لا مجلّدَ باقٍ',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78tmpa');
    const tmp = privateTmp('runs');
    const created = `l78tmpok_${process.pid}_${Date.now()}`;
    const admin = new pg.Client({ connectionString: l78AdminUrl() });
    await admin.connect();
    const busy = await l78BusyTarget('l78tmpbusy');
    try {
      // ‏1) نجاحٌ: يُنشئُ الهدفَ ويُعلِنُ RESTORE_OK.
      const ok = startCli([dump, '--database', created, '--force'], {
        DATABASE_URL: l78AdminUrl(),
        TMPDIR: tmp,
      });
      const okExit = await ok.exited;
      assert.equal(okExit.code, 0, `${ok.out().stdout}\n${ok.out().stderr}`);
      assert.match(ok.out().stdout, /RESTORE_OK/u);
      assert.deepEqual(snapshots(tmp), [], 'نجاحٌ طبيعيٌّ ترك نسخةً مؤقّتة');

      // ‏2) إخفاق: هدفٌ فيه state بلا --force ⇒ TARGET_NOT_CLEAN.
      const bad = startCli([dump, '--database', busy.name], {
        DATABASE_URL: l78AdminUrl(),
        TMPDIR: tmp,
      });
      const badExit = await bad.exited;
      assert.equal(badExit.code, 1);
      assert.match(bad.out().stderr, /TARGET_NOT_CLEAN/u, bad.out().stderr);
      assert.deepEqual(snapshots(tmp), [], 'إخفاقُ التحقّقِ ترك نسخةً مؤقّتة');

      // ‏3) انقطاعُ اتّصال: لا خادمَ على المنفذ.
      const url = new URL(l78AdminUrl());
      url.port = '1';
      const down = startCli([dump, '--database', busy.name, '--force'], {
        DATABASE_URL: url.toString(),
        TMPDIR: tmp,
        RESTORE_CONNECT_TIMEOUT_MS: '2000',
      });
      const downExit = await down.exited;
      assert.equal(downExit.code, 1, `${down.out().stdout}\n${down.out().stderr}`);
      assert.deepEqual(snapshots(tmp), [], 'انقطاعُ الاتّصالِ ترك نسخةً مؤقّتة');
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS "${created}" WITH (FORCE)`).catch(() => undefined);
      await admin.end();
      await busy.drop();
      await fixture.cleanup();
    }
  },
);

for (const [signal, code] of /** @type {const} */ ([
  ['SIGTERM', 143],
  ['SIGINT', 130],
])) {
  test(
    `WL-643 ${signal} أثناءَ ضخٍّ مُعلَّقٍ (‏وسيطٌ يبتلعُ كلَّ شيء) ⇒ خروجُ ${code}، psql و pg_restore مقتولان، والنسخةُ ممحوّة`,
    { skip: skipWithoutDatabase, timeout: 110_000 },
    async () => {
      const { fixture, dump } = await productionSource('l78tmpsig');
      const tmp = privateTmp(`sig-${signal}`);
      const name = `l78tmpsig_${process.pid}_${Date.now()}`;
      const proxy = await startFaultProxy({
        host: '127.0.0.1',
        port: Number(new URL(l78AdminUrl()).port || 5432),
      });
      /** @type {ReturnType<typeof startCli> | null} */
      let run = null;
      const admin = new pg.Client({ connectionString: l78AdminUrl() });
      await admin.connect();
      try {
        let fired = false;
        void proxy.severOn('COPY ', { mode: 'stall', thenStallAll: true }).then(() => {
          fired = true;
        });
        const url = new URL(proxy.urlFor(l78AdminUrl()));
        url.searchParams.set('sslmode', 'disable');
        run = startCli([dump, '--database', name, '--force'], {
          DATABASE_URL: url.toString(),
          TMPDIR: tmp,
        });
        assert.ok(await until(() => fired, 30_000), 'الانقسامُ لم يقع');
        assert.equal(
          snapshots(tmp).length,
          1,
          'النسخةُ المؤقّتةُ يجبُ أن تكونَ قائمةً أثناءَ الاستعادة',
        );
        const pid = /** @type {number} */ (run.child.pid);
        const kids = childrenOf(pid);
        assert.ok(kids.length >= 1, 'لا عمليّةَ فرعيّةً حيّة (‏psql) قبلَ الإشارة');
        process.kill(pid, signal);
        const exit = await Promise.race([
          run.exited,
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 15_000)),
        ]);
        assert.notEqual(exit, 'timeout', 'الأداةُ لم تخرج بعدَ الإشارة');
        assert.equal(/** @type {any} */ (exit).code, code, JSON.stringify(run.out()));
        assert.match(run.out().stderr, /RESTORE_INTERRUPTED/u, run.out().stderr);
        assert.deepEqual(snapshots(tmp), [], 'الإشارةُ تركت النسخةَ المؤقّتة على القرص');
        assert.ok(
          await until(() => kids.every((k) => !alive(k)), 5_000),
          `عملياتٌ فرعيّةٌ يتيمةٌ باقية: ${kids.filter(alive).join(',')}`,
        );
      } finally {
        run?.killGroup();
        await proxy.close();
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
        await admin.end();
        await fixture.cleanup();
      }
    },
  );
}

test(
  'WL-643 SIGKILL (‏لا يُلتقَط) يترك المجلّد — والتشغيلُ التالي يكنسُه ولا يمسُّ مجلّداً بلا علامة',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78tmpkill');
    const tmp = privateTmp('kill');
    const name = `l78tmpkill_${process.pid}_${Date.now()}`;
    const proxy = await startFaultProxy({
      host: '127.0.0.1',
      port: Number(new URL(l78AdminUrl()).port || 5432),
    });
    const admin = new pg.Client({ connectionString: l78AdminUrl() });
    await admin.connect();
    const busy = await l78BusyTarget('l78tmpkillb');
    /** @type {ReturnType<typeof startCli> | null} */
    let run = null;
    try {
      const foreign = fakeSnapshot(tmp, null, 'Foreig'); // ‏مجلّدٌ بلا علامة: ليس لنا.
      let fired = false;
      void proxy.severOn('COPY ', { mode: 'stall', thenStallAll: true }).then(() => {
        fired = true;
      });
      const url = new URL(proxy.urlFor(l78AdminUrl()));
      url.searchParams.set('sslmode', 'disable');
      run = startCli([dump, '--database', name, '--force'], {
        DATABASE_URL: url.toString(),
        TMPDIR: tmp,
      });
      assert.ok(await until(() => fired, 30_000), 'الانقسامُ لم يقع');
      process.kill(/** @type {number} */ (run.child.pid), 'SIGKILL');
      await run.exited;
      run.killGroup(); // ‏psql اليتيم: يُقتَلُ هنا فلا يُحصى تسرّباً.
      const left = snapshots(tmp).filter((n) => path.join(tmp, n) !== foreign);
      assert.equal(
        left.length,
        1,
        `SIGKILL لا يُلتقَط: يُتوقَّعُ مجلّدٌ واحدٌ متروك، وُجد ${left.length}`,
      );

      // ‏التشغيلُ التالي (‏يفشلُ مبكّراً لنظافةِ الهدف) يكنسُ المتروكَ ويُبقي ما بلا علامة.
      const next = startCli([dump, '--database', busy.name], {
        DATABASE_URL: l78AdminUrl(),
        TMPDIR: tmp,
      });
      const nextExit = await next.exited;
      assert.equal(nextExit.code, 1);
      assert.deepEqual(
        snapshots(tmp),
        [path.basename(foreign)],
        'الكنسُ لم يعملْ أو مسَّ ما ليس له',
      );
    } finally {
      run?.killGroup();
      await proxy.close();
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      await admin.end();
      await busy.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-643 (مراجعة #653، 4): تعذّرُ محوِ النسخةِ يُعلَنُ — cleanupLiveSnapshots تُعيدُ المجلّدَ الباقي ولا تدّعي المحو',
  { skip: skipWithoutDatabase || process.getuid?.() === 0, timeout: 60_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78tmpfail');
    const tmp = privateTmp('cleanfail');
    const saved = process.env['TMPDIR'];
    process.env['TMPDIR'] = tmp;
    try {
      const verified = await snapshotVerifiedArchive(dump);
      assert.equal(snapshots(tmp).length, 1);
      fs.chmodSync(tmp, 0o500); // ‏لا حذفَ لمدخلةٍ داخلَه ⇒ محوُ المجلّدِ يفشل.
      const failed = cleanupLiveSnapshots();
      assert.deepEqual(failed, [path.dirname(verified.archivePath)]);
      fs.chmodSync(tmp, 0o700);
      assert.deepEqual(cleanupLiveSnapshots(), [], 'بعدَ إصلاحِ الصلاحيّةِ يُمحى');
      assert.deepEqual(snapshots(tmp), []);
    } finally {
      fs.chmodSync(tmp, 0o700);
      if (saved === undefined) delete process.env['TMPDIR'];
      // eslint-disable-next-line require-atomic-updates -- ‏اختبارٌ وحيدُ التنفيذِ؛ يُعيدُ قيمةً قرأها هو.
      else process.env['TMPDIR'] = saved;
      await fixture.cleanup();
    }
  },
);
