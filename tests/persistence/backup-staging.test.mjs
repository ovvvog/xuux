/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07: الجدولُ المرحليُّ ولقطةُ النسخ والتحقّقُ من البيان (‏WL-591، WL-592، WL-594، WL-598).
 *
 * جزءٌ من `tests/persistence/backup-restore.test.mjs` قبلَ قسمتِه في `WL-672` (`LIVE-82`): الاختباراتُ هنا منقولةٌ
 * حرفيّاً بترتيبِها، والعُدّةُ المشتركةُ في `tests/helpers/backup-restore-harness.mjs`. يجري في بقيّةِ الحزمةِ بمهلةِ
 * ملفٍّ 120 ث (‏لا في استثناءِ `WL-601`)، وكلُّ اختبارٍ يحملُ `PER_TEST_TIMEOUT_MS` (‏60 ث) صراحةً كما كان.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import pg from 'pg';
import { harness } from '../helpers/fence-harness.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import { createIsolatedDatabase, skipWithoutDatabase } from '../helpers/pg.mjs';
import {
  ROOT,
  BACKUP_SCRIPT,
  RESTORE_SCRIPT,
  STATE_SCHEMA,
  PER_TEST_TIMEOUT_MS,
  runNode,
  quoteIdent,
  databaseUrlFor,
  contentsDigest,
  fenceSchemaPresent,
  stateRowCounts,
  seedEveryTable,
  seededBackup,
  editManifest,
  dumpWrapper,
  stagingLeftovers,
  installDdlLog,
  stagingCreations,
  writeLedgerGapHook,
  stagingTablesIn,
  assertForceRefused,
  fenceState,
  registerGoldenIntactCheck,
} from '../helpers/backup-restore-harness.mjs';

/** @typedef {import('../helpers/backup-restore-harness.mjs').CommandResult} CommandResult */

registerGoldenIntactCheck();

for (const [
  label,
  behaviour,
  expectCode,
] of /** @type {Array<[string, { exitCode?: number }, string | null]>} */ ([
  ['مع فشلِ `pg_dump` برمز 3', { exitCode: 3 }, 'BACKUP_COMMAND_FAILED'],
  ['مع نجاحِ `pg_dump`', {}, null],
])) {
  test(
    `WL-592: تعذّرُ حذفِ الجدولِ المرحليِّ ${label} لا يحجبُ الخطأَ ولا يُنتجُ بياناً`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const source = await createIsolatedDatabase('dropfail');
      const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-dropfail-')));
      const dump = path.join(dir, 'state.dump');
      try {
        await up(source.pool);
        await source.pool.query(`
          CREATE FUNCTION public.wl592_refuse_drop() RETURNS event_trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF EXISTS (SELECT 1 FROM pg_event_trigger_dropped_objects()
                       WHERE object_identity LIKE 'state.\\_\\_backup\\_%') THEN
              RAISE EXCEPTION 'wl592: drop refused';
            END IF;
          END $$;
          CREATE EVENT TRIGGER wl592_refuse_drop ON sql_drop
            EXECUTE FUNCTION public.wl592_refuse_drop();
        `);
        const { wrapper } = await dumpWrapper(dir, behaviour);
        const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name), {
          PG_DUMP: wrapper,
        });
        assert.equal(backup.code, 1, backup.stdout);
        assert.doesNotMatch(backup.stdout, /BACKUP_CREATED/);
        assert.equal(
          fs.existsSync(`${dump}.manifest.json`),
          false,
          'كُتبَ بيانٌ وجدولٌ مرحليٌّ باقٍ',
        );
        assert.match(backup.stderr, /wl592: drop refused/);
        const leftovers = await stagingLeftovers(source.pool);
        assert.equal(leftovers.length, 1);
        if (expectCode !== null) {
          assert.match(backup.stderr, new RegExp(`\\[${expectCode}\\]`));
        }
        // الاسمُ الباقي مُسمّىً في الخطأ كي يُزالَ يدوياً — في المسارَين (‏ملاحظةُ المراجعةِ N2).
        assert.ok(backup.stderr.includes(`state.${leftovers[0]}`), backup.stderr);
      } finally {
        await source.drop();
      }
    },
  );
}

