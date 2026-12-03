/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07: بصمةُ المحتوى وإصداراتُها (‏WL-606، WL-659، WL-660).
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
import test from 'node:test';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import {
  COVERAGE_MATRIX,
  coverageDiff,
  coverageProbe,
  createIsolatedDatabase,
  skipWithoutDatabase,
} from '../helpers/pg.mjs';
import {
  digestScope,
  DIGEST_SETTINGS,
  canonicalJson,
  contentDigestDifferences,
} from '../../scripts/backup.mjs';
import { CONTENT_VERIFICATION, restoreBackup } from '../../scripts/restore.mjs';
import {
  BACKUP_SCRIPT,
  RESTORE_SCRIPT,
  PER_TEST_TIMEOUT_MS,
  runNode,
  quoteIdent,
  databaseUrlFor,
  contentsDigest,
  targetImage,
  seedEveryTable,
  restoreWrapper,
  seededBackup,
  editManifest,
  databaseExists,
  ledgerInstalled,
  resealDigest,
  digestScratch,
  WL608_ROLE,
  wl608RoundTrip,
  registerGoldenIntactCheck,
} from '../helpers/backup-restore-harness.mjs';

registerGoldenIntactCheck();

test(
  'WL-606 انحدار: محتوىً مختلفٌ بعددِ الصفوفِ نفسِه لا يمرُّ (‏كانَ يمرُّ [RESTORE_OK] قبلَ البصمة)',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const source = await createIsolatedDatabase('digestswap');
    const target = await createIsolatedDatabase('digestswapdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-digestswap-')));
    const before = path.join(dir, 'before.dump');
    const after = path.join(dir, 'after.dump');
    try {
      await up(source.pool);
      await seedEveryTable(source.pool);
      const sourceUrl = databaseUrlFor(source.name);
      assert.equal((await runNode([BACKUP_SCRIPT, 'create', before], sourceUrl)).code, 0);
      // تغييرُ محتوىً بلا تغييرِ عدد: الأعدادُ ونسخةُ الهجرةِ متطابقتان في النسختين.
      await source.pool.query(`UPDATE state.agents SET name = 'Agent Changed'`);
      assert.equal((await runNode([BACKUP_SCRIPT, 'create', after], sourceUrl)).code, 0);
      const mBefore = JSON.parse(fs.readFileSync(`${before}.manifest.json`, 'utf8'));
      const mAfter = JSON.parse(fs.readFileSync(`${after}.manifest.json`, 'utf8'));
      assert.deepEqual(
        mAfter.rowCounts,
        mBefore.rowCounts,
        'الأعدادُ يجبُ أن تتطابقَ كي يقيسَ الاختبار',
      );
      assert.notEqual(
        mAfter.contentDigest.tables.agents.sha256,
        mBefore.contentDigest.tables.agents.sha256,
      );
      // أرشيفٌ لا يطابقُ بصمتَه: محتوى «بعد» مع بصمةِ «قبل» (‏وتجزئةُ الملفِّ صحيحة، فلا يكشفُه `verify`).
      editManifest(after, (m) => {
        m.contentDigest = mBefore.contentDigest;
      });
      const verify = await runNode([BACKUP_SCRIPT, 'verify', after], sourceUrl);
      assert.equal(verify.code, 0, verify.stderr);
      const targetBefore = await targetImage(target.pool);
      const restore = await runNode([RESTORE_SCRIPT, after, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 1, restore.stdout);
      assert.doesNotMatch(restore.stdout, /RESTORE_OK/);
      assert.match(restore.stderr, /\[RESTORE_CONTENT_MISMATCH\].*table agents: sha256/);
      // والمخالفةُ في `agents` وحدَه: الأعدادُ (‏المتطابقةُ أعلاه في البيانين) لم تُخالِف — أي أنَّ التحقّقَ
      // القديمَ وحدَه كانَ سيقبلُه.
      assert.doesNotMatch(restore.stderr, /RESTORE_ROW_COUNT_MISMATCH/);
      // ‏`WL-624`: كانَ المحتوى المخالفُ يبقى في الهدفِ والدفترُ مرحليّاً في `state`؛ الآنَ التحقّقُ قبلَ
      // ‏`COMMIT` في المعاملةِ نفسِها ⇒ لا `state` ولا دفترَ ولا مرحليّ — الهدفُ كما كانَ بالضبط.
      assert.equal(await ledgerInstalled(target.pool), false);
      const leftover = await target.pool.query(`SELECT to_regnamespace('state') IS NULL AS absent`);
      assert.equal(leftover.rows[0].absent, true);
      assert.equal(await targetImage(target.pool), targetBefore);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

for (const [
  label,
  edit,
  code,
] of /** @type {Array<[string, (m: Record<string, any>) => void, string]>} */ ([
  [
    'قيمةُ تجزئةِ جدولٍ مُعدَّلةٌ بلا إعادةِ ختم',
    (m) => {
      m.contentDigest.tables.agents.sha256 = '0'.repeat(64);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'البصمةُ ليست كائناً',
    (m) => {
      m.contentDigest = 'sha256:abc';
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'الجداولُ غائبةٌ من البصمة',
    (m) => {
      delete m.contentDigest.tables;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'عددُ صفوفٍ ليس عدداً عشريّاً',
    (m) => {
      m.contentDigest.tables.agents.rows = 1;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'إصدارٌ أحدثُ غيرُ مدعوم',
    (m) => {
      // ‏`WL-659`: الإصدارُ 2 صارَ الحاليّ، فالأحدثُ غيرُ المدعومِ 3.
      m.contentDigest.version = 3;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_UNSUPPORTED',
  ],
  [
    'الإصدارُ 2 بلا بنية',
    (m) => {
      delete m.contentDigest.structure;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'فئةُ بنيةٍ محذوفة',
    (m) => {
      delete m.contentDigest.structure.categories.views;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'كائنُ بنيةٍ معدَّلٌ بلا إعادةِ ختمِ فئتِه',
    (m) => {
      const objects = m.contentDigest.structure.categories.indexes.objects;
      const [first] = Object.keys(objects);
      assert.ok(first, 'فئةُ الفهارسِ فارغة');
      objects[first] = 'e'.repeat(64);
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'بنيةٌ في الإصدار 1',
    (m) => {
      m.contentDigest.version = 1;
      resealDigest(m.contentDigest);
    },
    'BACKUP_DIGEST_INVALID',
  ],
  [
    'صيغةٌ غريبة',
    (m) => {
      m.contentDigest.format = 'other.digest';
    },
    'BACKUP_DIGEST_UNSUPPORTED',
  ],
])) {
  test(
    `WL-606: بصمةٌ في البيان — ${label} ⇒ ${code} في verify والاستعادة، والهدفُ لا يُنشأ`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dump } = await seededBackup(`dg${code.slice(14, 18)}`);
      const targetName = `wl606_absent_${crypto.randomBytes(4).toString('hex')}`;
      try {
        editManifest(dump, edit);
        const verify = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
        assert.equal(verify.code, 1, verify.stdout);
        assert.match(verify.stderr, new RegExp(`\\[${code}\\]`));
        for (const extra of [[], ['--allow-unverified']]) {
          const restore = await runNode(
            [RESTORE_SCRIPT, dump, '--database', targetName, ...extra],
            sourceUrl,
          );
          assert.equal(restore.code, 1, restore.stdout);
          assert.match(restore.stderr, new RegExp(`\\[${code}\\]`));
          assert.doesNotMatch(restore.stdout, /RESTORE_OK|RESTORE_UNVERIFIED/);
          // ‏`--allow-unverified` يخصُّ الغيابَ وحدَه؛ لا يُسكِتُ بصمةً حاضرةً تالفة.
          assert.equal(await databaseExists(source.pool, targetName), false);
        }
      } finally {
        await source.pool.query(`DROP DATABASE IF EXISTS ${quoteIdent(targetName)}`);
        await source.drop();
      }
    },
  );
}

test(
  'WL-659: نسخةٌ ببصمةِ الإصدار 1 (‏قبلَ البنية) تُستعادُ متحقَّقةً بنطاقِها، والإصدارُ الرئيسيُّ المختلفُ يُرفَضُ بسببٍ مُسمّى',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('digestv1');
    const t1 = await createIsolatedDatabase('digestv1dst');
    const t2 = await createIsolatedDatabase('digestmajdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-digestmaj-')));
    const dump2 = path.join(dir, 'state.dump');
    fs.copyFileSync(dump, dump2);
    fs.copyFileSync(`${dump}.manifest.json`, `${dump2}.manifest.json`);
    try {
      editManifest(dump, (m) => {
        assert.equal(m.contentDigest.version, 2);
        delete m.contentDigest.structure;
        m.contentDigest.version = 1;
        m.contentDigest.scope = digestScope(1);
        resealDigest(m.contentDigest);
      });
      const r1 = await runNode([RESTORE_SCRIPT, dump, '--database', t1.name], sourceUrl);
      assert.equal(r1.code, 0, r1.stderr);
      assert.match(r1.stdout, /\[CONTENT_VERIFIED\]/);
      editManifest(dump2, (m) => {
        m.contentDigest.structure.serverMajor -= 1;
        resealDigest(m.contentDigest);
      });
      const before = await targetImage(t2.pool);
      const { wrapper, argsLog } = await restoreWrapper(dir, {});
      const r2 = await runNode([RESTORE_SCRIPT, dump2, '--database', t2.name], sourceUrl, {
        PG_RESTORE: wrapper,
      });
      assert.equal(r2.code, 1, r2.stdout);
      assert.doesNotMatch(r2.stdout, /RESTORE_OK|CONTENT_VERIFIED|RESTORE_STRUCTURE_UNVERIFIED/);
      // ‏`WL-660`: رفضٌ مُسمّى **قبلَ اللمس** يذكرُ الإذنَ الصريح — لا `RESTORE_CONTENT_MISMATCH` بعدَ تحميلِ الأرشيف.
      assert.match(r2.stderr, /\[RESTORE_CROSS_MAJOR_STRUCTURE\].*--allow-cross-major-structure/su);
      assert.doesNotMatch(r2.stderr, /RESTORE_CONTENT_MISMATCH/);
      assert.equal(fs.existsSync(argsLog), false, 'pg_restore نُوديَ — الرفضُ لم يكنْ قبلَ اللمس');
      assert.equal(await targetImage(t2.pool), before);
    } finally {
      await t2.drop();
      await t1.drop();
      await source.drop();
    }
  },
);

test(
  'WL-660: --allow-cross-major-structure يستعيدُ بنيةً من إصدارٍ رئيسيٍّ آخر بتحقّقِ البياناتِ وحدَها ويُعلنُ [RESTORE_STRUCTURE_UNVERIFIED] لا [RESTORE_OK]، ولا يُسكِتُ بياناتٍ مخالفة',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('xmajor');
    const ok = await createIsolatedDatabase('xmajorokdst');
    const bad = await createIsolatedDatabase('xmajorbaddst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-xmajor-')));
    const dumpBad = path.join(dir, 'state.dump');
    fs.copyFileSync(dump, dumpBad);
    fs.copyFileSync(`${dump}.manifest.json`, `${dumpBad}.manifest.json`);
    try {
      editManifest(dump, (m) => {
        m.contentDigest.structure.serverMajor -= 1;
        resealDigest(m.contentDigest);
      });
      const allowed = await runNode(
        [RESTORE_SCRIPT, dump, '--database', ok.name, '--allow-cross-major-structure'],
        sourceUrl,
      );
      assert.equal(allowed.code, 0, allowed.stderr);
      assert.match(allowed.stdout, /\[RESTORE_STRUCTURE_UNVERIFIED\]/);
      assert.match(allowed.stdout, /\[CONTENT_DATA_VERIFIED\]/);
      assert.doesNotMatch(allowed.stdout, /RESTORE_OK|\[CONTENT_VERIFIED\]/);
      // البياناتُ استُعيدت فعلاً: الأعدادُ كما في البيان.
      const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
      const agents = await ok.pool.query('SELECT count(*)::int AS n FROM agents');
      assert.equal(agents.rows[0].n, manifest.rowCounts.agents);
      // الإذنُ يخصُّ البنيةَ وحدَها: جدولٌ مخالفٌ يُرفَضُ معه، والهدفُ كما كان.
      editManifest(dumpBad, (m) => {
        m.contentDigest.structure.serverMajor -= 1;
        m.contentDigest.tables.agents.sha256 = '0'.repeat(64);
        resealDigest(m.contentDigest);
      });
      const before = await targetImage(bad.pool);
      const rejected = await runNode(
        [RESTORE_SCRIPT, dumpBad, '--database', bad.name, '--allow-cross-major-structure'],
        sourceUrl,
      );
      assert.equal(rejected.code, 1, rejected.stdout);
      assert.doesNotMatch(
        rejected.stdout,
        /RESTORE_OK|RESTORE_STRUCTURE_UNVERIFIED|CONTENT_DATA_VERIFIED/,
      );
      assert.match(rejected.stderr, /\[RESTORE_CONTENT_MISMATCH\].*table agents: sha256/);
      assert.equal(await targetImage(bad.pool), before);
      // والإذنُ لا يُسقِطُ البنيةَ على الإصدارِ نفسِه: كائنٌ بنيويٌّ مخالفٌ يُرفَضُ معه.
      const dumpSame = path.join(dir, 'same.dump');
      fs.copyFileSync(dump, dumpSame);
      fs.copyFileSync(`${dump}.manifest.json`, `${dumpSame}.manifest.json`);
      editManifest(dumpSame, (m) => {
        m.contentDigest.structure.serverMajor += 1;
        const objects = m.contentDigest.structure.categories.columns.objects;
        const first = Object.keys(objects)[0];
        assert.ok(first !== undefined);
        objects[first] = '0'.repeat(64);
        m.contentDigest.structure.categories.columns.sha256 = crypto
          .createHash('sha256')
          .update(canonicalJson(objects), 'utf8')
          .digest('hex');
        resealDigest(m.contentDigest);
      });
      const beforeSame = await targetImage(bad.pool);
      const sameMajor = await runNode(
        [RESTORE_SCRIPT, dumpSame, '--database', bad.name, '--allow-cross-major-structure'],
        sourceUrl,
      );
      assert.equal(sameMajor.code, 1, sameMajor.stdout);
      assert.doesNotMatch(sameMajor.stdout, /RESTORE_OK|RESTORE_STRUCTURE_UNVERIFIED/);
      assert.match(sameMajor.stderr, /\[RESTORE_CONTENT_MISMATCH\].*structure columns .*: مختلف/su);
      assert.equal(await targetImage(bad.pool), beforeSame);
    } finally {
      await bad.drop();
      await ok.drop();
      await source.drop();
    }
  },
);

test(
  'WL-606: بيانٌ مُزوَّرٌ متّسقٌ مع نفسِه يجتازُ verify ثمّ يُرفَضُ RESTORE_CONTENT_MISMATCH (‏الختمُ ليس توقيعاً)',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('digestforge');
    const target = await createIsolatedDatabase('digestforgedst');
    try {
      editManifest(dump, (m) => {
        m.contentDigest.tables.agents.sha256 = 'f'.repeat(64);
        resealDigest(m.contentDigest);
      });
      assert.equal((await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl)).code, 0);
      const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
      assert.equal(restore.code, 1, restore.stdout);
      assert.match(restore.stderr, /\[RESTORE_CONTENT_MISMATCH\].*table agents: sha256/);
      assert.equal(await ledgerInstalled(target.pool), false);
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'WL-606: نسخةٌ قديمةٌ بلا بصمة ⇒ RESTORE_DIGEST_MISSING قبلَ اللمس؛ وبـ--allow-unverified ⇒ [RESTORE_UNVERIFIED] لا [RESTORE_OK]',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump, sourceDigest } = await seededBackup('digestlegacy');
    const busy = await createIsolatedDatabase('digestlegacybusy');
    const fresh = await createIsolatedDatabase('digestlegacydst');
    try {
      // بيانٌ بصيغةِ ما قبلَ `WL-606` حرفيّاً: لا `contentDigest` ولا `contentDigestMs`.
      editManifest(dump, (m) => {
        delete m.contentDigest;
        delete m.contentDigestMs;
      });
      const verify = await runNode([BACKUP_SCRIPT, 'verify', dump], sourceUrl);
      assert.equal(verify.code, 0, verify.stderr);
      assert.match(verify.stdout, /\[CONTENT_DIGEST_ABSENT\]/);

      // الرفضُ قبلَ اللمس، حتّى مع `--force` فوقَ قاعدةٍ مشغولة.
      await up(busy.pool);
      await seedEveryTable(busy.pool);
      const busyBefore = await contentsDigest(busy.pool);
      const refused = await runNode(
        [RESTORE_SCRIPT, dump, '--database', busy.name, '--force'],
        sourceUrl,
      );
      assert.equal(refused.code, 1, refused.stdout);
      assert.match(refused.stderr, /\[RESTORE_DIGEST_MISSING\]/);
      assert.doesNotMatch(refused.stdout, /RESTORE_OK/);
      assert.equal(await contentsDigest(busy.pool), busyBefore, 'الرفضُ لمسَ الهدف');

      // القرارُ الصريح: تُستعادُ، والعلامةُ تقولُ إنّها غيرُ متحقَّقة — ولا تحوي `RESTORE_OK`.
      const allowed = await runNode(
        [RESTORE_SCRIPT, dump, '--database', fresh.name, '--allow-unverified'],
        sourceUrl,
      );
      assert.equal(allowed.code, 0, allowed.stderr);
      assert.match(allowed.stdout, /\[RESTORE_UNVERIFIED\]/);
      assert.doesNotMatch(allowed.stdout, /RESTORE_OK|CONTENT_VERIFIED/);
      assert.equal(
        await contentsDigest(fresh.pool),
        sourceDigest,
        'الاستعادةُ القديمةُ تبقى صالحة',
      );
      assert.equal(await ledgerInstalled(fresh.pool), true);
      // والعقدُ البرمجيّ يميّزُها آليّاً لا بنصّ.
      const second = await createIsolatedDatabase('digestlegacyapi');
      try {
        const outcome = await restoreBackup(
          { dumpPath: dump, database: second.name, force: false, allowUnverified: true },
          sourceUrl,
        );
        assert.equal(outcome.contentVerification, CONTENT_VERIFICATION.NO_DIGEST);
      } finally {
        await second.drop();
      }
    } finally {
      await fresh.drop();
      await busy.drop();
      await source.drop();
    }
  },
);

