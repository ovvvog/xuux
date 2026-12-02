#!/usr/bin/env node
// @ts-nocheck — أداةُ قياسٍ تُشغَّلُ يدوياً لا وحدةٌ تُستدعى (‏`WL-654`): سجلّاتُها كائناتٌ حرّةُ الشكلِ تُكتَبُ JSON خامّاً.
/**
 * ‏`WL-654` (‏`LIVE-78`، مراجعةُ #662 البندُ 3): **أطولُ عبارةٍ مفردةٍ** في `restore` على بياناتٍ كبيرة — هي ما يحدُّه
 * `RESTORE_STEP_TIMEOUT_MS` (‏حدُّ ردِّ كلِّ عبارةٍ خارجَ الضخّ، وحدُّ الخمولِ تحتَ ضغطِ الرجوعِ داخلَه: عبارةٌ لا تقرأُ مدخلَ
 * psql). `COPY` ليسَ منها: بياناتُه تتدفّقُ فالتقدّمُ مستمرّ.
 *
 * **الطريقة:** مصدرٌ بكلِّ الهجراتِ وجدولٍ كبيرٍ بشكلِ `state.memories` (‏مفتاحٌ، مفتاحٌ أجنبيّ، خمسةُ فهارسَ ثانويّة، حمولةٌ
 * ≈ `--payload` بايت) بـ`--rows` صفّ؛ نسخٌ بالأداةِ الحقيقيّة؛ استعادةٌ بالأداةِ الحقيقيّة (‏`scripts/restore.mjs`) إلى قاعدةٍ
 * فارغةٍ ضُبِطَ لها `log_min_duration_statement = 0` (‏superuser عبرَ `sudo -u postgres psql`)، فمدّةُ كلِّ عبارةٍ من الخادمِ
 * نفسِه (‏سجلُّه، `--log`) لا من تقديرٍ في العميل.
 *
 * **قياسٌ لا اختبار:** لا يُشغَّلُ في `npm test`. يتطلّبُ `sudo -n -u postgres` وسجلَّ الخادمِ مقروءاً بـ`sudo`.
 *
 * التشغيل: DATABASE_URL=postgresql://state:state@127.0.0.1:5432/state \
 *   node scripts/bench/restore-step-durations.mjs --rows 1000000 --payload 200 --port 5432 \
 *        --log /var/log/postgresql/postgresql-18-main.log --out /tmp/wl654-steps.jsonl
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const rows = Number(opt('rows', '100000'));
const payload = Number(opt('payload', '200'));
const port = String(opt('port', '5432'));
const logFile = String(opt('log', '/var/log/postgresql/postgresql-18-main.log'));
const out = String(opt('out', '/tmp/wl654-steps.jsonl'));
const base = process.env.DATABASE_URL;
if (!base) throw new Error('DATABASE_URL مطلوب');

const tag = crypto.randomBytes(3).toString('hex');
const src = `wl654_src_${tag}`;
const dst = `wl654_dst_${tag}`;
const url = (db) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};
const superSql = (sql) =>
  execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-X', '-q', '-At', '-p', port, '-c', sql], {
    encoding: 'utf8',
    cwd: '/',
  });
const emit = (row) => {
  const r = { rows, payload, ...row };
  fs.appendFileSync(out, `${JSON.stringify(r)}\n`);
  process.stderr.write(`${JSON.stringify(r)}\n`);
};

const admin = new pg.Client({ connectionString: base });
await admin.connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl654-steps-'));
try {
  await admin.query(`CREATE DATABASE ${src}`);
  await admin.query(`CREATE DATABASE ${dst}`);
  const pool = new pg.Pool({ connectionString: url(src), max: 2 });
  let t = Date.now();
  await up(pool);
  await pool.query(`CREATE TABLE state.wl654_parent (id bigint PRIMARY KEY, name text NOT NULL)`);
  await pool.query(
    `INSERT INTO state.wl654_parent SELECT g, 'agent-' || g FROM generate_series(1, 100) g`,
  );
  await pool.query(`CREATE TABLE state.wl654_big (
      id bigint PRIMARY KEY,
      agent_id bigint NOT NULL REFERENCES state.wl654_parent (id),
      k integer NOT NULL,
      at timestamptz NOT NULL,
      tag text NOT NULL,
      payload text NOT NULL)`);
  await pool.query(`INSERT INTO state.wl654_big
      SELECT g, 1 + g % 100, g % 100000, timestamptz '2026-01-01' + g * interval '1 second',
             'tag-' || (g % 5000), repeat(md5(g::text), ${Math.max(1, Math.ceil(payload / 32))})
        FROM generate_series(1, ${rows}) g`);
  for (const cols of ['agent_id', 'k', 'at', 'tag', 'agent_id, at']) {
    await pool.query(`CREATE INDEX ON state.wl654_big (${cols})`);
  }
  await pool.query('ANALYZE');
  const sourceBytes = Number(
    (await pool.query('SELECT pg_database_size(current_database()) AS s')).rows[0].s,
  );
  await pool.end();
  emit({ phase: 'source', ms: Date.now() - t, sourceBytes });

  const dump = path.join(dir, 'prod.dump');
  t = Date.now();
  await createBackup(dump, url(src));
  emit({ phase: 'backup', ms: Date.now() - t, dumpBytes: fs.statSync(dump).size });

  superSql(`ALTER DATABASE ${dst} SET log_min_duration_statement = 0`);
  const logStart = Number(
    execFileSync('sudo', ['-n', 'stat', '-c', '%s', logFile], { encoding: 'utf8' }),
  );
  t = Date.now();
  const r = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(root, 'scripts/restore.mjs'), dump, '--database', dst],
      {
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let so = '';
    let se = '';
    child.stdout.on('data', (c) => (so += c));
    child.stderr.on('data', (c) => (se += c));
    child.on('close', (code) => resolve({ code, so, se }));
  });
  const restoreMs = Date.now() - t;
  const log = execFileSync('sudo', ['-n', 'tail', '-c', `+${logStart + 1}`, logFile], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  /** @type {{ ms: number, kind: string, text: string }[]} */
  const statements = [];
  for (const line of log.split('\n')) {
    if (!line.includes(`@${dst} `)) continue;
    const m = /duration: ([0-9.]+) ms {2}(?:statement|execute [^:]*): (.*)$/u.exec(line);
    if (m === null) continue;
    const text = m[2].replace(/\s+/gu, ' ').slice(0, 120);
    statements.push({ ms: Number(m[1]), kind: /^COPY /u.test(text) ? 'copy' : 'stmt', text });
  }
  statements.sort((a, b) => b.ms - a.ms);
  const stmts = statements.filter((s) => s.kind === 'stmt');
  emit({
    phase: 'restore',
    code: r.code,
    ms: restoreMs,
    ok: /\[RESTORE_OK\]/u.test(r.so),
    logged: statements.length,
    maxStmtMs: stmts[0]?.ms ?? null,
    copyMs: statements.filter((s) => s.kind === 'copy').reduce((a, s) => a + s.ms, 0),
    top: stmts.slice(0, 12),
    tail: r.code === 0 ? '' : `${r.so}\n${r.se}`.slice(-600),
  });
} finally {
  for (const db of [src, dst]) {
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => undefined);
  }
  await admin.end();
  fs.rmSync(dir, { recursive: true, force: true });
}