// ‏`WL-592` (‏ملاحظةُ المراجعةِ N3): الإنشاءُ والنسخُ كانا عبارتَين مستقلّتَين خارجَ نطاقِ التنظيف،
// ففشلُ `INSERT` بعدَ `CREATE` يُبقي الجدولَ المرحليَّ في `state` — فينتقلُ إلى كلِّ نسخةٍ لاحقة.
for (const [
  label,
  breakLedger,
] of /** @type {Array<[string, (pool: import('pg').Pool) => Promise<void>]>} */ ([
  [
    'دفترُ الهجراتِ غائب',
    async (pool) => {
      await pool.query('DROP TABLE public.schema_migrations');
    },
  ],
  [
    'صفٌّ في الدفترِ يخرقُ قيدَ الجدولِ المرحليّ',
    async (pool) => {
      await pool.query(
        'ALTER TABLE public.schema_migrations DROP CONSTRAINT schema_migrations_checksum_check',
      );
      await pool.query("UPDATE public.schema_migrations SET checksum = 'x' WHERE version = 1");
    },
  ],
])) {
  test(
    `WL-592: فشلُ نسخِ الدفترِ إلى الجدولِ المرحليّ (‏${label}) لا يُبقي جدولاً ولا بياناً`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const source = await createIsolatedDatabase('stagefail');
      const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-stagefail-')));
      const dump = path.join(dir, 'state.dump');
      try {
        await up(source.pool);
        await breakLedger(source.pool);
        await installDdlLog(source.pool);
        const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name));
        assert.equal(backup.code, 1, backup.stdout);
        assert.doesNotMatch(backup.stdout, /BACKUP_CREATED/);
        // الخطأُ الأصليُّ وحدَه: لا حذفَ لجدولٍ لم يُلتزَم إنشاؤه يُلحِقُ خطأً زائفاً.
        assert.doesNotMatch(backup.stderr, /تعذّرَ حذفُ الجدولِ المرحليِّ/);
        assert.equal(fs.existsSync(`${dump}.manifest.json`), false, 'كُتبَ بيانٌ لنسخةٍ فاشلة');
        assert.deepEqual(await stagingLeftovers(source.pool), [], 'بقيَ جدولٌ مرحليٌّ في state');
        // قادحُ `ddl_command_end` يجري داخلَ المعاملة: إنشاءٌ أُلغيَ لا يُسجَّل؛ فالفراغُ هنا
        // يعني أنّ الإنشاءَ لم يُلتزَم قطّ — لا أنّه التُزِمَ ثمّ حُذف.
        assert.deepEqual(await stagingCreations(source.pool), [], 'التُزِمَ إنشاءُ جدولٍ مرحليّ');
      } finally {
        await source.drop();
      }
    },
  );
}