test(
  'WL-606: حساسيّةُ البصمةِ وحتميّتُها — فراغ، NULL مقابلَ نصٍّ فارغ، bytea، ترتيبُ الإدراج، تبادلُ قيمٍ، تكرار، نوعُ عمود',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const table = `CREATE TABLE state.t (id integer, a text, b bytea, f double precision, ts timestamptz)`;
    /** @type {[string, string, string]} */
    const rows = [
      `(1, 'x', '\\x00ff'::bytea, 0.1, '2026-05-05T10:00:00Z')`,
      `(2, '', '\\x'::bytea, 1e-300, '1999-12-31T23:59:59.123456Z')`,
      `(3, NULL, NULL, NULL, NULL)`,
    ];
    const ins = (/** @type {string[]} */ r) => `INSERT INTO state.t VALUES ${r.join(', ')}`;
    const base = await digestScratch('dgbase', [table, ins(rows)]);

    // حتميّة: ترتيبُ إدراجٍ معكوسٌ وقاعدةٌ أخرى وإعداداتُ جلسة ⇒ البصمةُ نفسُها.
    const reversed = await digestScratch('dgrev', [table, ins([...rows].reverse())]);
    assert.deepEqual(contentDigestDifferences(base, reversed), []);
    assert.equal(reversed.sha256, base.sha256);
    // وصفوفٌ «ميّتة» بعدَ تحديثٍ يعيدُ القيمةَ نفسَها لا تغيّرُ شيئاً.
    const churned = await digestScratch('dgchurn', [
      table,
      ins(rows),
      `UPDATE state.t SET a = a || '' WHERE id = 1`,
    ]);
    assert.equal(churned.sha256, base.sha256);

    // جدولٌ فارغ: صفر صفوف وتجزئةُ الفراغ.
    const empty = await digestScratch('dgempty', [table]);
    assert.equal(empty.tables['t']?.rows, '0');
    assert.equal(empty.tables['t']?.sha256, crypto.createHash('sha256').update('').digest('hex'));
    assert.deepEqual(contentDigestDifferences(base, empty), ['table t: rows+sha256']);

    /** @type {Array<[string, string[]]>} */
    const variants = [
      [
        'NULL بدلَ النصِّ الفارغ',
        [rows[0], `(2, NULL, '\\x'::bytea, 1e-300, '1999-12-31T23:59:59.123456Z')`, rows[2]],
      ],
      ['نصٌّ فارغٌ بدلَ NULL', [rows[0], rows[1], `(3, '', NULL, NULL, NULL)`]],
      [
        'بايتٌ واحدٌ في bytea',
        [`(1, 'x', '\\x00fe'::bytea, 0.1, '2026-05-05T10:00:00Z')`, rows[1], rows[2]],
      ],
      ['bytea فارغٌ بدلَ NULL', [rows[0], rows[1], `(3, NULL, '\\x'::bytea, NULL, NULL)`]],
      [
        'آخرُ رقمٍ في عددٍ عشريّ',
        [
          `(1, 'x', '\\x00ff'::bytea, 0.10000000000000002, '2026-05-05T10:00:00Z')`,
          rows[1],
          rows[2],
        ],
      ],
      [
        'ميكروثانيةٌ في الزمن',
        [rows[0], `(2, '', '\\x'::bytea, 1e-300, '1999-12-31T23:59:59.123457Z')`, rows[2]],
      ],
      [
        'تبادلُ قيمتَين بينَ صفَّين',
        [
          `(1, '', '\\x00ff'::bytea, 0.1, '2026-05-05T10:00:00Z')`,
          `(2, 'x', '\\x'::bytea, 1e-300, '1999-12-31T23:59:59.123456Z')`,
          rows[2],
        ],
      ],
      ['صفٌّ مكرَّرٌ بدلَ آخرَ (‏العددُ نفسُه)', [rows[0], rows[0], rows[2]]],
      [
        'فاصلةٌ داخلَ نصٍّ تحاكي حدودَ الحقول',
        [`(1, 'x,\\\\x00ff', NULL, 0.1, '2026-05-05T10:00:00Z')`, rows[1], rows[2]],
      ],
    ];
    for (const [why, variant] of variants) {
      const other = await digestScratch('dgvar', [table, ins(variant)]);
      assert.equal(other.tables['t']?.rows, '3', why);
      assert.deepEqual(contentDigestDifferences(base, other), ['table t: sha256'], why);
    }
    // نوعُ عمودٍ مختلفٌ بالقيمِ النصّيّةِ نفسِها: توقيعُ الأعمدةِ يكشفُه.
    const retyped = await digestScratch('dgtype', [
      table.replace('a text', 'a varchar(10)'),
      ins(rows),
    ]);
    // ‏`WL-659`: والبنيةُ (‏v2) تراه أيضاً في فئةِ الأعمدةِ وحدَها.
    assert.deepEqual(contentDigestDifferences(base, retyped), [
      'table t: columns',
      'structure columns state.t.a: مختلف',
    ]);
    // جدولٌ زائدٌ أو ناقص، ودفترٌ مختلف.
    const extra = await digestScratch('dgextra', [
      table,
      ins(rows),
      `CREATE TABLE state.u (x int)`,
    ]);
    assert.deepEqual(contentDigestDifferences(base, extra), [
      'table u: غيرُ موجودٍ في النسخة',
      'structure relations state.u: غيرُ موجودٍ في النسخة',
      'structure columns state.u.x: غيرُ موجودٍ في النسخة',
    ]);
    const ledger = await digestScratch('dgledger', [
      table,
      ins(rows),
      `UPDATE public.schema_migrations SET applied_by = 'other'`,
    ]);
    assert.deepEqual(contentDigestDifferences(base, ledger), ['ledger']);
  },
);

