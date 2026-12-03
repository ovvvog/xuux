/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07.
 *
 * لا يكفي هنا اختبار دوال وهمية: يُنشأ مخزنان PostgreSQL معزولان، ثم يمر ملف
 * `pg_dump -Fc` الفعلي إلى `pg_restore` الفعلي. تُقايس البيانات والكتالوج
 * والنسخة بعد العودة كي لا يختبئ فقد قيد أو فهرس خلف نجاح رمز الخروج.
 *
 * **‏`WL-672` (`LIVE-82`):** قُسِمَ هذا الملفُّ خمسةً، فهذا أوّلُها وحدَه يبقى في استثناءِ `WL-601` (‏مهلةُ ملفٍّ
 * 240 ث، يُشغَّلُ وحدَه)؛ والأربعةُ الأخرى في بقيّةِ الحزمةِ بمهلتِها 120 ث. والعُدّةُ المشتركةُ في
 * `tests/helpers/backup-restore-harness.mjs` منقولةٌ حرفيّاً. لا مهلةَ رُفِعَت، ولا تأكيدَ حُذف، ولا تخطٍّ أُضيف.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import { catalogSnapshot, createIsolatedDatabase, skipWithoutDatabase } from '../helpers/pg.mjs';
import {
  ROOT,
  BACKUP_SCRIPT,
  RESTORE_SCRIPT,
  PER_TEST_TIMEOUT_MS,
  runNode,
  quoteIdent,
  databaseUrlFor,
  contentsDigest,
  fenceSchemaPresent,
  targetImage,
  stateRowCounts,
  seedEveryTable,
  restoreWrapper,
  seededBackup,
  editManifest,
  databaseExists,
  dumpWrapper,
  stagingLeftovers,
  installDdlLog,
  stagingCreations,
  registerGoldenIntactCheck,
} from '../helpers/backup-restore-harness.mjs';

registerGoldenIntactCheck();

test(
  'استعادة فعلية إلى قاعدة نظيفة تعيد المحتوى والكتالوج والنسخة وتطبع الزمن',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('backsrc');
    const target = await createIsolatedDatabase('backdst');
    const dump = path.join(
      registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restore-'))),
      'state.dump',
    );
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const sourceUrl = databaseUrlFor(source.name);
      const expectedCounts = await stateRowCounts(source.pool);
      const expectedDigest = await contentsDigest(source.pool);
      const expectedCatalog = await catalogSnapshot(source.pool);
      const expectedVersion = await source.pool.query(
        'SELECT max(version)::integer AS version FROM public.schema_migrations',
      );
      const migrationVersion = Number(
        /** @type {Record<string, unknown>} */ (expectedVersion.rows[0])['version'],
      );

      const serverVersion = await source.pool.query('SHOW server_version');

      // `WL-595`: لا استعلامان متداخلان على عميلٍ واحد (‏‏`pg@9` يُزيلُ الطابورَ الداخليّ).
      // دليلان في العمليّةِ الابنةِ وحدَها، والإنتاجُ بلا تعديل:
      // ١. `--throw-deprecation`: إشارةُ `pg` نفسِها فشلاً — لكنّها لا تنطلقُ إلا والطابورُ
      //    غيرُ فارغ، أي من الاستعلامِ الثالثِ المتزامن؛ فاستعلامان متداخلان ينجوان منها.
      // ٢. مُحمَّلٌ مسبقٌ يرفضُ `query()` وعلى العميلِ استعلامٌ نشِطٌ أو منتظِر. في مسارِ
      //    النجاحِ يُحَلُّ وعدُ الاستعلامِ بعدَ تصفيرِ النشِط (‏`_handleReadyForQuery`)، فالتتابعُ
      //    لا يُرفَض؛ ومسارُ الخطأ (‏يُحَلُّ قبلَ `ReadyForQuery`) خارجَ هذا الاختبار.
      //    وإن تغيّرت بنيةُ `pg` الداخليّةُ رسبَ صراحةً لا صامتاً.
      const overlapDetector = path.join(path.dirname(dump), 'reject-overlapping-queries.mjs');
      fs.writeFileSync(
        overlapDetector,
        [
          "import { createRequire } from 'node:module';",
          `const require = createRequire(${JSON.stringify(path.join(ROOT, 'package.json'))});`,
          "const pg = require('pg');",
          'const original = pg.Client.prototype.query;',
          'pg.Client.prototype.query = function (...args) {',
          "  if (!Array.isArray(this._queryQueue) || !('_activeQuery' in this)) {",
          "    throw new Error('XUUX_OVERLAP_DETECTOR_INCOMPATIBLE');",
          '  }',
          '  if (this._activeQuery != null || this._queryQueue.length > 0) {',
          "    throw new Error('XUUX_OVERLAPPING_QUERY');",
          '  }',
          '  return original.apply(this, args);',
          '};',
          '',
        ].join('\n'),
      );
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        NODE_OPTIONS:
          `${process.env['NODE_OPTIONS'] ?? ''} --throw-deprecation --import ${overlapDetector}`.trim(),
      });
      assert.equal(backup.code, 0, backup.stderr);
      assert.doesNotMatch(backup.stderr, /DeprecationWarning|XUUX_OVERLAP/);
      assert.match(backup.stdout, /زمن النسخ المقاس: \d+ مللي ثانية/);
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      assert.deepEqual(manifest.rowCounts, expectedCounts);
      assert.equal(manifest.migrationVersion, migrationVersion);
      assert.equal(
        manifest.databaseVersion,
        String(/** @type {Record<string, unknown>} */ (serverVersion.rows[0])['server_version']),
      );

      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /زمن الاستعادة المقاس: \d+ مللي ثانية/);
      assert.deepEqual(await stateRowCounts(target.pool), expectedCounts);
      assert.equal(await contentsDigest(target.pool), expectedDigest);
      assert.equal(await catalogSnapshot(target.pool), expectedCatalog);
      const version = await target.pool.query(
        'SELECT max(version)::integer AS version FROM public.schema_migrations',
      );
      assert.equal(
        Number(/** @type {Record<string, unknown>} */ (version.rows[0])['version']),
        migrationVersion,
      );
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'الاستعادة فوق قاعدة مشغولة ترفض بلا --force ولا تغيّرها',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('busysrc');
    const busy = await createIsolatedDatabase('busydst');
    const dump = path.join(
      registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-busy-'))),
      'state.dump',
    );
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      await up(busy.pool);
      const sourceUrl = databaseUrlFor(source.name);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      assert.equal(backup.code, 0, backup.stderr);
      const before = await catalogSnapshot(busy.pool);

      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', busy.name], sourceUrl);
      assert.equal(restore.code, 1);
      assert.match(restore.stderr, /\[RESTORE_TARGET_NOT_CLEAN\]/);
      assert.equal(await catalogSnapshot(busy.pool), before);
    } finally {
      await busy.drop();
      await source.drop();
    }
  },
);

