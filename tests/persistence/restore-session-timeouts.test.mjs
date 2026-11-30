// إعداداتُ الجلسةِ الموروثةُ وقفلُ الهدفِ قبلَ `COMMIT` — `WL-641` (‏`LIVE-78`، مراجعةُ `WL-637` الثالثة: 1c و3).
//
// المقيسُ قبلَ الإصلاح: ‏`ALTER ROLE … SET idle_session_timeout = '200ms'` ⇒ الخادمُ أنهى وصلةَ الإدارة (‏حاملةَ قفلِ
// `WL-627`) في منتصفِ الاستعادة (‏`FATAL: terminating connection due to idle-session timeout`)، والأداةُ أعلنت
// `[RESTORE_OK]` وخرجت 0. هنا الإعدادُ يُورَثُ عبرَ `PGOPTIONS` (‏يقرؤه libpq وnode-pg) (‏لا يمسُّ الدورَ ولا العنقود).
//
// المزامنةُ برصدِ حالِ الخادمِ لا بالنوم (‏و`pg_sleep` في الأوّلِ يُمضي حدَّ الخمولِ نفسَه): جلسةٌ على الهدفِ تُمسِكُ `ACCESS SHARE` على `state.laws` في معاملةٍ مفتوحة، فيقفُ محوُ
// الاستعادة (‏`DROP SCHEMA state CASCADE`) منتظراً قفلاً — يُرصَدُ في `pg_stat_activity` — ثمّ تُحرَّرُ الجلسة.
//
// التشغيل: DATABASE_URL=... node --test tests/persistence/restore-session-timeouts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setImmediate as nextTick } from 'node:timers/promises';
import pg from 'pg';
import { createBackup } from '../../scripts/backup.mjs';
import { assertTargetLock, psqlSessionUrl, RESTORE_ERRORS } from '../../scripts/restore.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';
import {
  l78AdminUrl,
  l78BusyTarget,
  l78Source,
  l78TargetImage,
  l78Url,
} from '../helpers/live78-restore.mjs';

const CLI = new URL('../../scripts/restore.mjs', import.meta.url).pathname;
const CLI_DEADLINE_MS = 60_000;
const LOCK_CLASS = 0x5875_7578;
/** أطولُ من حدِّ الخمولِ الموروثِ أضعافاً: وصلةُ الإدارةِ خاملةٌ طوالَ الحجبِ فيُنهيها الخادمُ لو لم يُحيَّد. */
const INHERITED_IDLE_MS = 50;

/** @param {string[]} args @param {Record<string, string>} env */
function runCli(args, env) {
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  /** @type {Promise<{ code: number | null, stdout: string, stderr: string, hung: boolean }>} */
  const done = new Promise((resolve, reject) => {
    let hung = false;
    const timer = setTimeout(() => {
      hung = true;
      child.kill('SIGKILL');
    }, CLI_DEADLINE_MS);
    timer.unref();
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, hung });
    });
  });
  return { child, done };
}

/**
 * ما تعدُ به الاستعادةُ: جداولُ `state` محتوىً وسجلُّ الهجرات. لا الصورةُ كلُّها: النسخُ يكتبُ في `fence.ddl_audit`
 * بالمصدرِ أثناءَه، وقوادحُ الأحداثِ لا تعبرُ الأرشيفَ تصميماً (‏كلاهما مقيسٌ في `backup-restore.test.mjs` — ‏`WL-608`).
 * @param {import('pg').Pool} pool
 */
async function stateImage(pool) {
  const raw = await l78TargetImage(pool);
  const digest = JSON.parse(raw.slice(0, raw.lastIndexOf('|evt=')));
  const tables = Object.entries(digest.tables).filter(([name]) => name.startsWith('state.'));
  assert.ok(tables.length > 0, 'البصمةُ بلا جداولِ state: تغيّرَ شكلُها');
  return JSON.stringify({ ledger: digest.ledger, tables });
}

/** @param {string} label */
async function productionSource(label) {
  const fixture = await l78Source(label);
  const dump = path.join(fixture.dir, 'prod.dump');
  await createBackup(dump, l78Url(fixture.source.name));
  const sourceImage = await stateImage(fixture.source.pool);
  return { fixture, dump, sourceImage };
}

/**
 * يحجبُ محوَ الاستعادةِ على الهدف: يُمسِكُ `ACCESS SHARE` على `state.laws` حتى `release()`، و`blocked()` يعودُ حينَ
 * تنتظرُ جلسةُ `xuux-restore` قفلاً في الهدف.
 * @param {string} db
 */