test(
  'WL-606: المتسلسلات — تقدّمٌ مقبول (‏خارجَ MVCC)، وتراجعٌ أو زيادةٌ مختلفة مرفوضان',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const seq = (/** @type {string} */ setval) => [
      `CREATE SEQUENCE state.s`,
      `SELECT setval('state.s', ${setval})`,
    ];
    const base = await digestScratch('dgseq', seq('10'));
    assert.deepEqual(base.sequences['s'], { lastValue: '10', isCalled: true, increment: '1' });
    assert.deepEqual(contentDigestDifferences(base, await digestScratch('dgseqa', seq('12'))), []);
    assert.deepEqual(contentDigestDifferences(base, await digestScratch('dgseqb', seq('9'))), [
      'sequence s: behind snapshot',
    ]);
    // ‏`is_called = false` عندَ 10 تعني أنّ التاليةَ 10 لا 11 ⇒ خلفَ اللقطة.
    assert.deepEqual(
      contentDigestDifferences(base, await digestScratch('dgseqc', seq('10, false'))),
      ['sequence s: behind snapshot'],
    );
    const decreasing = await digestScratch('dgseqd', [
      `CREATE SEQUENCE state.s INCREMENT BY -1 MINVALUE -100 MAXVALUE 100 START WITH 10`,
    ]);
    // ‏`WL-659`: تعريفُ المتسلسلةِ بنيةٌ أيضاً — يُرى في `sequenceDefs` وحدَها.
    assert.deepEqual(contentDigestDifferences(base, decreasing), [
      'sequence s: increment',
      'structure sequenceDefs state.s: مختلف',
    ]);
    assert.deepEqual(contentDigestDifferences(base, await digestScratch('dgseqe', [])), [
      'sequence s: غائبٌ عن المستعاد',
      'structure relations state.s: غائبٌ عن المستعاد',
      'structure sequenceDefs state.s: غائبٌ عن المستعاد',
    ]);
  },
);