test(
  'verify يرفض ملف نسخة عُدّل بعد كتابة البيان',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('corrupt');
    const dump = path.join(
      registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-corrupt-'))),
      'state.dump',
    );
    try {
      await up(source.pool);
      const sourceUrl = databaseUrlFor(source.name);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      assert.equal(backup.code, 0, backup.stderr);
      fs.appendFileSync(dump, 'altered', 'utf8');

      const verified = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(verified.code, 1);
      assert.match(verified.stderr, /\[BACKUP_HASH_MISMATCH\]/);
    } finally {
      await source.drop();
    }
  },
);

test(
  'البيانُ والنسخةُ لقطةٌ واحدة: كتاباتٌ متزامنةٌ أثناءَ النسخِ لا تفصلُ بينَهما (`WL-398`)',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('concurrentsrc');
    const target = await createIsolatedDatabase('concurrentdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-concurrent-')));
    const dump = path.join(dir, 'state.dump');
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const sourceUrl = databaseUrlFor(source.name);

      // كاتبٌ متزامنٌ: صفٌّ كلَّ ٢٥ مللي ثانيةً في `state.events` طوالَ النسخِ —
      // فلا سكونَ يُخفي الانفصالَ إن وُجدَ: اللقطةُ تقعُ في وسطِ كتابةٍ حيّةٍ.
      // ‏`WL-606`: كانَ كلُّ صفٍّ يحملُ التجزئةَ نفسَها (‏`'c'.repeat(64)`) فيسقطُ كلُّ إدراجٍ بعدَ الأوّلِ
      // على `events_hash_unique` ويُبتلَعُ الخطأ — كاتبٌ «متزامنٌ» بصفٍّ واحد (‏كشفتهُ طفرةُ بصمةٍ خارجَ
      // اللقطةِ نجت). صارت التجزئةُ فريدةً لكلِّ صفّ، والأخطاءُ تُعَدُّ ويُؤكَّدُ أنّ الكتابةَ وقعت أثناءَ النسخ.
      let stop = false;
      let written = 0;
      let failed = 0;
      const writer = (async () => {
        for (let n = 0; !stop; n += 1) {
          await source.pool
            .query(
              `INSERT INTO state.events (event_id, type, actor, payload, hash, occurred_at)
               VALUES ($1, 'backup.concurrent', 'agent-001', '{}'::jsonb, $2, now())`,
              [
                `concurrent-${n}`,
                crypto.createHash('sha256').update(`concurrent-${n}`).digest('hex'),
              ],
            )
            .then(
              () => (written += 1),
              () => (failed += 1),
            );
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      })();

      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      const writtenDuringBackup = written;
      stop = true;
      await writer;
      assert.equal(backup.code, 0, backup.stderr);
      assert.match(backup.stdout, /\[BACKUP_CREATED\]/);
      assert.equal(failed, 0, 'إدراجاتُ الكاتبِ المتزامنِ فشلت — الاختبارُ لا يقيس');
      assert.ok(writtenDuringBackup >= 5, `كتاباتٌ أثناءَ النسخِ قليلة: ${writtenDuringBackup}`);

      // استعادةٌ إلى نظيفةٍ تنجحُ: عدّاداتُ البيانِ تطابقُ المُستعادَ لأنّهما
      // اللقطةُ نفسُها — بلا هذا الربطِ كانت كتابةٌ واحدةٌ بينَ قراءةِ العدّاداتِ
      // وانطلاقِ النسخِ تُسقِطُ استعادةَ نسخةٍ سليمةٍ (`RESTORE_ROW_COUNT_MISMATCH`).
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      assert.deepEqual(
        await stateRowCounts(target.pool),
        manifest.rowCounts,
        'البيانُ والاستعادةُ لقطةٌ واحدةٌ متّسقةٌ',
      );

      // والكتاباتُ استمرّت بعدَ اللقطةِ فعلًا: الحيُّ أكثرُ من اللقطةِ — الدليلُ أنّ
      // الاتّساقَ مقيسٌ في وسطِ حركةٍ لا مصادفةَ سكونٍ.
      await source.pool.query(
        `INSERT INTO state.events (event_id, type, actor, payload, hash, occurred_at)
         VALUES ('after-backup', 'backup.concurrent', 'agent-001', '{}'::jsonb, ${'$'}1, now())`,
        ['d'.repeat(64)],
      );
      const live = await source.pool.query('SELECT count(*)::int AS n FROM state.events');
      const liveCount = Number(
        /** @type {Record<string, unknown> | undefined} */ (live.rows[0])?.['n'],
      );
      assert.ok(
        liveCount > manifest.rowCounts['events'],
        `القاعدةُ الحيّةُ (${liveCount}) أكثرُ من اللقطةِ (${manifest.rowCounts['events']}) — الكتابةُ المتزامنةُ وقعت فعلًا`,
      );
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'LIVE-45 (هـ): كتابةٌ مُلتزَمةٌ بينَ قراءةِ البيانِ وانطلاقِ `pg_dump` لا تفصلُهما — حتميّاً لا بتوقيت (`WL-586`)',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    // اختبارُ `WL-398` أعلاه يعتمدُ على أن يقعَ كاتبُه (‏كلَّ ٢٥ مللي ثانية) في الشبّاكِ بينَ
    // عدّاداتِ البيانِ وانطلاقِ `pg_dump` — ونزعُ `--snapshot` نجا منه 8 تشغيلاتٍ من 8 (‏`WL-586`).
    // هنا الشبّاكُ مضمون: `pg_dump` مُغلَّفٌ (‏`PG_DUMP`، `scripts/lib/pg-tools.mjs`) يلتزمُ صفّاً
    // في `state.events` ثمّ يُنادي الأداةَ الحقيقيّة. باللقطةِ المُصدَّرةِ لا يراه النسخُ فيطابقُ
    // البيانَ؛ وبلاها يراه فتَرسبُ الاستعادةُ `RESTORE_ROW_COUNT_MISMATCH`.
    const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
    const realDump = resolvePgTool('pg_dump');
    const source = await createIsolatedDatabase('snapgapsrc');
    const target = await createIsolatedDatabase('snapgapdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-snapgap-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    const inserter = path.join(dir, 'insert-gap-row.mjs');
    fs.writeFileSync(
      inserter,
      [
        "import { createRequire } from 'node:module';",
        `const require = createRequire(${JSON.stringify(path.join(ROOT, 'package.json'))});`,
        "const pg = require('pg');",
        `const client = new pg.Client({ connectionString: ${JSON.stringify(sourceUrl)} });`,
        'await client.connect();',
        'await client.query(',
        "  `INSERT INTO state.events (event_id, type, actor, payload, hash, occurred_at) VALUES ('snapshot-gap', 'backup.snapgap', 'agent-001', '{}'::jsonb, $1, now())`,",
        `  [${JSON.stringify('e'.repeat(64))}],`,
        ');',
        'await client.end();',
        '',
      ].join('\n'),
    );
    const wrapper = path.join(dir, 'pg_dump');
    fs.writeFileSync(
      wrapper,
      [
        '#!/bin/sh',
        'if [ "$1" != "--version" ]; then',
        `  ${JSON.stringify(process.execPath)} ${JSON.stringify(inserter)} || exit 97`,
        'fi',
        `exec ${JSON.stringify(realDump)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        PG_DUMP: wrapper,
      });
      assert.equal(backup.code, 0, backup.stderr);
      assert.match(backup.stdout, /\[BACKUP_CREATED\]/);

      // الشبّاكُ وقعَ فعلاً: الصفُّ مُلتزَمٌ في المصدرِ بعدَ قراءةِ البيانِ وقبلَ النسخ.
      const gap = await source.pool.query(
        "SELECT count(*)::int AS n FROM state.events WHERE event_id = 'snapshot-gap'",
      );
      assert.equal(
        Number(/** @type {Record<string, unknown> | undefined} */ (gap.rows[0])?.['n']),
        1,
        'المُغلِّفُ لم يكتبْ — الشبّاكُ لم يُقَسْ',
      );

      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, `${restore.stdout}\n${restore.stderr}`);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      assert.deepEqual(await stateRowCounts(target.pool), manifest.rowCounts);
      const restoredGap = await target.pool.query(
        "SELECT count(*)::int AS n FROM state.events WHERE event_id = 'snapshot-gap'",
      );
      assert.equal(
        Number(/** @type {Record<string, unknown> | undefined} */ (restoredGap.rows[0])?.['n']),
        0,
        'النسخُ رأى كتابةً بعدَ لقطةِ البيان — ليسا لقطةً واحدة',
      );
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'WL-660: تغييرٌ بنيويٌّ مُلتزَمٌ بينَ حسابِ البصمةِ وانتهاءِ `pg_dump` ⇒ BACKUP_STRUCTURE_CHANGED، لا بيانَ ولا أرشيف',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    // نصوصُ `pg_get_*def` تقرأُ ذاكرةَ الفهرس (‏آخرَ ملتزَم) لا اللقطة؛ فبصمةُ البنيةِ ليست لقطةَ `pg_dump`
    // نفسَها. المُغلِّفُ يلتزمُ تعليقاً على `state.events` (‏فئةُ `comments`) قبلَ أن يُنادي الأداةَ الحقيقيّة —
    // شبّاكٌ مضمونٌ لا توقيت. بلا إعادةِ القراءةِ بعدَ النسخ كانت نسخةٌ تُكتَبُ ويُرفَضُ كلُّ استعادةٍ لها لاحقاً.
    const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
    const realDump = resolvePgTool('pg_dump');
    const source = await createIsolatedDatabase('structchgsrc');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-structchg-')));
    const dump = path.join(dir, 'state.dump');
    const sourceUrl = databaseUrlFor(source.name);
    const ddl = path.join(dir, 'ddl-during-dump.mjs');
    fs.writeFileSync(
      ddl,
      [
        "import { createRequire } from 'node:module';",
        `const require = createRequire(${JSON.stringify(path.join(ROOT, 'package.json'))});`,
        "const pg = require('pg');",
        `const client = new pg.Client({ connectionString: ${JSON.stringify(sourceUrl)} });`,
        'await client.connect();',
        "await client.query(`COMMENT ON TABLE state.events IS 'wl-660 during dump'`);",
        'await client.end();',
        '',
      ].join('\n'),
    );
    const wrapper = path.join(dir, 'pg_dump');
    fs.writeFileSync(
      wrapper,
      [
        '#!/bin/sh',
        'if [ "$1" != "--version" ]; then',
        `  ${JSON.stringify(process.execPath)} ${JSON.stringify(ddl)} || exit 97`,
        'fi',
        `exec ${JSON.stringify(realDump)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl, {
        PG_DUMP: wrapper,
      });
      assert.equal(backup.code, 1, backup.stdout);
      assert.match(backup.stderr, /\[BACKUP_STRUCTURE_CHANGED\].*comments/su);
      assert.doesNotMatch(backup.stdout, /\[BACKUP_CREATED\]/);
      // التغييرُ وقعَ فعلاً — الشبّاكُ قِيسَ.
      const c = await source.pool.query(
        "SELECT obj_description('state.events'::regclass, 'pg_class') AS d",
      );
      assert.equal(
        c.rows[0]?.['d'],
        'wl-660 during dump',
        'المُغلِّفُ لم يُغيّرْ — الشبّاكُ لم يُقَس',
      );
      assert.equal(fs.existsSync(dump), false, 'أرشيفٌ بلا بيانٍ بقيَ على القرص');
      assert.equal(fs.existsSync(`${dump}.manifest.json`), false);
      // وبلا تغييرٍ متزامنٍ ينجحُ النسخُ نفسُه (‏التعليقُ الآنَ جزءٌ من البنيةِ في الحسابَين).
      const again = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
      assert.equal(again.code, 0, again.stderr);
      assert.match(again.stdout, /\[BACKUP_CREATED\]/);
    } finally {
      await source.drop();
    }
  },
);

test(
  'WL-590: `--force` مع `pg_restore` أقدمَ من النسخة يرفضُ قبلَ أن يمحوَ قاعدةَ الهدف',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dir, dump } = await seededBackup('oldtool');
    const busy = await createIsolatedDatabase('oldtooldst');
    try {
      await up(busy.pool);
      await seedEveryTable(busy.pool);
      const beforeDigest = await contentsDigest(busy.pool);
      const beforeCatalog = await catalogSnapshot(busy.pool);
      const { wrapper } = await restoreWrapper(dir, { version: 'pg_restore (PostgreSQL) 9.6' });

      const restore = await runNode(
        [RESTORE_SCRIPT, dump, '--database', busy.name, '--force'],
        sourceUrl,
        { PG_RESTORE: wrapper },
      );
      assert.equal(restore.code, 1, restore.stdout);
      assert.match(restore.stderr, /\[RESTORE_TOOL_UNUSABLE\]/);
      // الجوهر: الرفضُ لا يُكلِّفُ الهدفَ شيئاً — لا `state` ممحوّاً ولا دفترَ مُسقَطاً.
      assert.equal(await catalogSnapshot(busy.pool), beforeCatalog);
      assert.equal(await contentsDigest(busy.pool), beforeDigest);
    } finally {
      await busy.drop();
      await source.drop();
    }
  },
);