async function blockErase(db) {
  const holder = new pg.Client({ connectionString: l78Url(db) });
  const mon = new pg.Client({ connectionString: l78AdminUrl() });
  await holder.connect();
  await mon.connect();
  await holder.query('BEGIN');
  await holder.query('LOCK TABLE state.laws IN ACCESS SHARE MODE');
  return {
    mon,
    async blocked(/** @type {Promise<unknown>} */ exited) {
      let gone = false;
      void exited.then(() => {
        gone = true;
      });
      for (;;) {
        const r = await mon.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = $1 AND application_name = 'xuux-restore' AND wait_event_type = 'Lock'`,
          [db],
        );
        if (r.rows[0].n === 1) return true;
        if (gone) return false;
        // ‏استطلاعٌ لحالِ الخادم، لا انتظارٌ بديلٌ عن شرط: الحلقةُ تخرجُ بالشرطِ أو بخروجِ الأداة.
        await nextTick();
      }
    },
    /** حائزو قفلِ الهدفِ الاستشاريِّ وأرقامُ خلفيّاتِهم. */
    async lockHolders() {
      const r = await mon.query(
        `SELECT pid FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND objsubid = 2 AND classid = $1::bigint::oid
            AND objid = (pg_catalog.hashtext($2)::bigint & 4294967295)::oid`,
        [LOCK_CLASS, db],
      );
      return r.rows.map((x) => Number(x.pid));
    },
    async release() {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end().catch(() => undefined);
    },
    async end() {
      await this.release();
      await mon.end().catch(() => undefined);
    },
  };
}

/**
 * ينتظرُ انتهاءَ خلفيّةٍ بعدَ إنهائها (‏الخادمُ يُحرِّرُ أقفالَها عندَ خروجِها). استطلاعٌ بشرطٍ لا نوم.
 * @param {pg.Client} mon @param {number} pid
 */
async function backendGone(mon, pid) {
  for (let i = 0; i < 100_000; i++) {
    const r = await mon.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1', [
      pid,
    ]);
    if (r.rows[0].n === 0) return;
    await nextTick();
  }
  throw new Error(`الخلفيّةُ ${pid} لم تنتهِ`);
}

test(
  'WL-641 LIVE-78: idle_session_timeout موروثٌ لا يُنهي وصلةَ الإدارةِ أثناءَ الاستعادة — القفلُ ممسوكٌ والنتيجةُ RESTORE_OK',
  { skip: skipWithoutDatabase, timeout: 90_000 },
  async () => {
    const { fixture, dump, sourceImage } = await productionSource('l78ist');
    const target = await l78BusyTarget('l78istt');
    const gate = await blockErase(target.name);
    try {
      const run = runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: l78AdminUrl(),
        PGOPTIONS: `-c idle_session_timeout=${INHERITED_IDLE_MS}`,
      });
      if (!(await gate.blocked(run.done))) {
        const early = await run.done;
        assert.fail(
          `المحوُ لم يقفْ منتظراً — خرجت الأداةُ ${early.code}:\n${early.stdout}\n${early.stderr}`,
        );
      }
      // ‏وصلةُ الإدارةِ خاملةٌ الآن. الشرطُ هنا مرورُ الزمنِ نفسِه (‏حدُّ الخمولِ يُطلَقُ بالوقت)، فيُنتظَرُ عشرونَ ضعفاً
      // بساعةِ الخادمِ (‏`pg_sleep` على وصلةِ المراقبة) ثمّ يُفحَصُ أنّ الحائزَ نفسَه حيّ.
      const [holder] = await gate.lockHolders();
      assert.ok(holder !== undefined, 'قفلُ الهدفِ غيرُ ممسوكٍ أثناءَ الحجب');
      await gate.mon.query('SELECT pg_sleep($1)', [(INHERITED_IDLE_MS * 20) / 1000]);
      assert.deepEqual(
        await gate.lockHolders(),
        [holder],
        'وصلةُ الإدارةِ أُنهِيَت بحدِّ الخمولِ الموروث فتحرّرَ القفل',
      );
      await gate.release();
      const r = await run.done;
      assert.equal(r.hung, false, 'الأداةُ عُلِّقت');
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /\[RESTORE_OK\]/u);
      assert.equal(await stateImage(target.pool), sourceImage, 'الهدفُ لا يطابقُ المصدر');
    } finally {
      await gate.end();
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-641 LIVE-78: فقدُ وصلةِ الإدارةِ قبلَ COMMIT ⇒ RESTORE_TARGET_LOCK_LOST، لا COMMIT، والهدفُ كما كان',
  { skip: skipWithoutDatabase, timeout: 90_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78ll');
    const target = await l78BusyTarget('l78llt');
    const gate = await blockErase(target.name);
    try {
      const before = await l78TargetImage(target.pool);
      const run = runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: l78AdminUrl(),
      });
      if (!(await gate.blocked(run.done))) {
        const early = await run.done;
        assert.fail(
          `المحوُ لم يقفْ منتظراً — خرجت الأداةُ ${early.code}:\n${early.stdout}\n${early.stderr}`,
        );
      }
      const [holder] = await gate.lockHolders();
      assert.ok(holder !== undefined, 'قفلُ الهدفِ غيرُ ممسوك');
      await gate.mon.query('SELECT pg_terminate_backend($1)', [holder]);
      await backendGone(gate.mon, holder);
      assert.deepEqual(await gate.lockHolders(), []);
      await gate.release();
      const r = await run.done;
      assert.equal(r.hung, false, 'الأداةُ عُلِّقت');
      assert.notEqual(r.code, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /\[RESTORE_OK\]/u, 'أُعلِنَ النجاحُ وقفلُ الهدفِ مفقود');
      assert.match(r.stderr, /⛔ \[RESTORE_TARGET_LOCK_LOST\]/u, r.stderr);
      assert.equal(await l78TargetImage(target.pool), before, 'الهدفُ تغيّرَ بلا قفل');
    } finally {
      await gate.end();
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-641 LIVE-78: statement_timeout موروثٌ أقصرُ من حدِّ القفل ⇒ RESTORE_TARGET_BUSY لا 57014، والهدفُ لم يُلمَس',
  { skip: skipWithoutDatabase, timeout: 60_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78stt');
    const target = await l78BusyTarget('l78sttt');
    // ‏القفلُ الاستشاريُّ لكلِّ قاعدة: الأداةُ تحجزُ في قاعدةِ الإدارة `postgres`.
    const other = new pg.Client({ connectionString: l78Url('postgres') });
    await other.connect();
    try {
      const before = await l78TargetImage(target.pool);
      await other.query('SELECT pg_advisory_lock($1, hashtext($2))', [LOCK_CLASS, target.name]);
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: l78AdminUrl(),
        PGOPTIONS: '-c statement_timeout=100',
        RESTORE_TARGET_LOCK_TIMEOUT_MS: '1500',
      }).done;
      assert.equal(r.hung, false);
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, /⛔ \[RESTORE_TARGET_BUSY\]/u, r.stderr);
      assert.equal(await l78TargetImage(target.pool), before);
    } finally {
      await other.end().catch(() => undefined);
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-641: ‏`options` بفراغٍ في DATABASE_URL يصلُ psql كما هو (‏لا `+`) — الاستعادةُ تنجح',
  { skip: skipWithoutDatabase, timeout: 90_000 },
  async () => {
    const { fixture, dump, sourceImage } = await productionSource('l78opt');
    const target = await l78BusyTarget('l78optt');
    try {
      // ‏قبلَ الإصلاح: ‏`URLSearchParams` أعادَ ترميزَ `%20` بـ`+` ⇒ ‏`unrecognized configuration parameter "+work_mem"`.
      const url = new URL(l78AdminUrl());
      const sep = url.search === '' ? '?' : '&';
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: `${url.toString()}${sep}options=${encodeURIComponent('-c work_mem=8MB')}`,
      }).done;
      assert.equal(r.hung, false, 'الأداةُ عُلِّقت');
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /\[RESTORE_OK\]/u);
      assert.equal(await stateImage(target.pool), sourceImage, 'الهدفُ لا يطابقُ المصدر');
    } finally {
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test('WL-641: عنوانُ جلسةِ psql يُبقي نصَّ الاستعلامِ حرفيّاً (‏`%20` و`+`) ويُلحِقُ الحدودَ واسمَ التطبيق', () => {
  const url = psqlSessionUrl(
    'postgresql://u:p@h:5432/d?options=-c%20work_mem%3D8MB&x=a+b&keepalives_idle=30&application_name=other',
  );
  const raw = url.search.slice(1).split('&');
  assert.ok(raw.includes('options=-c%20work_mem%3D8MB'), url.search);
  assert.ok(raw.includes('x=a+b'), `‏+ حرفيٌّ أُفسِد: ${url.search}`);
  assert.ok(raw.includes('keepalives_idle=30'), 'ما ضبطَه المشغِّلُ طُغِيَ عليه');
  assert.ok(!raw.includes('keepalives_idle=10'), url.search);
  assert.deepEqual(
    raw.filter((pair) => pair.startsWith('application_name=')),
    ['application_name=xuux-restore'],
  );
  for (const key of ['keepalives=1', 'keepalives_interval=5', 'keepalives_count=3']) {
    assert.ok(raw.includes(key), `${key} غائب: ${url.search}`);
  }
  assert.ok(raw.some((pair) => /^tcp_user_timeout=\d+$/u.test(pair)));
  assert.ok(raw.some((pair) => /^connect_timeout=\d+$/u.test(pair)));
});

test(
  'WL-641 (‏مراجعة S-1): شرطُ `assertTargetLock` نفسُه — قفلُ هذه الجلسةِ لهذا الاسمِ وحدَه يُجيز',
  { skip: skipWithoutDatabase },
  async () => {
    const mine = new pg.Client({ connectionString: l78Url('postgres') });
    const other = new pg.Client({ connectionString: l78Url('postgres') });
    await mine.connect();
    await other.connect();
    const name = `wl641_pred_${process.pid}`;
    const lock = (/** @type {pg.Client} */ c, /** @type {string} */ n) =>
      c.query('SELECT pg_advisory_lock($1, hashtext($2))', [LOCK_CLASS, n]);
    const lost = (/** @type {any} */ e) => e?.code === RESTORE_ERRORS.TARGET_LOCK_LOST;
    try {
      await assert.rejects(assertTargetLock(mine, name), lost, 'بلا قفلٍ أجازَ');
      await lock(other, name);
      await assert.rejects(assertTargetLock(mine, name), lost, 'قفلُ جلسةٍ أخرى أجاز');
      await other.query('SELECT pg_advisory_unlock_all()');
      await lock(mine, `${name}_x`);
      await assert.rejects(assertTargetLock(mine, name), lost, 'قفلُ اسمٍ آخرَ أجاز');
      // ‏قفلٌ بصنفٍ آخر، وقفلٌ بالصيغةِ ذاتِ المفتاحِ الواحد (‏bigint ⇒ objsubid = 1) بالقيمتينِ نفسَيهما: لا يُجيزان.
      await mine.query('SELECT pg_advisory_lock($1, hashtext($2))', [LOCK_CLASS + 1, name]);
      await assert.rejects(assertTargetLock(mine, name), lost, 'قفلُ صنفٍ آخرَ أجاز');
      await mine.query('SELECT pg_advisory_unlock_all()');
      await mine.query(
        'SELECT pg_advisory_lock(($1::bigint << 32) | (hashtext($2)::bigint & 4294967295))',
        [LOCK_CLASS, name],
      );
      await assert.rejects(assertTargetLock(mine, name), lost, 'قفلُ المفتاحِ الواحدِ أجاز');
      await mine.query('SELECT pg_advisory_unlock_all()');
      // ‏أسماءٌ خاصّةٌ بهذه العمليّة (‏لا 'state' ولا 'postgres' فلا تصطدمُ بقفلِ استعادةٍ حقيقيّة) تجزئتُها سالبةٌ وموجبة:
      // ‏أوّلُ اسمٍ سالبٍ وأوّلُ موجبٍ من سلسلةٍ حتميّة.
      const picked = await mine.query(
        `SELECT (array_agg(n ORDER BY i) FILTER (WHERE hashtext(n) < 0))[1] AS neg,
                (array_agg(n ORDER BY i) FILTER (WHERE hashtext(n) >= 0))[1] AS pos
           FROM (SELECT i, $1 || '_s' || i AS n FROM generate_series(0, 63) i) q`,
        [name],
      );
      const sample = [name, picked.rows[0].neg, picked.rows[0].pos];
      for (const n of sample) {
        await lock(mine, n);
        await assertTargetLock(mine, n);
      }
      const signs = await mine.query(
        `SELECT bool_or(hashtext(n) < 0) AS neg, bool_or(hashtext(n) >= 0) AS pos
           FROM unnest($1::text[]) n`,
        [sample],
      );
      assert.deepEqual(signs.rows[0], { neg: true, pos: true }, 'العيّنةُ لا تغطّي الإشارتين');
      await mine.query('SELECT pg_advisory_unlock_all()');
      await assert.rejects(assertTargetLock(mine, name), lost, 'بعدَ التحريرِ أجاز');
    } finally {
      await mine.end();
      await other.end();
    }
  },
);
