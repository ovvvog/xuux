#!/usr/bin/env node
// @ts-nocheck — أداةُ تشخيصٍ تُشغَّلُ يدوياً لا وحدةٌ تُستدعى (‏`WL-637`): سجلّاتُها كائناتٌ حرّةُ الشكلِ تُكتَبُ JSON خامّاً.
/**
 * ‏`WL-637` (‏`LIVE-78`): تشخيصُ حدودِ TCP في `restore --force` بعطلٍ **في الشبكةِ نفسِها** لا في وسيطٍ من فضاءِ المستخدم.
 *
 * **لماذا لا يكفي `tests/helpers/pg-fault-proxy.mjs`:** الوسيطُ يُنهي TCP عندَه، فوصلتا العميلِ والخادمِ حيّتانِ على
 * مستوى النواة (‏تُقَرُّ الحزمُ) — فلا `keepalives` ولا `tcp_user_timeout` يُطلَقان. هنا يُسقَطُ كلُّ حزمِ
 * `127.0.0.2:<port>` في الاتجاهين بـ`iptables-legacy` (‏انقطاعٌ صامتٌ حقيقيّ)، والمراقبةُ والحسمُ عبرَ `127.0.0.1`.
 *
 * **قياسٌ لا اختبار:** لا يُشغَّلُ في `npm test`. يتطلّبُ: `sudo` بلا كلمةِ مرور، و`iptables-legacy`، وخادماً يستمعُ
 * على `127.0.0.2` (‏`listen_addresses='*'`) ويقبلُها `pg_hba`، وDATABASE_URL على `127.0.0.1` بصلاحيّةِ superuser.
 * **يعدِّلُ جدارَ الحمايةِ المحلّيَّ مؤقّتاً** (‏قاعدتا `DROP` لـ`127.0.0.2` تُزالانِ في `finally`)؛ لا يُشغَّلُ على مضيفٍ مشترك.
 *
 * السيناريوهات (‏`--scenarios`):
 *   - `blackhole-pump`   أثناءَ الضخّ (‏`COPY` نشطٌ لجلسةِ `xuux-restore`) تُسقَطُ الحزمُ صامتةً ⇒ انقطاعُ الشبكة.
 *   - `blackhole-connect` قبلَ بدءِ الأداة ⇒ مهلةُ إنشاءِ الاتصال.
 *   - `terminate-pump`   أثناءَ الضخّ `pg_terminate_backend` للخلفيّة ⇒ تعطّلُ الخدمةِ المُعلَن (‏الخادمُ يُبلِغ).
 *   - `stop-pump`        أثناءَ الضخّ `SIGSTOP` لعمليّةِ الخلفيّة ⇒ خادمٌ لا يستجيبُ ووصلةُ TCP سليمة (‏النواةُ تُقِرُّ الحزمَ
 *     وتُجيبُ keepalive)؛ يُرسَلُ `SIGCONT` في `finally`. قياسٌ لقرارِ المالكِ في `docs/decisions/WL-640-restore-pump-unresponsive-server.md`.
 *   - `stop-stmt`        كـ`stop-pump` لكن عندَ أوّلِ عبارةٍ غيرِ `COPY` بعدَ `COPY` (‏الضخُّ جارٍ): الطلبُ صغيرٌ تُقِرُّه النواة،
 *     فلا نافذةَ صفريّةَ ولا `tcp_user_timeout`، وpsql ينتظرُ الردّ.
 *   - `kill-pump`        أثناءَ الضخّ `SIGKILL` لعمليّةِ الخلفيّة ⇒ تعطّلُ الخدمةِ المفاجئ (‏الخادمُ يُعيدُ التشغيلَ).
 *     **يُعيدُ تشغيلَ كلِّ خلفيّاتِ العنقود** (‏كلُّ الجلساتِ على المضيفِ تسقط) — لا يُشغَّلُ على خادمٍ مشترك.
 * ولكلٍّ يُسجَّل: زمنُ خروجِ الأداةِ ورمزُها وسطرُ خطئِها؛ وزمنُ زوالِ خلفيّةِ الاستعادةِ وزوالِ حاملِ القفلِ
 * الاستشاريِّ (‏`RESTORE_TARGET_BUSY`) من الخادم؛ وهل بقيَ الهدفُ كما كان.
 *
 * التشغيل: DATABASE_URL=postgresql://state:state@127.0.0.1:5432/state \
 *   node scripts/bench/restore-tcp-fault-probe.mjs --rows 300000 --scenarios blackhole-pump,terminate-pump \
 *        --env RESTORE_TCP_USER_TIMEOUT_MS=10000 --deadline 300 --out <dir>
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { up } from '../../src/persistence/migrator.mjs';
import { createBackup } from '../backup.mjs';
import { startFaultProxy } from '../../tests/helpers/pg-fault-proxy.mjs';

const RESTORE_CLI = fileURLToPath(new URL('../restore.mjs', import.meta.url));
const DIAG_PRELOAD = fileURLToPath(new URL('./restore-pump-diag.mjs', import.meta.url));
const BLACKHOLE_SCENARIOS = new Set(['blackhole-pump', 'blackhole-connect']);
const BLACKHOLE_HOST = '127.0.0.2';
const TARGET_LOCK_CLASS = 0x5875_7578;
const OLD_ROWS = 1500;

function parseArgs(argv) {
  const o = {
    rows: 300000,
    scenarios: ['blackhole-pump'],
    env: {},
    deadline: 300,
    out: null,
    repeats: 1,
    diag: false,
    proxyPattern: 'COPY ',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--rows') o.rows = Number(v);
    else if (a === '--scenarios') o.scenarios = String(v).split(',');
    else if (a === '--env') {
      const [k, ...rest] = String(v).split('=');
      o.env[k] = rest.join('=');
    } else if (a === '--deadline') o.deadline = Number(v);
    else if (a === '--repeats') o.repeats = Number(v);
    else if (a === '--diag') {
      o.diag = true;
      i -= 1;
    } else if (a === '--proxy-pattern') o.proxyPattern = String(v);
    else if (a === '--out') o.out = String(v);
    else throw new Error(`وسيطٌ غيرُ معروف: ${a}`);
    i += 1;
  }
  if (o.out === null) throw new Error('--out مطلوب');
  return o;
}

const adminUrl = () => {
  const u = process.env.DATABASE_URL;
  if (!u) throw new Error('DATABASE_URL غير معلَنة');
  return u;
};
const urlFor = (name, host) => {
  const u = new URL(adminUrl());
  u.pathname = `/${name}`;
  if (host) u.hostname = host;
  return u.toString();
};
/** رابطُ الأداةِ عبرَ العنوانِ الذي يُقطَع (‏قاعدةُ الإدارة كما في DATABASE_URL). */
const blackholeUrl = () => {
  const u = new URL(adminUrl());
  u.hostname = BLACKHOLE_HOST;
  u.searchParams.set('sslmode', 'disable');
  return u.toString();
};
const port = () => String(new URL(adminUrl()).port || 5432);
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function admin(sql, params) {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

function iptables(op) {
  const p = port();
  const rules = [
    ['INPUT', '-d', BLACKHOLE_HOST, '-p', 'tcp', '--dport', p],
    ['INPUT', '-s', BLACKHOLE_HOST, '-p', 'tcp', '--sport', p],
  ];
  for (const r of rules) {
    // بلا `-m comment` (‏غيرُ مدعومٍ في نواةِ بيئةِ القياس): الحذفُ بمطابقةِ القاعدةِ نفسِها حرفيّاً.
    const args = [op, ...r, '-j', 'DROP'];
    try {
      execFileSync('sudo', ['-n', 'iptables-legacy', ...args], { stdio: 'pipe' });
    } catch (e) {
      if (op === '-I') throw e;
    }
  }
}
function blackholeOn() {
  iptables('-I');
}
function blackholeOff() {
  // يُزالُ كلُّ ما وُسِمَ (‏ولو أُضيفَ مرّتين).
  for (let i = 0; i < 4; i += 1) iptables('-D');
}

async function createDb(name) {
  await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${name}"`);
  const pool = new pg.Pool({ connectionString: urlFor(name), max: 2 });
  pool.on('error', () => undefined);
  return pool;
}

async function fillLaws(pool, count, prefix) {
  const step = 200000;
  for (let s = 0; s < count; s += step) {
    const n = Math.min(step, count - s);
    await pool.query(
      `INSERT INTO state.laws (id, title, body, status, scope, proposer)
       SELECT '${prefix}' || lpad((g + ${s})::text, 9, '0'), 'عنوان ' || (g + ${s}), repeat('x', 100) || g,
              'draft', 'testing', 'agent-001'
         FROM generate_series(1, ${n}) g`,
    );
  }
}

/** صورةُ الهدف: العددُ وبصمةُ المعرِّفات (‏بلا قفلٍ طويل: `lock_timeout`). */
async function targetImage(name) {
  const c = new pg.Client({ connectionString: urlFor(name) });
  await c.connect();
  try {
    await c.query(`SET lock_timeout = '2s'`);
    const r = await c.query(
      `SELECT count(*)::int n, md5(string_agg(id, ',' ORDER BY id)) h FROM state.laws`,
    );
    return `${r.rows[0].n}:${r.rows[0].h}`;
  } catch (e) {
    return `ERR:${e.code ?? ''}:${String(e.message).slice(0, 120)}`;
  } finally {
    await c.end().catch(() => undefined);
  }
}

const VIEW_WAIT_MS = 2_000;
const WEDGE_MS = 10_000;

/** يستأنفُ خلفيّةً موقوفة؛ قد تكونُ انتهت (‏`ESRCH`) فلا يُسقِطُ ذلك الجولة. */
function resumeStopped(pid) {
  stoppedBackends.delete(pid);
  try {
    execFileSync('sudo', ['-n', 'kill', '-CONT', String(pid)], { stdio: 'ignore' });
  } catch {
    /* انتهت */
  }
}

/** حالُ الخادم: خلفيّةُ الاستعادة (‏الحالة، الاستعلام) وحاملُ القفلِ الاستشاريِّ للهدف. */
async function serverView(mon, target) {
  const r = await mon.query(
    `SELECT a.pid, a.state, left(a.query, 60) q, a.client_addr::text ca
       FROM pg_stat_activity a WHERE a.application_name = 'xuux-restore' AND a.datname = $1`,
    [target],
  );
  const l = await mon.query(
    `SELECT a.pid, a.state, a.client_addr::text ca FROM pg_locks k JOIN pg_stat_activity a ON a.pid = k.pid
      WHERE k.locktype = 'advisory' AND k.classid = $1::oid AND k.objid = (hashtext($2)::bigint & 4294967295)::oid
        AND k.granted`,
    [TARGET_LOCK_CLASS, target],
  );
  return { restore: r.rows, lock: l.rows };
}

function runRestore(dump, target, env, url) {
  const t0 = now();
  const child = spawn(process.execPath, [RESTORE_CLI, dump, '--database', target, '--force'], {
    env: { ...process.env, ...env, DATABASE_URL: url },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  liveRestores.add(child);
  child.on('close', () => liveRestores.delete(child));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => (stdout += c));
  child.stderr.on('data', (c) => (stderr += c));
  const done = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, t1: now(), stdout, stderr }));
  });
  return { child, t0, done };
}