test(
  'WL-590: `--force` فوقَ قاعدةٍ مُهاجَرةٍ مشغولةٍ يستبدلُها بمحتوى النسخة كاملاً',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dir, dump, sourceDigest } = await seededBackup('forceok');
    const busy = await createIsolatedDatabase('forceokdst');
    try {
      // ‏`WL-597`: `up()` كاملاً يُنشئُ `fence` (‏0024)، و`--force` يرفضُ كلَّ هدفٍ مُسيَّج. فالهدفُ
      // «المُهاجَرُ المشغول» هنا مُهاجَرٌ إلى ما قبلَ السياج — الحالُ الوحيدُ الذي يستبدلُه `--force`.
      await up(busy.pool, { to: 23 });
      assert.equal(await fenceSchemaPresent(busy.pool), false, 'الهدفُ مُسيَّجٌ قبلَ الاستعادة');
      await busy.pool.query(
        `INSERT INTO state.models (id, name, provider, purpose, fingerprint, status, model_version)
         VALUES ('stale-model', 'Stale', 'internal', 'operations', $1, 'registered', '0.0.1')`,
        ['f'.repeat(64)],
      );
      // ‏`WL-596`: بصمةُ المصدرِ لحظةَ النسخ، لا قراءةٌ لاحقةٌ له (‏المصدرُ مُحيَ بعدَ النسخِ الذهبيّ).
      const expectedDigest = sourceDigest;
      const { wrapper, argsLog } = await restoreWrapper(dir, {});
      const restore = await runNode(
        [RESTORE_SCRIPT, dump, '--database', busy.name, '--force'],
        sourceUrl,
        { PG_RESTORE: wrapper },
      );
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      assert.equal(await contentsDigest(busy.pool), expectedDigest);
      // الأعلامُ الثلاثةُ جزءٌ من العقد: التوقّفُ عند أوّل خطأٍ لا الاستمرارُ فوقَه.
      const args = fs.readFileSync(argsLog, 'utf8').split('\n');
      for (const flag of ['--exit-on-error', '--no-owner', '--no-privileges']) {
        assert.ok(args.includes(flag), `pg_restore نُودي بلا ${flag}`);
      }
    } finally {
      await busy.drop();
      await source.drop();
    }
  },
);

