// ‏أدواتُ اختباراتِ وصلةِ الإدارةِ وحارسِ الضخّ (‏`WL-637`، `WL-651`) — مشتركةٌ بينَ
// `tests/persistence/restore-admin-partition.test.mjs` و`tests/persistence/restore-stall.test.mjs`.
// ‏`WL-651`: فُصِلت لأنّ الملفَّ الواحدَ تجاوزَ حدَّ الملفِّ في CI (‏`--test-timeout=120000`، محلّيّاً 107 ث) — لا رفعَ للحدّ.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { createBackup } from '../../scripts/backup.mjs';
import { resolvePgTool } from '../../scripts/lib/pg-tools.mjs';
import { l78AdminUrl, l78Source, l78Url } from './live78-restore.mjs';

export const CLI = new URL('../../scripts/restore.mjs', import.meta.url).pathname;
/** حدُّ انتظارِ الأداة: أضعافُ مجموعِ الحدودِ المضبوطةِ أدناه، وأقلُّ كثيراً من «بلا حدّ». */
export const CLI_DEADLINE_MS = 45_000;
export const LIMITS_ENV = {
  RESTORE_IDLE_TX_TIMEOUT_MS: '3000',
  RESTORE_COMMIT_ACK_TIMEOUT_MS: '4000',
  RESTORE_STEP_TIMEOUT_MS: '8000',
  RESTORE_CONNECT_TIMEOUT_MS: '3000',
};
export const COMMIT_PATTERN = 'COMMIT;\u0000';
export const LOCK_CLASS = 0x5875_7578;

/** مجموعاتُ الأدواتِ الحيّة: تُقتَلُ عندَ خروجِ المُشغِّل (‏مراجعةُ `WL-637` الثالثة، 6 — كانت تنجو Ctrl-C). */
// ‏`SIGKILL` للمُشغِّلِ لا يُلتقَط — حدٌّ معلَن؛ وما ينجو يُنهي نفسَه بحدودِ الأداة.
const liveGroups = new Set();
const killLiveGroups = () => {
  for (const pid of liveGroups) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* خرجت */
    }
  }
};
process.on('exit', killLiveGroups);
for (const [signal, code] of /** @type {const} */ ([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
])) {
  process.once(signal, () => {
    killLiveGroups();
    process.exit(code);
  });
}

/**
 * ‏`WL-654`: أعضاءُ مجموعةِ العمليّاتِ `pgid` الأحياءُ (‏لا الزومبي) من `/proc` — `pid:comm`. خارجَ Linux قائمةٌ فارغة.
 * @param {number} pgid
 * @returns {string[]}
 */
export function groupMembers(pgid) {
  /** @type {string[]} */
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return out;
  }
  for (const name of entries) {
    if (!/^\d+$/u.test(name)) continue;
    let stat;
    try {
      stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
    } catch {
      continue;
    }
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).split(' ');
    if (Number(fields[2]) === pgid && fields[0] !== 'Z') {
      out.push(`${name}:${stat.slice(stat.indexOf('(') + 1, close)}`);
    }
  }
  return out;
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} env
 * @param {number} [deadlineMs]
 */
