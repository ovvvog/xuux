/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07: `--force` أمامَ السياج وعطبُ COMMIT (‏WL-597، WL-624).
 *
 * جزءٌ من `tests/persistence/backup-restore.test.mjs` قبلَ قسمتِه في `WL-672` (`LIVE-82`): الاختباراتُ هنا منقولةٌ
 * حرفيّاً بترتيبِها، والعُدّةُ المشتركةُ في `tests/helpers/backup-restore-harness.mjs`. يجري في بقيّةِ الحزمةِ بمهلةِ
 * ملفٍّ 120 ث (‏لا في استثناءِ `WL-601`)، وكلُّ اختبارٍ يحملُ `PER_TEST_TIMEOUT_MS` (‏60 ث) صراحةً كما كان.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { up } from '../../src/persistence/migrator.mjs';
import { createIsolatedDatabase, skipWithoutDatabase } from '../helpers/pg.mjs';
import {
  CONTENT_DIGEST_FORMAT,
  CONTENT_DIGEST_VERSION,
  validateContentDigest,
} from '../../scripts/backup.mjs';
import {
  BACKUP_SCRIPT,
  RESTORE_SCRIPT,
  PER_TEST_TIMEOUT_MS,
  runNode,
  contentsDigest,
  fenceSchemaPresent,
  targetImage,
  waitForLockWait,
  seededBackup,
  raceTarget,
  installCommitGate,
  removeCommitGate,
  restoreWithCommitFault,
  assertCommitFaultOutcome,
  seedStaleTarget,
  ledgerInstalled,
  registerGoldenIntactCheck,
} from '../helpers/backup-restore-harness.mjs';

registerGoldenIntactCheck();

for (const [label, prepare, detail] of /** @type {const} */ ([
  [
    'قادحُ أحداثٍ xf_* بلا مخطّطِ fence',
    async (/** @type {import('pg').Pool} */ pool) => {
      // ‏`WL-599`: جدولٌ جانبيٌّ خارجَ `state` و`fence` بصفٍّ ومتسلسلة، لتقيسَ الصورةُ ما وراءَهما.
      await pool.query(
        `CREATE TABLE public.wl599_side (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text)`,
      );
      await pool.query(`INSERT INTO public.wl599_side (note) VALUES ('kept')`);
      await pool.query(
        `CREATE FUNCTION public.wl597_noop() RETURNS event_trigger LANGUAGE plpgsql AS $f$BEGIN END$f$`,
      );
      await pool.query(
        'CREATE EVENT TRIGGER xf_ddl_start ON ddl_command_start EXECUTE FUNCTION public.wl597_noop()',
      );
    },
    /قادح xf_ddl_start/,
  ],
  [
    'دفترٌ فيه الهجرةُ 0024 بلا مخطّطِ fence',
    async (/** @type {import('pg').Pool} */ pool) => {
      await pool.query(
        `INSERT INTO public.schema_migrations (version, name, checksum, applied_by)
         VALUES (24, 'fence', repeat('0', 64), 'wl597-test')`,
      );
    },
    /الهجرة 24/,
  ],
  [
    'فحصٌ يتعذّر (‏دفترٌ بلا عمودِ version)',
    async (/** @type {import('pg').Pool} */ pool) => {
      await pool.query('ALTER TABLE public.schema_migrations RENAME COLUMN version TO v');
    },
    /تعذّرَ فحصُ السياج.*42703/,
  ],
])) {
  test(
    `WL-597: ${label} ⇒ RESTORE_FENCE_CHECK_FAILED، رفضٌ مغلقٌ والهدفُ كما هو`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const backup = await seededBackup('fencecheck');
      const target = await createIsolatedDatabase('fencecheckdst');
      try {
        await up(target.pool, { to: 23 });
        await prepare(target.pool);
        assert.equal(await fenceSchemaPresent(target.pool), false);
        const before = await targetImage(target.pool);
        const restore = await runNode(
          [RESTORE_SCRIPT, backup.dump, '--database', target.name, '--force'],
          backup.sourceUrl,
        );
        assert.equal(restore.code, 1, restore.stdout);
        assert.match(restore.stderr, /\[RESTORE_FENCE_CHECK_FAILED\]/);
        assert.match(restore.stderr, detail);
        assert.doesNotMatch(restore.stdout, /RESTORE_OK/);
        assert.equal(await targetImage(target.pool), before, 'الرفضُ المغلقُ غيّرَ الهدف');
      } finally {
        await target.drop();
        await backup.source.drop();
      }
    },
  );
}