test(
  'WL-590: الاستعادةُ تتحقّقُ من البصمةِ قبلَ أن تُنشئَ الهدفَ أو تلمسَه',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('tamper');
    const name = `tampered_${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.appendFileSync(dump, 'altered', 'utf8');
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', name], sourceUrl);
      assert.equal(restore.code, 1);
      assert.match(restore.stderr, /\[BACKUP_HASH_MISMATCH\]/);
      const exists = await source.pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        name,
      ]);
      assert.equal(exists.rowCount, 0, 'أُنشئت قاعدةُ الهدف لنسخةٍ مُعدَّلة');
    } finally {
      await source.pool.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)}`);
      await source.drop();
    }
  },
);

for (const [label, edit, code] of /** @type {const} */ ([
  [
    'عدٌّ مُزاد',
    (/** @type {Record<string, any>} */ m) => {
      m.rowCounts.agents += 1;
    },
    'RESTORE_ROW_COUNT_MISMATCH',
  ],
  [
    'آخرُ جدولٍ ناقصٌ من البيان',
    (/** @type {Record<string, any>} */ m) => {
      // الأخيرُ أبجديّاً عمداً: حذفُ الأوّلِ تكشفُه إزاحةُ الأسماء، أمّا الأخيرُ فلا
      // يكشفُه إلا مقارنةُ عددِ الجداول.
      const last = Object.keys(m.rowCounts).sort().at(-1);
      if (last === undefined) throw new Error('بيانٌ بلا جداول');
      delete m.rowCounts[last];
    },
    'RESTORE_ROW_COUNT_MISMATCH',
  ],
  [
    'نسخةُ هجرةٍ مُزادة',
    (/** @type {Record<string, any>} */ m) => {
      m.migrationVersion += 1;
    },
    'RESTORE_MIGRATION_VERSION_MISMATCH',
  ],
  [
    'جدولُ دفترٍ مرحليٌّ غيرُ موجود',
    (/** @type {Record<string, any>} */ m) => {
      m.ledgerStagingTable = '__backup_schema_migrations_000000000000';
    },
    'RESTORE_LEDGER_MISSING',
  ],
])) {
  test(
    `WL-590: بيانٌ لا يطابقُ المُستعادَ (${label}) يُسقِطُ الاستعادةَ بـ${code}`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dump } = await seededBackup('mismatch');
      const target = await createIsolatedDatabase('mismatchdst');
      try {
        // البصمةُ تغطّي الأرشيفَ لا البيان؛ فالتحقّقُ اللاحقُ للاستعادة هو الحارسُ هنا.
        editManifest(dump, edit);
        const before = await targetImage(target.pool);
        const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
        assert.equal(restore.code, 1, restore.stdout);
        assert.match(restore.stderr, new RegExp(`\\[${code}\\]`));
        assert.doesNotMatch(restore.stdout, /RESTORE_OK/);
        // ‏`WL-624`: التحقّقُ قبلَ `COMMIT` ⇒ الهدفُ كما كانَ بالصورةِ الكاملة.
        assert.equal(await targetImage(target.pool), before, 'الهدفُ تغيّرَ بعدَ تحقّقٍ فاشل');
      } finally {
        await target.drop();
        await source.drop();
      }
    },
  );
}