export function runCli(args, env, deadlineMs = CLI_DEADLINE_MS) {
  // ‏مجموعةُ عمليّاتٍ مستقلّة (‏مراجعةُ A، F7): عندَ الحدِّ يُقتَلُ psql و`pg_restore` المُغلَّفُ معها، لا الأداةُ وحدَها.
  // ‏`WL-654`: ‏`TMPDIR` خاصٌّ بكلِّ تشغيلةٍ (‏ما لم يُمرَّر) ليُرى ما تركته الأداةُ من مجلّداتِ `xuux-restore-*` هي وحدَها.
  const tmp = env['TMPDIR'] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'xuux-wl654-cli-'));
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env, TMPDIR: tmp },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  if (child.pid !== undefined) liveGroups.add(child.pid);
  const killGroup = () => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* المجموعةُ خرجت */
    }
  };
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    stdout += c;
  });
  child.stderr.on('data', (c) => {
    stderr += c;
  });
  const started = Date.now();
  /** @type {Promise<{ code: number | null, stdout: string, stderr: string, ms: number, hung: boolean, leftover: string[], tmpLeft: string[] }>} */
  return new Promise((resolve, reject) => {
    let hung = false;
    /** @type {string[]} */
    let leftover = [];
    /** @type {string[]} */
    let tmpLeft = [];
    const timer = setTimeout(() => {
      hung = true;
      killGroup();
    }, deadlineMs);
    timer.unref();
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      // ‏`WL-654`: ما بقيَ حيّاً من مجموعةِ الأداةِ عندَ خروجِها (‏psql/`pg_restore`) يُسجَّلُ **قبلَ** القتلِ الوقائيّ، فلا يُخفيه.
      leftover = child.pid === undefined ? [] : groupMembers(child.pid);
      killGroup();
      tmpLeft = fs.readdirSync(tmp).filter((name) => name.startsWith('xuux-restore'));
      if (env['TMPDIR'] === undefined) fs.rmSync(tmp, { recursive: true, force: true });
      if (child.pid !== undefined) liveGroups.delete(child.pid);
      resolve({ code, stdout, stderr, ms: Date.now() - started, hung, leftover, tmpLeft });
    });
  });
}

/** @param {string} label */
export async function productionSource(label) {
  const fixture = await l78Source(label);
  const dump = path.join(fixture.dir, 'prod.dump');
  await createBackup(dump, l78Url(fixture.source.name));
  return { fixture, dump };
}

/** حائزو القفلِ الاستشاريِّ لهدفٍ وجلساتُ الاستعادةِ الحيّة — من الخادمِ مباشرةً. @param {string} db */
export async function serverState(db) {
  const admin = new pg.Client({ connectionString: l78AdminUrl() });
  await admin.connect();
  try {
    const lock = await admin.query(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND classid = $1::oid
          AND objid = (pg_catalog.hashtext($2)::bigint & 4294967295)::oid`,
      [LOCK_CLASS, db],
    );
    const sessions = await admin.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND application_name = 'xuux-restore'`,
      [db],
    );
    return { lockHolders: lock.rows[0].n, restoreSessions: sessions.rows[0].n };
  } finally {
    await admin.end();
  }
}

/** @param {() => Promise<boolean>} cond @param {number} ms */
export async function until(cond, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return cond();
}

/** @param {{ hung: boolean, code: number | null, stdout: string, stderr: string, leftover?: string[], tmpLeft?: string[] }} r */
export function assertBoundedFailure(r) {
  assert.equal(r.hung, false, `الأداةُ معلّقةٌ ${CLI_DEADLINE_MS} ms بلا حدّ:\n${r.stderr}`);
  assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stdout, /RESTORE_OK/u);
  // ‏`WL-654`: لا psql ولا `pg_restore` يتيمٌ بعدَ خروجِ الأداة (‏كانَ القتلُ الوقائيُّ في `runCli` يُخفيه).
  assert.deepEqual(
    r.leftover ?? [],
    [],
    `عمليّاتٌ باقيةٌ من مجموعةِ الأداةِ بعدَ خروجِها:\n${r.stderr}`,
  );
  assert.deepEqual(
    r.tmpLeft ?? [],
    [],
    `مجلّدُ استعادةٍ مؤقّتٌ باقٍ بعدَ خروجِ الأداة:\n${r.stderr}`,
  );
}

/**
 * ‏`pg_restore` مُغلَّف: `--list`/`--version` تمرُّ كما هي؛ والضخُّ (‏`--file -`) يُنفَّذُ بـ`body`.
 * @param {string} dir
 * @param {string} body سطورُ sh؛ `$REAL` الأداةُ الحقيقيّة و`"$@"` معاملاتُها.
 */
export function wrappedRestoreTool(dir, body) {
  const real = resolvePgTool('pg_restore');
  const file = path.join(dir, 'pg_restore');
  fs.writeFileSync(
    file,
    `#!/bin/sh\nREAL=${JSON.stringify(real)}\ncase " $* " in *" --file "*) ;; *) exec "$REAL" "$@" ;; esac\n${body}\n`,
    { mode: 0o755 },
  );
  return file;
}