test(
  'WL-597 TOCTOU (A): سياجٌ يُنشأُ ويُلتزَمُ بعدَ فحصِ المخطّطِ وقبلَ المحو ⇒ الحجزُ يرفضُ والهدفُ كما هو',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('raceA');
    const race = await raceTarget('raceA');
    try {
      const before = await targetImage(race.target.pool);
      // يُعلِّقُ الاستعادةَ عندَ قراءةِ الدفترِ في الفحص — بعدَ أن رأت `to_regnamespace('fence')` غائباً.
      await race.holder.query('BEGIN');
      await race.holder.query('LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE');
      const running = runNode(
        [RESTORE_SCRIPT, backup.dump, '--database', race.target.name, '--force'],
        backup.sourceUrl,
      );
      assert.ok(
        await waitForLockWait(
          backup.source.pool,
          race.target.name,
          '%FROM public."schema_migrations" WHERE version%',
          race.pids,
        ),
        'الاستعادةُ لم تقف عندَ قراءةِ الدفترِ في الفحص',
      );
      await race.creator.query('CREATE SCHEMA fence');
      await race.holder.query('COMMIT');
      const restore = await running;
      assert.equal(restore.code, 1, restore.stdout);
      assert.match(restore.stderr, /\[RESTORE_TARGET_FENCED\]/);
      assert.match(restore.stderr, /أثناءَ الفحص/);
      assert.equal(
        await targetImage(race.target.pool, { omitSchema: 'fence' }),
        before,
        'محوٌ بعدَ إنشاءِ السياج',
      );
    } finally {
      await race.close();
      await backup.source.drop();
    }
  },
);

for (const finish of /** @type {const} */ (['COMMIT', 'ROLLBACK'])) {
  test(
    `WL-597 TOCTOU (B-${finish}): \`CREATE SCHEMA fence\` غيرُ مُلتزَمٍ قبلَ الاستعادة ⇒ الحجزُ ينتظرُه، ثمّ ${finish === 'COMMIT' ? 'يرفضُ والهدفُ كما هو' : 'يمضي ويستعيد'}`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const backup = await seededBackup(`raceB${finish}`);
      const race = await raceTarget(`raceB${finish}`);
      try {
        const before = await targetImage(race.target.pool);
        await race.creator.query('BEGIN');
        await race.creator.query('CREATE SCHEMA fence');
        const running = runNode(
          [RESTORE_SCRIPT, backup.dump, '--database', race.target.name, '--force'],
          backup.sourceUrl,
        );
        assert.ok(
          await waitForLockWait(
            backup.source.pool,
            race.target.name,
            // ‏`WL-624`: العبارةُ تصلُ من psql بفاصلتِها المنقوطة (‏`CREATE SCHEMA "fence";`).
            'CREATE SCHEMA "fence"%',
            race.pids,
          ),
          'الحجزُ لم ينتظر إنشاءَ السياجِ غيرَ المُلتزَم',
        );
        await race.creator.query(finish);
        const restore = await running;
        if (finish === 'COMMIT') {
          assert.equal(restore.code, 1, restore.stdout);
          assert.match(restore.stderr, /\[RESTORE_TARGET_FENCED\]/);
          assert.equal(
            await targetImage(race.target.pool, { omitSchema: 'fence' }),
            before,
            'محوٌ بعدَ التزامِ السياج',
          );
        } else {
          assert.equal(restore.code, 0, restore.stderr);
          assert.match(restore.stdout, /\[RESTORE_OK\]/);
          assert.equal(await contentsDigest(race.target.pool), backup.sourceDigest);
        }
      } finally {
        await race.close();
        await backup.source.drop();
      }
    },
  );
}

test(
  'WL-597/WL-624 TOCTOU (C): بعدَ الحجزِ ينتظرُ إنشاءُ السياجِ التزامَ الاستعادةِ كلِّها ثمّ يرفض — النافذةُ التي كانت بعدَ التزامِ المحوِ مغلقة',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('raceC');
    const race = await raceTarget('raceC');
    try {
      // يُعلِّقُ الاستعادةَ بعدَ الحجزِ عندَ `DROP SCHEMA state` (‏قفلٌ مشتركٌ على جدولٍ فيه).
      await race.holder.query('BEGIN');
      await race.holder.query('SELECT count(*) FROM state.models');
      const running = runNode(
        [RESTORE_SCRIPT, backup.dump, '--database', race.target.name, '--force'],
        backup.sourceUrl,
      );
      assert.ok(
        await waitForLockWait(
          backup.source.pool,
          race.target.name,
          'DROP SCHEMA IF EXISTS "state"%',
          race.pids,
        ),
        'الاستعادةُ لم تقف عندَ المحوِ بعدَ الحجز',
      );
      /** @type {string[]} */
      const order = [];
      const creating = race.creator.query('CREATE SCHEMA fence').then(
        () => order.push('fence-created'),
        (/** @type {any} */ error) => order.push(`fence-failed:${error.code}`),
      );
      assert.ok(
        await waitForLockWait(backup.source.pool, race.target.name, 'CREATE SCHEMA fence', [
          race.pids[0] ?? 0,
        ]),
        'إنشاءُ السياجِ لم ينتظر الحجز',
      );
      assert.deepEqual(order, [], 'أُنشئَ السياجُ قبلَ التزامِ الاستعادة');
      await race.holder.query('COMMIT');
      const restore = await running;
      await creating;
      // كانَ (‏`WL-597`): السياجُ يُنشأُ بعدَ التزامِ المحوِ وقبلَ `pg_restore`، فتسقطُ الاستعادةُ والهدفُ ممحوّ.
      // الآنَ (‏`WL-624`): المحوُ و`pg_restore` والتحقّقُ معاملةٌ واحدة، والاسمُ محجوزٌ فيها حتّى `COMMIT` — فلا
      // «بعدَ المحو» يتسلّلُ إليه الإنشاء. ينتظرُ إلى الالتزام، ثمّ يجدُ سياجَ النسخةِ المستعادِ فيسقط.
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      assert.equal(order.length, 1);
      assert.match(String(order[0]), /^fence-failed:(23505|42P06)$/);
      assert.equal(await contentsDigest(race.target.pool), backup.sourceDigest);
      const row = await race.target.pool.query(
        `SELECT 1 FROM state.models WHERE id = 'stale-model'`,
      );
      assert.equal(row.rowCount, 0, 'الصفُّ القديمُ باقٍ بعدَ استعادةٍ ناجحة');
    } finally {
      await race.close();
      await backup.source.drop();
    }
  },
);