test(
  'WL-608 DIGEST-COVERAGE: نسخٌ/استعادةٌ حقيقيّان — فئاتُ الأرشيفِ تعبرُ متطابقة، والمالكون والصلاحيّاتُ والكائناتُ الكبيرةُ وقوادحُ الأحداثِ تضيعُ تصميماً',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async (t) => {
    const rt = await wl608RoundTrip('cov608rt');
    try {
      const before = await coverageProbe(rt.source.pool, { settings: DIGEST_SETTINGS });
      const after = await coverageProbe(rt.target.pool, { settings: DIGEST_SETTINGS });
      // النسخُ نفسُه يكتبُ في المصدر: ‏fence.ddl_audit يسجّلُ إنشاءَ الجدولِ المرحليِّ وحذفَه. يُقاسُ السببُ لا يُفترَض:
      // المصدرُ قبلَ النسخِ وبعدَه يختلفُ في هذا الجدولِ وحدَه، والهدفُ يطابقُ أحدَهما أو يقعُ بينَهما بعددِ صفوفِه.
      assert.deepEqual(coverageDiff(/** @type {any} */ (rt.preBackup), before), {
        fenceRows: ['ddl_audit'],
      });
      const audit = (/** @type {any} */ p) =>
        Number(new Map(p.categories['fenceRows'].entries).get('ddl_audit')[0]);
      assert.ok(
        audit(rt.preBackup) <= audit(after) && audit(after) <= audit(before),
        'ddl_audit بينَ لقطتَي المصدر',
      );
      const diff = coverageDiff(before, after);
      if (diff['fenceRows']?.join() === 'ddl_audit') delete diff['fenceRows'];
      t.diagnostic(`PG${before.pgMajor} diff=${JSON.stringify(diff)}`);
      for (const [name, row] of Object.entries(COVERAGE_MATRIX)) {
        const entries = before.categories[name]?.entries ?? [];
        if (row.roundTrip === 'equal') {
          assert.ok(entries.length > 0 || name === 'comments', `${name}: المصدرُ بلا كائنٍ يُقاس`);
          assert.equal(diff[name], undefined, `${name} في الأرشيفِ ويجبُ أن يعبر: ${diff[name]}`);
        }
      }
      // ما يضيعُ تصميماً — مقيساً لا موصوفاً:
      const entry = (/** @type {any} */ p, /** @type {string} */ c, /** @type {string} */ k) =>
        JSON.stringify(new Map(p.categories[c].entries).get(k));
      assert.match(entry(before, 'grants', 'rel:state.wl608_cov'), new RegExp(WL608_ROLE));
      assert.doesNotMatch(
        entry(after, 'grants', 'rel:state.wl608_cov'),
        new RegExp(WL608_ROLE),
        'GRANT لا يعبرُ (‏--no-privileges)',
      );
      assert.ok(
        diff['owners'],
        'المالكون لا يعبرون (‏--no-owner): المالكُ في الهدفِ مُنفِّذُ الاستعادة',
      );
      assert.ok(diff['largeObjects'], 'الكائنُ الكبيرُ لا يعبرُ (‏--schema)');
      assert.equal(after.categories['largeObjects']?.entries.length, 0);
      assert.ok(
        (before.categories['eventTriggers']?.entries.length ?? 0) > 0,
        'السياجُ يُثبِّتُ قوادحَ أحداثٍ في المصدر',
      );
      assert.equal(after.categories['eventTriggers']?.entries.length, 0, 'قوادحُ الأحداثِ لا تعبر');
      // الأدوارُ على مستوى العنقود: تطابقُها هنا لأنّ الاختبارَ على العنقودِ نفسِه، لا لأنّ النسخةَ نقلتها.
      assert.equal(diff['roles'] === undefined || Array.isArray(diff['roles']), true);
      // ولا شيءَ آخرُ يختلف: الفروقُ كلُّها في فئاتٍ خارجَ الأرشيف.
      for (const name of Object.keys(diff)) {
        assert.equal(
          /** @type {Record<string, { inArchive: boolean }>} */ (COVERAGE_MATRIX)[name]?.inArchive,
          false,
          `${name} اختلفت وهي في الأرشيف`,
        );
      }
    } finally {
      await rt.cleanup();
    }
  },
);