// ‏`WL-592` (‏الطفرةُ B2): البيانُ والنسخةُ لقطةٌ واحدة **ما بينَ تصديرِ اللقطةِ وقراءةِ العدّادات**.
// اختبارُ `LIVE-45 (هـ)` يحقنُ الكتابةَ بعدَ قراءةِ العدّاداتِ (‏في مُغلِّفِ `pg_dump`) فلا يرى
// استبدالَ `REPEATABLE READ` بـ`BEGIN`: في `READ COMMITTED` تأخذُ كلُّ عبارةٍ لقطةً جديدة.
// والحقنُ هنا حتميٌّ بقفلٍ لا بتوقيت ولا بخطّافٍ في الأداة: جلسةٌ تحجزُ `state.agents` بقفلٍ
// حصريٍّ وتُدخِلُ صفّاً في `state.events` ولا تلتزم؛ فيُصدِّرُ النسخُ لقطتَه ثمّ يقفُ عندَ عدِّ
// ‏`agents`؛ ويُلتزَمُ الصفُّ وهو واقفٌ (‏مقيسٌ من `pg_locks`)، ثمّ يُعَدُّ `events` بعدَه أبجديّاً.
test(
  'WL-592 (B2): كتابةٌ مُلتزَمةٌ بينَ تصديرِ اللقطةِ وقراءةِ العدّاداتِ لا تفصلُ البيانَ عن النسخة — حتميّاً بقفل',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('lockgapsrc');
    const target = await createIsolatedDatabase('lockgapdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-lockgap-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const locker = await source.pool.connect();
      /** @type {Promise<CommandResult> | undefined} */
      let pending;
      let startedAt = 0n;
      try {
        await locker.query('BEGIN');
        await locker.query('LOCK TABLE state.agents IN ACCESS EXCLUSIVE MODE');
        await locker.query(
          `INSERT INTO state.events (event_id, type, actor, payload, hash, occurred_at)
           VALUES ('snapshot-lockgap', 'backup.lockgap', 'agent-001', '{}'::jsonb, $1, now())`,
          ['f'.repeat(64)],
        );
        startedAt = process.hrtime.bigint();
        pending = runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
        // الشبّاكُ مقيسٌ لا مفترَض: النسخُ واقفٌ على قفلِ `agents` (‏أي صدّرَ لقطتَه وبدأَ العدّ).
        let waiting = false;
        for (let i = 0; i < 600 && !waiting; i += 1) {
          const probe = await source.pool.query(
            `SELECT count(*)::int AS n FROM pg_locks
             WHERE NOT granted AND relation = 'state.agents'::regclass`,
          );
          waiting = Number(/** @type {Record<string, unknown>} */ (probe.rows[0])['n']) > 0;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(waiting, 'النسخُ لم يقفْ على قفلِ state.agents — الشبّاكُ لم يُقَس');
        await locker.query('COMMIT');
      } finally {
        locker.release();
      }
      const backup = await pending;
      const elapsedMs = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
      assert.equal(backup?.code, 0, backup?.stderr);
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      // ‏`durationMs` مدّةُ هذا النسخِ لا رقمٌ صحيحٌ أيّاً كان (‏طفرةُ «بدءُ التوقيتِ من الصفر»):
      // لا يزيدُ على الزمنِ المقيسِ من خارجِ العمليّة، والنسخُ وقفَ على القفلِ فعلاً فلا يكونُ صفراً.
      assert.ok(
        manifest.durationMs > 0 && manifest.durationMs <= elapsedMs,
        `durationMs=${manifest.durationMs} خارجَ [1, ${elapsedMs}]`,
      );
      // البيانُ من اللقطةِ المُصدَّرة: الصفُّ المُلتزَمُ بعدَها ليس فيه.
      assert.equal(manifest.rowCounts.events, 1);
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, `${restore.stdout}\n${restore.stderr}`);
      assert.deepEqual(await stateRowCounts(target.pool), manifest.rowCounts);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

// ‏`WL-592` (‏الطفرةُ B28): انقطاعُ اتصالِ النسخِ أثناءَ `pg_dump` — فشلٌ حقيقيٌّ لا خطّافٌ في الأداة.
// المُغلِّفُ يقطعُ اتّصالَ الأداةِ بالقاعدةِ (‏`pg_terminate_backend`) ثمّ يُنادي `pg_dump` الحقيقيَّ
// فيرفضُ لقطةً ماتت معاملتُها. فيفشلُ `ROLLBACK` على العميلِ الميّت، والحذفُ يجري على اتصالٍ
// جديد: الخطأُ الأصليُّ هو المرميّ ولا جدولَ مرحليٌّ يبقى.
test(
  'WL-592 (B28): انقطاعُ الاتصالِ أثناءَ `pg_dump` ⇒ BACKUP_COMMAND_FAILED بلا جدولٍ مرحليٍّ باقٍ ولا بيان',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
    const realDump = resolvePgTool('pg_dump');
    const source = await createIsolatedDatabase('connlost');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-connlost-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    const killer = path.join(dir, 'terminate-backup.mjs');
    fs.writeFileSync(
      killer,
      [
        "import { createRequire } from 'node:module';",
        `const require = createRequire(${JSON.stringify(path.join(ROOT, 'package.json'))});`,
        "const pg = require('pg');",
        `const client = new pg.Client({ connectionString: ${JSON.stringify(sourceUrl)} });`,
        'await client.connect();',
        'const r = await client.query(',
        '  `SELECT count(*)::int AS n FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity',
        '   WHERE datname = current_database() AND pid <> pg_backend_pid()) AS t`,',
        ');',
        'await client.end();',
        'if (r.rows[0].n < 1) process.exit(98);',
        '',
      ].join('\n'),
    );
    const wrapper = path.join(dir, 'pg_dump');
    fs.writeFileSync(
      wrapper,
      [
        '#!/bin/sh',
        'if [ "$1" != "--version" ]; then',
        `  ${JSON.stringify(process.execPath)} ${JSON.stringify(killer)} || exit 97`,
        'fi',
        `exec ${JSON.stringify(realDump)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    try {
      await up(source.pool);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        PG_DUMP: wrapper,
      });
      assert.equal(backup.code, 1, backup.stdout);
      assert.match(backup.stderr, /\[BACKUP_COMMAND_FAILED\]/);
      assert.doesNotMatch(backup.stderr, /تعذّرَ حذفُ الجدولِ المرحليِّ/);
      assert.equal(fs.existsSync(`${dump}.manifest.json`), false, 'كُتبَ بيانٌ لنسخةٍ فاشلة');
      // اتصالاتُ المجمَّعِ الساكنةُ قُطعَت مع اتصالِ الأداة؛ يُعيدُ المجمَّعُ الاتصالَ هنا.
      assert.deepEqual(await stagingLeftovers(source.pool), []);
    } finally {
      await source.drop();
    }
  },
);

test(
  'WL-594: جدولٌ مرحليٌّ متروكٌ في `state` لا يتسمّمُ به النسخ — يُستثنى من `pg_dump` ويُسمّى ولا يُحذَف، والاستعادةُ تنجح',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('backleftsrc');
    const target = await createIsolatedDatabase('backleftdst');
    const dump = path.join(
      registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-leftover-'))),
      'state.dump',
    );
    // ‏اسمٌ يطابقُ نمطَ الأداةِ كما يتركُه نسخٌ سابقٌ انقطعَ قبلَ `WL-591`/`WL-592`، أو نسخٌ
    // متزامنٌ التزمَ جدولَه ولم يحذفْه بعد. فيه صفٌّ زائدٌ كي يظهرَ أيُّ تسرّبٍ في العدّ.
    // ‏جدولانِ لا واحد: الاستثناءُ لكلِّ جدولٍ غريبٍ لا لأوّلِه وحدَه.
    const leftovers = [
      '__backup_schema_migrations_0123456789ab',
      '__backup_schema_migrations_ba9876543210',
    ];
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const expectedCounts = await stateRowCounts(source.pool);
      const expectedDigest = await contentsDigest(source.pool);
      for (const leftover of leftovers) {
        await source.pool.query(
          `CREATE TABLE ${quoteIdent(STATE_SCHEMA)}.${quoteIdent(leftover)} AS
           SELECT * FROM public.schema_migrations
           UNION ALL SELECT * FROM public.schema_migrations LIMIT 1`,
        );
      }
      const sourceUrl = databaseUrlFor(source.name);

      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      assert.equal(backup.code, 0, backup.stderr);
      assert.match(backup.stderr, /\[BACKUP_STAGING_EXCLUDED\]/);
      for (const leftover of leftovers) {
        assert.ok(backup.stderr.includes(`${STATE_SCHEMA}.${leftover}`), backup.stderr);
      }
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      assert.deepEqual(manifest.rowCounts, expectedCounts);
      assert.ok(!leftovers.includes(manifest.ledgerStagingTable));

      // ‏الحاويةُ نفسُها لا تحملُ الجدولَ المتروك (‏لا العدُّ وحدَه).
      const list = await new Promise((resolve, reject) => {
        const child = spawn(process.env['PG_RESTORE'] ?? 'pg_restore', ['--list', dump]);
        let out = '';
        child.stdout.on('data', (chunk) => (out += chunk));
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0 ? resolve(out) : reject(new Error(`code ${code}`)),
        );
      });
      for (const leftover of leftovers) {
        assert.ok(!String(list).includes(leftover), `${leftover} في الحاوية`);
      }
      assert.ok(
        String(list).includes(manifest.ledgerStagingTable),
        'دفترُ النسخةِ غائبٌ عن الحاوية',
      );

      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, restore.stderr);
      assert.deepEqual(await stateRowCounts(target.pool), expectedCounts);
      assert.equal(await contentsDigest(target.pool), expectedDigest);

      // ‏لا حذفَ تلقائيّ: قد يكونُ جدولَ نسخٍ متزامنٍ حيّ — حذفُه قرارُ المشغِّل.
      const still = await source.pool.query(
        `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = ANY($2::text[])`,
        [STATE_SCHEMA, leftovers],
      );
      assert.equal(still.rowCount, leftovers.length);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'WL-594: نسخٌ بلا جدولٍ متروكٍ لا يطبعُ تحذيرَ الاستثناء',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('backnoleft');
    const dump = path.join(
      registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-noleft-'))),
      'state.dump',
    );
    try {
      await up(source.pool);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name));
      assert.equal(backup.code, 0, backup.stderr);
      assert.doesNotMatch(backup.stderr, /BACKUP_STAGING_EXCLUDED/);
    } finally {
      await source.drop();
    }
  },
);

test(
  'WL-598: هجرةٌ تُلتزَمُ بينَ نسخِ الدفترِ ولقطةِ النسخ ⇒ BACKUP_LEDGER_SNAPSHOT_MISMATCH بلا ملفٍّ ولا بيان، ثمّ نسخةٌ بعدَها تُستعادُ بالنسخةِ الجديدة',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('ledgapsrc');
    const target = await createIsolatedDatabase('ledgapdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-ledgap-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    try {
      await up(source.pool, { to: 20 });
      const hook = writeLedgerGapHook(dir, sourceUrl, 'up', 21);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --import ${hook}`.trim(),
      });
      // الشبّاكُ وقعَ فعلاً: المُحمَّلُ أطلقَ والمصدرُ صارَ عندَ 21.
      assert.match(backup.stderr, /\[XUUX_LEDGER_GAP_HOOK_FIRED\]/);
      const ledger = await source.pool.query(
        'SELECT max(version)::int AS v FROM public.schema_migrations',
      );
      assert.equal(/** @type {Record<string, unknown>} */ (ledger.rows[0])['v'], 21);
      // الرفضُ مسمّى، ولا ملفَّ ولا بيانَ يُضلِّل، ولا جدولَ مرحليَّ باقٍ في المصدر.
      assert.equal(backup.code, 1, `${backup.stdout}\n${backup.stderr}`);
      assert.match(backup.stderr, /\[BACKUP_LEDGER_SNAPSHOT_MISMATCH\]/);
      assert.match(backup.stderr, /المنسوخُ 20 صفّاً حتى 20، واللقطةُ 21 صفّاً حتى 21/);
      assert.doesNotMatch(backup.stdout, /\[BACKUP_CREATED\]/);
      assert.equal(fs.existsSync(dump), false, 'بقيَ ملفُّ نسخةٍ بعدَ الرفض');
      assert.equal(fs.existsSync(`${dump}.manifest.json`), false, 'بقيَ بيانٌ بعدَ الرفض');
      assert.deepEqual(await stagingTablesIn(source.pool), []);

      // إعادةُ النسخِ بعدَ انتهاءِ الهجرةِ تُنتِجُ نسخةً متّسقةً تُستعادُ فعلاً بالنسخةِ 21.
      const again = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      assert.equal(again.code, 0, again.stderr);
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      assert.equal(manifest.migrationVersion, 21);
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, `${restore.stdout}\n${restore.stderr}`);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      const restored = await target.pool.query(
        'SELECT to_jsonb(m)::text AS m FROM public.schema_migrations m ORDER BY version',
      );
      const original = await source.pool.query(
        'SELECT to_jsonb(m)::text AS m FROM public.schema_migrations m ORDER BY version',
      );
      assert.deepEqual(restored.rows, original.rows);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'WL-598: تعديلُ صفٍّ في الدفترِ في الشبّاكِ نفسِه بلا تغييرِ عددٍ ولا آخرِ نسخة ⇒ رفضٌ بالمحتوى لا بالرقم',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('ledtampsrc');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-ledtamp-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    try {
      await up(source.pool, { to: 20 });
      const hook = writeLedgerGapHook(dir, sourceUrl, 'tamper');
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --import ${hook}`.trim(),
      });
      assert.match(backup.stderr, /\[XUUX_LEDGER_GAP_HOOK_FIRED\]/);
      const tampered = await source.pool.query(
        "SELECT count(*)::int AS n FROM public.schema_migrations WHERE applied_by = 'wl-598-tamper'",
      );
      assert.equal(/** @type {Record<string, unknown>} */ (tampered.rows[0])['n'], 1);
      assert.equal(backup.code, 1, `${backup.stdout}\n${backup.stderr}`);
      assert.match(backup.stderr, /\[BACKUP_LEDGER_SNAPSHOT_MISMATCH\]/);
      assert.match(backup.stderr, /المنسوخُ 20 صفّاً حتى 20، واللقطةُ 20 صفّاً حتى 20/);
      assert.equal(fs.existsSync(dump), false);
      assert.equal(fs.existsSync(`${dump}.manifest.json`), false);
      assert.deepEqual(await stagingTablesIn(source.pool), []);
    } finally {
      await source.drop();
    }
  },
);

test(
  'WL-591: النسخُ يُنادي `pg_dump` بـ`--no-owner` و`--no-privileges` و`--snapshot` والمخطّطَين',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('dumpargs');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-dumpargs-')));
    const dump = path.join(dir, 'state.dump');
    try {
      await up(source.pool);
      const { wrapper, argsLog } = await dumpWrapper(dir, {});
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name), {
        PG_DUMP: wrapper,
      });
      assert.equal(backup.code, 0, backup.stderr);
      // عقدُ وسائطَ لا سلوك: النسخُ والاستعادةُ في الاختبارِ بدورٍ واحدٍ فائق، فلا يُرى
      // فرقُ الملكيّةِ ولا الصلاحيّاتِ سلوكيّاً هنا — حدٌّ مكتوبٌ في `WL-591`.
      const args = fs.readFileSync(argsLog, 'utf8').split('\n');
      for (const flag of ['--format=custom', '--no-owner', '--no-privileges', '--snapshot']) {
        assert.ok(args.includes(flag), `pg_dump نُودي بلا ${flag}`);
      }
      const schemas = args.flatMap((arg, i) => (args[i - 1] === '--schema' ? [arg] : []));
      assert.deepEqual(schemas.sort(), ['fence', 'state']);
    } finally {
      await source.drop();
    }
  },
);

test(
  'WL-591: verify يرفضُ حاويةً لا يقرؤها `pg_restore` ولو طابقت بصمتُها البيان',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('unreadable');
    try {
      fs.writeFileSync(dump, 'not a custom-format archive\n', 'utf8');
      const digest = crypto.createHash('sha256').update(fs.readFileSync(dump)).digest('hex');
      editManifest(dump, (m) => {
        m.sha256 = digest;
      });
      const verified = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(verified.code, 1, verified.stdout);
      assert.match(verified.stderr, /\[BACKUP_DUMP_UNREADABLE\]/);
    } finally {
      await source.drop();
    }
  },
);

for (const [label, edit] of /** @type {Array<[string, (m: Record<string, any>) => void]>} */ ([
  [
    'بصمةٌ ليست نصّاً',
    (m) => {
      m.sha256 = 123;
    },
  ],
  [
    'اسمُ جدولٍ مرحليٍّ خارجَ النمط',
    (m) => {
      m.ledgerStagingTable = 'schema_migrations"; DROP TABLE x; --';
    },
  ],
  [
    'نسخةُ هجرةٍ نصّيّة',
    (m) => {
      m.migrationVersion = String(m.migrationVersion);
    },
  ],
  [
    'مدّةٌ غيرُ صحيحة',
    (m) => {
      m.durationMs = 1.5;
    },
  ],
  [
    'عدّاداتٌ فارغةُ القيمة',
    (m) => {
      m.rowCounts = null;
    },
  ],
])) {
  test(
    `WL-591: بيانٌ فيه ${label} ⇒ BACKUP_MANIFEST_INVALID`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dump } = await seededBackup('manifest');
      try {
        editManifest(dump, edit);
        const verified = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
        assert.equal(verified.code, 1, verified.stdout);
        assert.match(verified.stderr, /\[BACKUP_MANIFEST_INVALID\]/);
      } finally {
        await source.drop();
      }
    },
  );
}

test(
  'WL-591: verify يُسمّي الغائبَ — النسخةُ (‏FILE_MISSING) أو البيانُ (‏MANIFEST_MISSING)',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('missing');
    try {
      const manifest = fs.readFileSync(`${dump}.manifest.json`, 'utf8');
      fs.rmSync(`${dump}.manifest.json`);
      const noManifest = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(noManifest.code, 1);
      assert.match(noManifest.stderr, /\[BACKUP_MANIFEST_MISSING\]/);

      fs.writeFileSync(`${dump}.manifest.json`, manifest, 'utf8');
      fs.rmSync(dump);
      const noDump = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(noDump.code, 1);
      assert.match(noDump.stderr, /\[BACKUP_FILE_MISSING\]/);
    } finally {
      await source.drop();
    }
  },
);

for (const [label, args, url, code] of /** @type {Array<[string, string[], string, string]>} */ ([
  ['أمرٌ مجهول', ['bogus', '/tmp/none.dump'], 'postgres://x@h/db', 'BACKUP_ARGUMENT'],
  ['verify بلا مسار', ['verify'], 'postgres://x@h/db', 'BACKUP_ARGUMENT'],
  [
    'create مع DATABASE_URL فارغة',
    ['create', '/tmp/wl591-none.dump'],
    '',
    'BACKUP_DATABASE_URL_MISSING',
  ],
])) {
  test(
    `WL-591: ${label} يُرفضُ بـ${code} قبلَ أيِّ اتصال`,
    { timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const result = await runNode([BACKUP_SCRIPT, ...args], url);
      assert.equal(result.code, 1);
      assert.match(result.stderr, new RegExp(`\\[${code}\\]`));
    },
  );
}

test(
  'WL-597: `--force` يرفضُ كلَّ هدفٍ مُسيَّج (‏HALTED وRUNNING وRECOVERY_REQUIRED ومُهاجَراً بلا إقلاع) ولا يمسُّه',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('fenced');
    // المُهاجَرُ بلا إقلاعٍ يُنشأُ **قبلَ** الحزام: الحزامُ يحتوي وصولَ PUBLIC إلى قواعدِ العنقودِ القائمة،
    // وقاعدةٌ تُنشأُ بعدَه يراها `check_fenced()` وصولاً فلا يكتملُ الإيقافُ قبلَ الاستئناف.
    const unbooted = await createIsolatedDatabase('fencedunbooted');
    await up(unbooted.pool);
    await seedEveryTable(unbooted.pool);
    const h = await harness('wl597fenced');
    const restoredName = `fencedrr_${crypto.randomBytes(4).toString('hex')}`;
    /** @type {import('pg').Pool | undefined} */
    let restoredPool;
    try {
      // نسخةٌ من الهدفِ المُقلَعِ نفسِه، تُستعادُ إلى قاعدةٍ نظيفةٍ فتصيرُ RECOVERY_REQUIRED (‏بلا --force).
      const haltedDump = path.join(backup.dir, 'halted.dump');
      const taken = await runNode([BACKUP_SCRIPT, 'create', haltedDump], databaseUrlFor(h.db.name));
      assert.equal(taken.code, 0, taken.stderr);

      assert.equal(await fenceState(h.db.pool), 'HALTED');
      await assertForceRefused(backup, h.db.name, h.db.pool, 'RESTORE_TARGET_FENCED', 'HALTED');

      await h.resume();
      assert.equal(await fenceState(h.db.pool), 'RUNNING');
      await assertForceRefused(backup, h.db.name, h.db.pool, 'RESTORE_TARGET_FENCED', 'RUNNING');

      const placed = await runNode(
        [RESTORE_SCRIPT, haltedDump, '--database', restoredName],
        backup.sourceUrl,
      );
      assert.equal(placed.code, 0, placed.stderr);
      restoredPool = new pg.Pool({ connectionString: databaseUrlFor(restoredName), max: 1 });
      assert.equal(await fenceState(restoredPool), 'RECOVERY_REQUIRED');
      await assertForceRefused(
        backup,
        restoredName,
        restoredPool,
        'RESTORE_TARGET_FENCED',
        'RECOVERY_REQUIRED',
      );

      // مُهاجَرٌ إلى 0024 أو بعدَها ولم يُقلَعْ قطّ: مُسيَّجٌ أيضاً، و`--force` لا يستبدلُه.
      assert.equal(await fenceSchemaPresent(unbooted.pool), true);
      await assertForceRefused(
        backup,
        unbooted.name,
        unbooted.pool,
        'RESTORE_TARGET_FENCED',
        'مُهاجَرٌ بلا إقلاع',
      );
    } finally {
      await restoredPool?.end();
      await backup.source.pool.query(
        `DROP DATABASE IF EXISTS ${quoteIdent(restoredName)} WITH (FORCE)`,
      );
      await unbooted.drop();
      await h.close();
      await backup.source.drop();
    }
  },
);