test(
  'WL-624 (كانَ WL-600): `--force` وانقطاعٌ بعدَ التزامِ COMMIT — يُحسَمُ من الخادمِ نجاحاً، أو يُعلَنُ مجهولاً إن لم يُسأَل؛ والحالُ المستعادُ كاملاً في الحالين لا هدفٌ ممحوّ',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('commitafter');
    try {
      for (const mode of /** @type {const} */ (['after', 'after-down'])) {
        const target = await createIsolatedDatabase(`commit${mode.replace('-', '')}`);
        try {
          await seedStaleTarget(target.pool);
          const restore = await restoreWithCommitFault(backup, target.name, mode, ['--force']);
          assertCommitFaultOutcome(restore, mode);
          // كانَ هنا (‏`WL-600`): المحوُ مُلتزَمٌ منفرداً والهدفُ ممحوٌّ بلا استعادة. الآنَ لا التزامَ إلا للكلّ.
          assert.equal(await contentsDigest(target.pool), backup.sourceDigest, mode);
          assert.equal(await ledgerInstalled(target.pool), true, mode);
        } finally {
          await target.drop();
        }
      }
    } finally {
      await backup.source.drop();
    }
  },
);

test(
  'WL-624 (كانَ WL-600): `--force` و COMMIT لم يصل، أو أُنهيَت الجلسةُ عندَه (‏FATAL)، أو رُفِضَ (‏ERROR)، أو انقطاعٌ قبلَه ⇒ فشلٌ مسمّى قطعيّ — والهدفُ كما هو بالصورةِ الكاملة في الأربع',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('commitkeep');
    const target = await createIsolatedDatabase('commitkeep');
    try {
      await seedStaleTarget(target.pool);
      for (const mode of /** @type {const} */ (['before', 'fatal', 'error', 'drop'])) {
        if (mode === 'fatal' || mode === 'error') await installCommitGate(target.pool, mode);
        const before = await targetImage(target.pool);
        const restore = await restoreWithCommitFault(backup, target.name, mode, ['--force']);
        assertCommitFaultOutcome(restore, mode);
        assert.equal(await targetImage(target.pool), before, `${mode}: الهدفُ تغيّر`);
        const stale = await target.pool.query(
          `SELECT 1 FROM state.models WHERE id = 'stale-model'`,
        );
        assert.equal(stale.rowCount, 1, `${mode}: الصفُّ القديمُ لم يعدْ مقروءاً`);
        await removeCommitGate(target.pool);
      }
    } finally {
      await target.drop();
      await backup.source.drop();
    }
  },
);

test(
  'WL-606: نسخةٌ حديثةٌ تحملُ بصمةَ محتوىً سليمة، والاستعادةُ تعلنُ [RESTORE_OK] و[CONTENT_VERIFIED] معاً',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('digestok');
    const target = await createIsolatedDatabase('digestokdst');
    try {
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      const digest = validateContentDigest(manifest.contentDigest);
      assert.ok(digest, 'النسخةُ الحديثةُ بلا بصمة');
      assert.equal(digest.format, CONTENT_DIGEST_FORMAT);
      assert.equal(digest.version, CONTENT_DIGEST_VERSION);
      // النطاقُ مُعلَنٌ في البيانِ نفسِه، ومعه ما لا يغطّيه.
      assert.ok(Array.isArray(digest.scope['notCovered']));
      assert.ok(
        /** @type {string[]} */ (digest.scope['notCovered']).some((s) => /privileges/.test(s)),
      );
      // الجداولُ في البصمةِ هي جداولُ عدّاداتِ البيانِ نفسُها، بالأعدادِ نفسِها.
      assert.deepEqual(Object.keys(digest.tables).sort(), Object.keys(manifest.rowCounts).sort());
      for (const [name, entry] of Object.entries(digest.tables)) {
        assert.equal(Number(entry.rows), manifest.rowCounts[name], name);
      }
      const verify = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(verify.code, 0, verify.stderr);
      assert.match(verify.stdout, /\[CONTENT_DIGEST_PRESENT\]/);
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      assert.match(restore.stdout, new RegExp(`\\[CONTENT_VERIFIED\\].*${digest.sha256}`));
      assert.equal(await ledgerInstalled(target.pool), true);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);