async function scenarioRun(scenario, dump, o, rep) {
  const target = `probe_l78_tgt_${crypto.randomBytes(3).toString('hex')}`;
  const tp = await createDb(target);
  await up(tp, { to: 23 });
  await fillLaws(tp, OLD_ROWS, 'law-old');
  await tp.end();
  const before = await targetImage(target);
  const ref = {
    mon: new pg.Client({ connectionString: adminUrl(), application_name: 'probe-monitor' }),
  };
  ref.mon.on('error', () => undefined);
  await ref.mon.connect();
  const timeline = [];
  const mark = (ev, extra = {}) => {
    timeline.push({ t: now(), ev, ...extra });
    process.stderr.write(`[probe] ${scenario} ${ev} ${JSON.stringify(extra).slice(0, 160)}\n`);
  };
  let faultAt = null;
  let restoreGoneAt = null;
  let lockGoneAt = null;
  let toolExit = null;
  let hung = false;
  /** @type {number | null} */
  let stoppedPid = null;
  let copySeen = false;
  /** @type {Awaited<ReturnType<typeof startFaultProxy>> | null} */
  let proxy = null;
  let proxyFired = false;
  const diagFile = o.diag ? path.join(o.out, `diag-${scenario}-${rep}-${Date.now()}.jsonl`) : null;
  const env = { ...o.env };
  if (diagFile !== null) {
    env.XUUX_RESTORE_DIAG = diagFile;
    env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${DIAG_PRELOAD}`.trim();
  }
  let url = BLACKHOLE_SCENARIOS.has(scenario) ? blackholeUrl() : urlFor('state');
  try {
    if (scenario === 'proxy-copy') {
      // ‏`WL-651`: الإعدادُ المعلَّقُ المعروف (‏`WL-643`): الوسيطُ يبتلعُ من أوّلِ بايتاتٍ فيها النمطُ وكلَّ ما بعدَها.
      const a = new URL(adminUrl());
      proxy = await startFaultProxy({ host: a.hostname, port: Number(a.port || 5432) });
      const pu = new URL(proxy.urlFor(urlFor('state')));
      pu.searchParams.set('sslmode', 'disable');
      url = pu.toString();
      void proxy.severOn(o.proxyPattern, { mode: 'stall', thenStallAll: true }).then(() => {
        proxyFired = true;
      });
    }
    if (scenario === 'blackhole-connect') {
      blackholeOn();
      faultAt = now();
      mark('fault', { kind: 'blackhole' });
    }
    const run = runRestore(dump, target, env, url);
    mark('tool-start');
    run.done.then((r) => {
      toolExit = r;
      mark('tool-exit', { code: r.code, signal: r.signal });
    });
    const deadline = run.t0 + o.deadline * 1000;
    let lastView = null;
    // ‏`SIGSTOP` يوقفُ الخلفيّةَ في أيِّ لحظة، وقد تكونُ ممسكةً بـLWLock: يتجمّدُ عندئذٍ كلُّ اتّصالٍ جديد واستعلامُ
    // المراقبةِ نفسُه (‏قيسَ: `startup`/`BIND` على futex). فلا ننتظرُ المراقبةَ بلا حدّ: بعدَ خروجِ الأداةِ وتجمُّدِ
    // المراقبةِ `WEDGE_MS` نُسجِّلُ ذلك ونستأنفُ الخلفيّةَ مبكّراً — زمنُ خروجِ الأداةِ قيسَ قبلَه فلا يتأثّر.
    let pendingView = null;
    let viewStuckSince = null;
    while (now() < deadline) {
      pendingView ??= serverView(ref.mon, target);
      const v = await Promise.race([pendingView, sleep(VIEW_WAIT_MS).then(() => null)]);
      if (v === null) {
        viewStuckSince ??= now();
        if (toolExit !== null && stoppedPid !== null && now() - viewStuckSince >= WEDGE_MS) {
          mark('monitor-wedged', { ms: Math.round(now() - viewStuckSince), stoppedPid });
          resumeStopped(stoppedPid);
          mark('sigcont-early', { pid: stoppedPid });
          stoppedPid = null;
        }
        continue;
      }
      pendingView = null;
      viewStuckSince = null;
      lastView = v;
      if (faultAt === null && scenario === 'proxy-copy') {
        if (proxyFired) {
          faultAt = now();
          mark('fault', { kind: 'proxy stall', pattern: o.proxyPattern });
        } else if (toolExit !== null) {
          mark('tool-exit-before-fault');
          break;
        }
      } else if (faultAt === null) {
        let copy = v.restore.find((x) => x.state === 'active' && /^COPY /.test(x.q));
        if (scenario === 'stop-stmt') {
          if (copy) copySeen = true;
          copy = copySeen ? v.restore.find((x) => !/^COPY /.test(x.q)) : undefined;
        }
        if (copy) {
          mark('copy-seen', { pid: copy.pid, q: copy.q });
          if (scenario === 'blackhole-pump') {
            blackholeOn();
            mark('fault', { kind: 'blackhole' });
          } else if (scenario === 'terminate-pump') {
            await ref.mon.query('SELECT pg_terminate_backend($1)', [copy.pid]);
            mark('fault', { kind: 'pg_terminate_backend', pid: copy.pid });
          } else if (scenario === 'stop-pump' || scenario === 'stop-stmt') {
            execFileSync('sudo', ['-n', 'kill', '-STOP', String(copy.pid)]);
            stoppedPid = copy.pid;
            stoppedBackends.add(copy.pid);
            mark('fault', { kind: 'SIGSTOP backend', pid: copy.pid });
          } else if (scenario === 'kill-pump') {
            execFileSync('sudo', ['-n', 'kill', '-9', String(copy.pid)]);
            mark('fault', { kind: 'SIGKILL backend', pid: copy.pid });
            // المُشرِفُ يُعيدُ تشغيلَ الخلفيّاتِ كلِّها: وصلةُ المراقبةِ نفسُها تسقط.
            await ref.mon.end().catch(() => undefined);
            for (;;) {
              await sleep(200);
              try {
                const m2 = new pg.Client({
                  connectionString: adminUrl(),
                  application_name: 'probe-monitor',
                });
                m2.on('error', () => undefined);
                await m2.connect();
                ref.mon = m2;
                break;
              } catch {
                /* الخادمُ يتعافى */
              }
            }
          }
          // eslint-disable-next-line require-atomic-updates -- حلقةُ مراقبةٍ واحدةٌ متسلسلة: لا كاتبَ آخرَ لـfaultAt.
          faultAt = now();
        } else if (toolExit !== null) {
          mark('tool-exit-before-fault');
          break;
        }
      } else {
        const v2 = v;
        if (restoreGoneAt === null && v2.restore.length === 0) {
          restoreGoneAt = now();
          mark('server-restore-backend-gone');
        }
        if (lockGoneAt === null && v2.lock.length === 0) {
          lockGoneAt = now();
          mark('server-advisory-lock-released');
        }
        if (toolExit !== null && restoreGoneAt !== null && lockGoneAt !== null) break;
      }
      await sleep(faultAt === null ? 20 : 250);
    }
    if (toolExit === null) {
      hung = true;
      mark('tool-deadline', { view: lastView });
      run.child.kill('SIGKILL');
      await run.done;
    }
  } finally {
    if (stoppedPid !== null) {
      resumeStopped(stoppedPid);
      mark('sigcont', { pid: stoppedPid });
    }
    if (proxy !== null) await proxy.close().catch(() => undefined);
    if (BLACKHOLE_SCENARIOS.has(scenario)) {
      blackholeOff();
      mark('blackhole-off');
    }
  }
  // بعدَ رفعِ الانقطاع: هل تبقى خلفيّاتٌ معلّقة؟ (‏الخادمُ لا يعرفُ أنّ العميلَ مات إلّا بحدودِه.)
  const m = ref.mon;
  const afterView = await serverView(m, target).catch((e) => ({ error: String(e.message) }));
  await sleep(1000);
  const after = await targetImage(target);
  await m.end().catch(() => undefined);
  await admin(`DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`).catch(() => undefined);
  const rel = (t) => (t === null || faultAt === null ? null : Math.round(t - faultAt));
  return {
    scenario,
    rep,
    env: o.env,
    hung,
    toolExitCode: toolExit?.code ?? null,
    toolExitSignal: toolExit?.signal ?? null,
    toolMsFromFault: toolExit ? rel(toolExit.t1) : null,
    serverRestoreBackendGoneMsFromFault: rel(restoreGoneAt),
    serverAdvisoryLockReleasedMsFromFault: rel(lockGoneAt),
    stderrTail: toolExit
      ? toolExit.stderr.trim().split('\n').slice(-3).join('\n').slice(0, 1200)
      : null,
    stdoutHasOk: toolExit ? /RESTORE_OK/.test(toolExit.stdout) : null,
    targetUnchanged: before === after,
    before,
    after,
    afterBlackholeOffView: afterView,
    diag: diagFile === null ? null : summarizeDiag(diagFile),
    timeline: timeline.map((e) => ({ ...e, t: Math.round(e.t - timeline[0].t) })),
  };
}

/**
 * ‏ملخّصُ رصدِ الضخّ: أزمنةُ الأحداثِ، وآخرُ عيّنةٍ قبلَ خروجِ الأداة، وأطولُ مدّةٍ متّصلةٍ كانَ فيها `writableNeedDrain` صادقاً.
 * الأزمنةُ من بدءِ عمليّةِ الاستعادة (‏ساعةُ العمليّةِ نفسِها)، لا من العطل.
 */
function summarizeDiag(file) {
  let lines;
  try {
    lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return { error: 'لا رصد' };
  }
  const events = lines.filter((l) => l.ev !== 'sample');
  const samples = lines.filter((l) => l.ev === 'sample');
  let longest = 0;
  let start = null;
  let maxLen = 0;
  for (const s of samples) {
    maxLen = Math.max(maxLen, s.psqlStdin?.length ?? 0);
    if (s.psqlStdin?.needDrain === true) {
      if (start === null) start = s.t;
      longest = Math.max(longest, s.t - start);
    } else start = null;
  }
  const last = samples.at(-1) ?? null;
  const at = (name, ev) => events.find((e) => e.name === name && e.ev === ev)?.t ?? null;
  const headline = {
    pgRestoreExit: at('pg_restore', 'exit'),
    pgRestoreClose: at('pg_restore', 'close'),
    psqlExit: at('psql', 'exit'),
    needDrainLongestMs: longest,
    psqlStdinMaxBytes: maxLen,
    lastNeedDrain: last?.psqlStdin?.needDrain ?? null,
    lastStdinBytes: last?.psqlStdin?.length ?? null,
    lastRestoreStdoutBytes: last?.restoreStdout?.length ?? null,
    lastPsqlState: last?.psql?.state ?? null,
    lastPsqlWchan: last?.psql?.wchan ?? null,
    lastPsqlTxQueue: last?.psql?.sockets?.map((x) => x.txQueue) ?? null,
  };
  return { file: path.basename(file), headline, events, lastSample: last, samples: samples.length };
}

function environment() {
  const sysctl = (k) => {
    try {
      return fs.readFileSync(`/proc/sys/net/ipv4/${k}`, 'utf8').trim();
    } catch {
      return null;
    }
  };
  return {
    node: process.version,
    kernel: os.release(),
    cpus: os.cpus().length,
    memGB: Math.round(os.totalmem() / 2 ** 30),
    loadavg: os.loadavg(),
    sysctl: Object.fromEntries(
      [
        'tcp_keepalive_time',
        'tcp_keepalive_intvl',
        'tcp_keepalive_probes',
        'tcp_retries2',
        'tcp_syn_retries',
      ].map((k) => [k, sysctl(k)]),
    ),
    psql: execFileSync('psql', ['--version']).toString().trim(),
  };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  fs.mkdirSync(o.out, { recursive: true });
  const env = environment();
  env.server = (
    await admin(
      `SELECT version() v, current_setting('tcp_keepalives_idle') ki, current_setting('tcp_user_timeout') ut`,
    )
  ).rows[0];
  // سلامةُ البيئة: 127.0.0.2 يصلُ الخادمَ قبلَ الانقطاع (‏لسيناريوهاتِ الانقطاعِ وحدَها).
  if (o.scenarios.some((x) => BLACKHOLE_SCENARIOS.has(x)))
    await (async () => {
      const c = new pg.Client({ connectionString: urlFor('state', BLACKHOLE_HOST) });
      await c.connect();
      await c.end();
    })();
  blackholeOff();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'xuux-probe-l78-'));
  const src = `probe_l78_src_${crypto.randomBytes(3).toString('hex')}`;
  const sp = await createDb(src);
  await up(sp, { to: 23 });
  await fillLaws(sp, o.rows, 'law-new');
  await sp.end();
  const dump = path.join(work, 'src.dump');
  await createBackup(dump, urlFor(src));
  await admin(`DROP DATABASE "${src}" WITH (FORCE)`);
  const results = [];
  try {
    for (const scenario of o.scenarios) {
      for (let rep = 1; rep <= o.repeats; rep += 1) {
        const r = await scenarioRun(scenario, dump, o, rep);
        results.push(r);
        console.log(
          JSON.stringify({
            scenario,
            rep,
            hung: r.hung,
            code: r.toolExitCode,
            toolMs: r.toolMsFromFault,
            backendGoneMs: r.serverRestoreBackendGoneMsFromFault,
            lockGoneMs: r.serverAdvisoryLockReleasedMsFromFault,
            unchanged: r.targetUnchanged,
            diag: r.diag?.headline ?? null,
            err: r.stderrTail?.split('\n').at(-1)?.slice(0, 200),
          }),
        );
      }
    }
  } finally {
    blackholeOff();
    fs.rmSync(work, { recursive: true, force: true });
    fs.writeFileSync(
      path.join(o.out, `results-${Date.now()}.json`),
      JSON.stringify({ args: o, env, results }, null, 2),
    );
  }
}

// ‏مراجعةُ A (‏F8): مقاطعةٌ يدويّةٌ لا تتركُ قاعدتَي DROP في الجدار. ومراجعةُ `WL-637` الثالثة (‏7، C L-6): رمزُ الخروجِ
// لكلِّ إشارةٍ (‏128+n)، وأداةُ الاستعادةِ الجاريةُ تُقتَلُ (‏كانت تبقى يتيمةً تعملُ على الهدف)، والخلفيّةُ الموقوفةُ تُستأنَف.
/** @type {Set<import('node:child_process').ChildProcess>} */
const liveRestores = new Set();
/** @type {Set<number>} */
const stoppedBackends = new Set();
for (const [signal, code] of /** @type {const} */ ([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
])) {
  process.once(signal, () => {
    for (const child of liveRestores) child.kill('SIGKILL');
    for (const pid of stoppedBackends) {
      try {
        execFileSync('sudo', ['-n', 'kill', '-CONT', String(pid)]);
      } catch {
        /* انتهت */
      }
    }
    blackholeOff();
    process.exit(code);
  });
}

main().then(
  () => process.exit(0),
  (e) => {
    blackholeOff();
    console.error(e);
    process.exit(1);
  },
);