test(
  'WL-590: رمزُ خروجٍ غيرُ صفريٍّ من `pg_restore` يُسقِطُ الاستعادةَ',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dir, dump } = await seededBackup('exitcode');
    const target = await createIsolatedDatabase('exitcodedst');
    try {
      // المُغلِّفُ يُنفِّذُ الاستعادةَ الحقيقيّةَ ثمّ يكذبُ برمز 3؟ لا: يخرجُ قبلَها برمز 3،
      // فلا يبقى إلا الرمزُ دليلاً على الفشل.
      const { wrapper } = await restoreWrapper(dir, { exitCode: 3 });
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl, {
        PG_RESTORE: wrapper,
      });
      assert.equal(restore.code, 1);
      assert.match(restore.stderr, /\[RESTORE_COMMAND_FAILED\] فشل pg_restore برمز 3/);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

for (const [label, ddl] of /** @type {Array<[string, string]>} */ ([
  ['مخطّطُ state وحده', 'CREATE SCHEMA state'],
  ['دفترُ الهجرات وحده', 'CREATE TABLE public.schema_migrations (version integer)'],
])) {
  test(
    `WL-590: هدفٌ فيه ${label} ليس نظيفاً بلا --force`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dump } = await seededBackup('dirty');
      const target = await createIsolatedDatabase('dirtydst');
      try {
        await target.pool.query(ddl);
        const before = await catalogSnapshot(target.pool);
        const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
        assert.equal(restore.code, 1);
        assert.match(restore.stderr, /\[RESTORE_TARGET_NOT_CLEAN\]/);
        assert.equal(await catalogSnapshot(target.pool), before);
      } finally {
        await target.drop();
        await source.drop();
      }
    },
  );
}

for (const [label, args, url, code] of /** @type {Array<[string, string[], string, string]>} */ ([
  [
    'اسمُ هدفٍ بشرطة',
    ['/tmp/none.dump', '--database', 'bad-name'],
    'postgres://x@h/db',
    'RESTORE_TARGET_NAME_INVALID',
  ],
  [
    'وسيطٌ غيرُ مدعوم',
    ['/tmp/none.dump', '--database', 'ok_name', '--bogus'],
    'postgres://x@h/db',
    'RESTORE_ARGUMENT',
  ],
  [
    'DATABASE_URL فارغة',
    ['/tmp/none.dump', '--database', 'ok_name'],
    '',
    'RESTORE_DATABASE_URL_MISSING',
  ],
])) {
  test(
    `WL-590: ${label} يُرفضُ بـ${code} قبلَ أيِّ اتصال`,
    { timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const result = await runNode([RESTORE_SCRIPT, ...args], url);
      assert.equal(result.code, 1);
      assert.match(result.stderr, new RegExp(`\\[${code}\\]`));
    },
  );
}

for (const force of [false, true]) {
  test(
    `WL-591: رفضُ \`pg_restore\` الأقدمِ لا يُنشئُ قاعدةَ هدفٍ غائبة${force ? ' (‏مع --force)' : ''}`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dir, dump } = await seededBackup('nocreate');
      const name = `nocreate_${crypto.randomBytes(4).toString('hex')}`;
      try {
        assert.equal(await databaseExists(source.pool, name), false);
        const { wrapper } = await restoreWrapper(dir, { version: 'pg_restore (PostgreSQL) 9.6' });
        const restore = await runNode(
          [RESTORE_SCRIPT, dump, '--database', name, ...(force ? ['--force'] : [])],
          sourceUrl,
          { PG_RESTORE: wrapper },
        );
        assert.equal(restore.code, 1, restore.stdout);
        assert.match(restore.stderr, /\[RESTORE_TOOL_UNUSABLE\]/);
        assert.doesNotMatch(restore.stdout, /RESTORE_OK|أُنشئت/);
        assert.equal(
          await databaseExists(source.pool, name),
          false,
          'أُنشئت قاعدةُ الهدفِ قبلَ رفضِ الأداة',
        );
      } finally {
        await source.pool.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)}`);
        await source.drop();
      }
    },
  );
}

test(
  'WL-591: رفضُ `pg_restore` الأقدمِ بلا --force لا يمسُّ قاعدةَ هدفٍ قائمةً مُهاجَرة',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dir, dump } = await seededBackup('notouch');
    const busy = await createIsolatedDatabase('notouchdst');
    try {
      await up(busy.pool);
      await seedEveryTable(busy.pool);
      const beforeDigest = await contentsDigest(busy.pool);
      const beforeCatalog = await catalogSnapshot(busy.pool);
      const { wrapper } = await restoreWrapper(dir, { version: 'pg_restore (PostgreSQL) 9.6' });
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', busy.name], sourceUrl, {
        PG_RESTORE: wrapper,
      });
      assert.equal(restore.code, 1, restore.stdout);
      assert.match(restore.stderr, /\[RESTORE_TOOL_UNUSABLE\]/);
      assert.equal(await catalogSnapshot(busy.pool), beforeCatalog);
      assert.equal(await contentsDigest(busy.pool), beforeDigest);
    } finally {
      await busy.drop();
      await source.drop();
    }
  },
);

test(
  'WL-591: علامةُ «(أُنشئت)» تظهرُ حينَ تُنشأُ قاعدةُ الهدفِ وتنجحُ الاستعادةُ وحدَه',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('created');
    const fresh = `created_${crypto.randomBytes(4).toString('hex')}`;
    const clean = await createIsolatedDatabase('createdclean');
    const busy = await createIsolatedDatabase('createdbusy');
    const marker = /\[RESTORE_OK\] إلى قاعدة (\S+)( \(أُنشئت\))?\./;
    try {
      // (١) هدفٌ غائب ⇒ يُنشأ ⇒ العلامةُ حاضرة، واسمُ القاعدةِ صحيح.
      const created = await runNode([RESTORE_SCRIPT, dump, '--database', fresh], sourceUrl);
      assert.equal(created.code, 0, created.stderr);
      const createdLine = marker.exec(created.stdout);
      assert.ok(createdLine, created.stdout);
      assert.equal(createdLine[1], fresh);
      assert.equal(createdLine[2], ' (أُنشئت)');
      assert.equal(await databaseExists(source.pool, fresh), true);

      // (٢) هدفٌ قائمٌ نظيف ⇒ لا علامة.
      const existing = await runNode([RESTORE_SCRIPT, dump, '--database', clean.name], sourceUrl);
      assert.equal(existing.code, 0, existing.stderr);
      const existingLine = marker.exec(existing.stdout);
      assert.ok(existingLine, existing.stdout);
      assert.equal(existingLine[2], undefined, 'العلامةُ ظهرت لهدفٍ قائم');

      // (٣) هدفٌ قائمٌ مشغولٌ مع --force ⇒ لا علامة (‏المحوُ ليس إنشاءً). ‏`WL-597`: مُهاجَرٌ إلى ما قبلَ
      // السياج، فالمُسيَّجُ يُرفَض (‏الخطوة ٤).
      await up(busy.pool, { to: 23 });
      assert.equal(await fenceSchemaPresent(busy.pool), false, 'الهدفُ مُسيَّجٌ قبلَ الاستعادة');
      const forced = await runNode(
        [RESTORE_SCRIPT, dump, '--database', busy.name, '--force'],
        sourceUrl,
      );
      assert.equal(forced.code, 0, forced.stderr);
      const forcedLine = marker.exec(forced.stdout);
      assert.ok(forcedLine, forced.stdout);
      assert.equal(forcedLine[2], undefined, 'العلامةُ ظهرت مع --force على هدفٍ قائم');

      // (٤) الهدفُ الذي أُنشئَ في (١) قائمٌ الآن ومُسيَّج (‏النسخةُ تحملُ `fence`). ‏`WL-597`: استعادةٌ
      // ثانيةٌ إليه بـ--force تُرفَضُ بـ`RESTORE_TARGET_FENCED` بلا علامةٍ ولا سطرِ نجاح، والهدفُ كما هو.
      // (‏كانت تُقبَلُ وتمحو السياج؛ وأنّ «هدفاً قائماً مع --force لا علامةَ له» تثبتُه الخطوة ٣.)
      const freshPool = new pg.Pool({ connectionString: databaseUrlFor(fresh), max: 1 });
      try {
        assert.equal(await fenceSchemaPresent(freshPool), true, 'الهدفُ المستعادُ بلا fence');
        const beforeAgain = await targetImage(freshPool);
        const again = await runNode(
          [RESTORE_SCRIPT, dump, '--database', fresh, '--force'],
          sourceUrl,
        );
        assert.equal(again.code, 1, again.stdout);
        assert.match(again.stderr, /\[RESTORE_TARGET_FENCED\]/);
        const againLine = marker.exec(again.stdout);
        assert.equal(againLine, null, again.stdout);
        assert.doesNotMatch(again.stdout, /أُنشئت/, 'العلامةُ ظهرت لهدفٍ أنشأته استعادةٌ سابقة');
        assert.equal(await targetImage(freshPool), beforeAgain, 'الرفضُ غيّرَ الهدف');
      } finally {
        await freshPool.end();
      }

      // (٥) فشلٌ بعدَ إنشاءِ الهدف (‏بيانٌ لا يطابق) ⇒ لا سطرَ نجاحٍ ولا علامة.
      const failedName = `createdfail_${crypto.randomBytes(4).toString('hex')}`;
      try {
        editManifest(dump, (m) => {
          m.migrationVersion += 1;
        });
        const failed = await runNode([RESTORE_SCRIPT, dump, '--database', failedName], sourceUrl);
        assert.equal(failed.code, 1);
        assert.match(failed.stderr, /\[RESTORE_MIGRATION_VERSION_MISMATCH\]/);
        assert.doesNotMatch(failed.stdout, /RESTORE_OK|أُنشئت/);
      } finally {
        await source.pool.query(`DROP DATABASE IF EXISTS ${quoteIdent(failedName)}`);
      }
    } finally {
      await source.pool.query(`DROP DATABASE IF EXISTS ${quoteIdent(fresh)}`);
      await busy.drop();
      await clean.drop();
      await source.drop();
    }
  },
);

for (const [
  label,
  behaviour,
  code,
] of /** @type {Array<[string, { version?: string, exitCode?: number }, string]>} */ ([
  ['`pg_dump` أقدمُ من الخادم', { version: 'pg_dump (PostgreSQL) 9.6' }, 'BACKUP_TOOL_UNUSABLE'],
  ['`pg_dump` يخرجُ برمز 3', { exitCode: 3 }, 'BACKUP_COMMAND_FAILED'],
])) {
  test(
    `WL-591: ${label} ⇒ ${code}، بلا بيانٍ ولا جدولٍ مرحليٍّ باقٍ`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const source = await createIsolatedDatabase('dumpfail');
      const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-dumpfail-')));
      const dump = path.join(dir, 'state.dump');
      try {
        await up(source.pool);
        await seedEveryTable(source.pool);
        const before = await catalogSnapshot(source.pool);
        const { wrapper } = await dumpWrapper(dir, behaviour);
        const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name), {
          PG_DUMP: wrapper,
        });
        assert.equal(backup.code, 1, backup.stdout);
        assert.match(backup.stderr, new RegExp(`\\[${code}\\]`));
        assert.doesNotMatch(backup.stdout, /BACKUP_CREATED/);
        assert.equal(fs.existsSync(`${dump}.manifest.json`), false, 'كُتبَ بيانٌ لنسخةٍ فاشلة');
        assert.deepEqual(await stagingLeftovers(source.pool), []);
        assert.equal(await catalogSnapshot(source.pool), before);
      } finally {
        await source.drop();
      }
    },
  );
}

test(
  'WL-592: رفضُ `pg_dump` الأقدمِ يقعُ قبلَ إنشاءِ الجدولِ المرحليّ — لا مسَّ للمصدر',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('dumpgate');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-dumpgate-')));
    const dump = path.join(dir, 'state.dump');
    try {
      await up(source.pool);
      await installDdlLog(source.pool);
      const { wrapper } = await dumpWrapper(dir, { version: 'pg_dump (PostgreSQL) 9.6' });
      const refused = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name), {
        PG_DUMP: wrapper,
      });
      assert.equal(refused.code, 1, refused.stdout);
      assert.match(refused.stderr, /\[BACKUP_TOOL_UNUSABLE\]/);
      assert.deepEqual(await stagingCreations(source.pool), [], 'أُنشئَ جدولٌ مرحليٌّ قبلَ الرفض');
      // شاهدٌ إيجابيّ: السجلُّ يرى الإنشاءَ فعلاً حينَ يقع، فالفراغُ أعلاه ليس عمىً.
      const created = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name));
      assert.equal(created.code, 0, created.stderr);
      assert.equal((await stagingCreations(source.pool)).length, 1);
    } finally {
      await source.drop();
    }
  },
);
