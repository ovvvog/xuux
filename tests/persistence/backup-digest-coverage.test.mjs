/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07: تغطيةُ البصمةِ والأصالةُ وTOCTOU (‏WL-608، WL-614، WL-615، WL-624).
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
  MANIFEST_AUTH_REASONS,
  signManifestPrototype,
  verifyManifestPrototype,
  coverageDiff,
  coverageProbe,
  createIsolatedDatabase,
  skipWithoutDatabase,
} from '../helpers/pg.mjs';
import { DIGEST_SETTINGS } from '../../scripts/backup.mjs';
import {
  BACKUP_SCRIPT,
  RESTORE_SCRIPT,
  PER_TEST_TIMEOUT_MS,
  runNode,
  databaseUrlFor,
  contentsDigest,
  fenceSchemaPresent,
  targetImage,
  seedEveryTable,
  restoreWrapper,
  sha256Of,
  sharedGoldenBackup,
  seededBackup,
  editManifest,
  installCommitGate,
  restoreWithCommitFault,
  assertCommitFaultOutcome,
  resealDigest,
  wl608RoundTrip,
  productionDigestDiff,
  trojanArchive,
  swappingRestoreWrapper,
  swappingListWrapper,
  ledgerPlacement,
  registerGoldenIntactCheck,
} from '../helpers/backup-restore-harness.mjs';

registerGoldenIntactCheck();

test(
  'WL-608/WL-659 DIGEST-COVERAGE: تلاعبٌ بكلِّ فئةٍ بنيويّةٍ بعدَ الاستعادة كانت بصمةُ WL-606 لا تراه، وتراه بصمةُ الإنتاجِ v2 في فئتِه وحدَها كما يراه النموذج',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async (t) => {
    const rt = await wl608RoundTrip('cov608gap');
    try {
      const tampers = /** @type {Array<[string, string]>} */ ([
        ['constraints', `ALTER TABLE state.wl608_cov DROP CONSTRAINT wl608_n_small`],
        ['indexes', `DROP INDEX state.wl608_cov_m`],
        ['triggers', `ALTER TABLE state.wl608_cov DISABLE TRIGGER wl608_trg`],
        [
          'routines',
          `CREATE OR REPLACE FUNCTION state.wl608_fn() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.n := 999; RETURN NEW; END$$`,
        ],
        ['policies', `ALTER POLICY wl608_pol ON state.wl608_cov USING (true)`],
        ['relations', `ALTER TABLE state.wl608_cov DISABLE ROW LEVEL SECURITY`],
        ['columns', `ALTER TABLE state.wl608_cov ALTER COLUMN n SET DEFAULT 2`],
        [
          'views',
          `CREATE OR REPLACE VIEW state.wl608_v AS SELECT id, n FROM state.wl608_cov WHERE n > 2`,
        ],
        ['types', `ALTER TYPE state.wl608_mood ADD VALUE 'c'`],
        ['comments', `COMMENT ON TABLE state.wl608_cov IS 'tampered'`],
      ]);
      let prev = await coverageProbe(rt.target.pool, { settings: DIGEST_SETTINGS });
      assert.deepEqual(await productionDigestDiff(rt.target.pool, rt.manifest), []);
      assert.deepEqual(await productionDigestDiff(rt.target.pool, rt.manifestV1), []);
      /** @type {Set<string>} */
      const seen = new Set();
      for (const [category, sql] of tampers) {
        await rt.target.pool.query(sql);
        const next = await coverageProbe(rt.target.pool, { settings: DIGEST_SETTINGS });
        assert.deepEqual(Object.keys(coverageDiff(prev, next)), [category], `${category}: ${sql}`);
        // ‏`WL-659`: بصمةُ الإنتاجِ (‏v2) تراه الآنَ، والجديدُ من فروقِها في فئتِه وحدَها؛ وبصمةُ v1 صامتةٌ كما كانت.
        const diff = await productionDigestDiff(rt.target.pool, rt.manifest);
        const fresh = diff.filter((d) => !seen.has(d));
        assert.ok(fresh.length > 0, `${category}: بصمةُ الإنتاجِ v2 لم ترَ التلاعب`);
        for (const d of fresh) {
          assert.ok(d.startsWith(`structure ${category} `), `${category}: فرقٌ خارجَ الفئة: ${d}`);
          seen.add(d);
        }
        assert.deepEqual(
          await productionDigestDiff(rt.target.pool, rt.manifestV1),
          [],
          `${category}: بصمةُ v1 لا تغطّي البنية`,
        );
        prev = next;
      }
      t.diagnostic(
        `${tampers.length}/${tampers.length} فئاتٍ: بصمةُ v1 صامتة، وv2 والنموذجُ يحدّدانِ الفئة`,
      );
    } finally {
      await rt.cleanup();
    }
  },
);

test(
  'WL-608 DIGEST-COVERAGE: الثباتُ والكلفة — تكرار، VACUUM ANALYZE وREINDEX، وإعادةُ إنشاءِ قيدٍ/فهرسٍ بـOID جديد لا تغيّرُ التمثيل',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async (t) => {
    const rt = await wl608RoundTrip('cov608det');
    try {
      const probe = () => coverageProbe(rt.target.pool, { settings: DIGEST_SETTINGS });
      const a = await probe();
      const b = await probe();
      assert.deepEqual(coverageDiff(a, b), {});
      await rt.target.pool.query('VACUUM ANALYZE');
      await rt.target.pool.query('REINDEX TABLE state.wl608_cov');
      assert.deepEqual(coverageDiff(a, await probe()), {}, 'الصيانةُ لا تغيّرُ التمثيل');
      const oids = async () =>
        (
          await rt.target.pool.query(
            `SELECT (SELECT oid FROM pg_constraint WHERE conname = 'wl608_n_small')::text AS c,
                    'state.wl608_cov_m'::regclass::oid::text AS i`,
          )
        ).rows[0];
      const o1 = await oids();
      await rt.target.pool.query(`ALTER TABLE state.wl608_cov DROP CONSTRAINT wl608_n_small,
        ADD CONSTRAINT wl608_n_small CHECK (n < 1000)`);
      await rt.target.pool.query(
        `DROP INDEX state.wl608_cov_m; CREATE INDEX wl608_cov_m ON state.wl608_cov (m)`,
      );
      const o2 = await oids();
      assert.notEqual(o1?.['c'], o2?.['c']);
      assert.notEqual(o1?.['i'], o2?.['i']);
      assert.deepEqual(
        coverageDiff(a, await probe()),
        {},
        'OID جديدٌ بالتعريفِ نفسِه ⇒ التمثيلُ نفسُه',
      );
      // الكلفة: زمنُ اللقطةِ وعددُ العناصر (‏تُطبَعُ للتقرير؛ القاعدةُ مُهاجَرةٌ بكاملِ السياج).
      const counts = Object.fromEntries(
        Object.entries(a.categories).map(([k, v]) => [k, v.entries.length]),
      );
      t.diagnostic(`PG${a.pgMajor} probe=${a.ms}ms/${b.ms}ms counts=${JSON.stringify(counts)}`);
    } finally {
      await rt.cleanup();
    }
  },
);

// ═══ ‏`WL-608` — أصالةُ البيان: السلامةُ (‏WL-606) مقابلَ المصدر (‏نموذجُ توقيعٍ مختبريّ) ═══════════════════════
// خمسةُ هجمات، ولكلٍّ ما يفعلُه الإنتاجُ اليومَ وما يفعلُه التوقيع. المفاتيحُ مُولَّدةٌ هنا وتموتُ مع العمليّة.

test(
  'WL-608 أصالة: تلفٌ عرضيّ، وتعديلٌ متعمَّدٌ للبيان، وبيانٌ من نسخةٍ أخرى — الإنتاجُ يرفضُها؛ والتوقيعُ يرفضُها أيضاً بسببٍ مُسمّى',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const legit = await seededBackup('auth608a');
    const other = await seededBackup('auth608b');
    const target = await createIsolatedDatabase('auth608adst');
    try {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
      const policy = {
        trustedKeys: new Map([['k1', publicKey]]),
        database: 'prod-a',
        minSequence: 1,
      };
      const read = (/** @type {string} */ d) =>
        JSON.parse(fs.readFileSync(`${d}.manifest.json`, 'utf8'));
      const envelope = signManifestPrototype(read(legit.dump), sha256Of(legit.dump), {
        keyId: 'k1',
        sequence: 1,
        database: 'prod-a',
        privateKey,
      });
      assert.deepEqual(
        verifyManifestPrototype(read(legit.dump), sha256Of(legit.dump), envelope, policy),
        { ok: true },
      );

      // (‏1) تلفٌ عرضيّ: بايتٌ مقلوبٌ في وسطِ الأرشيف.
      const bytes = fs.readFileSync(other.dump);
      const mid = Math.floor(bytes.length / 2);
      bytes[mid] = Number(bytes[mid]) ^ 0xff;
      fs.writeFileSync(other.dump, bytes);
      const corrupt = await runNode([BACKUP_SCRIPT, 'verify', other.dump], other.sourceUrl);
      assert.notEqual(corrupt.code, 0);
      assert.match(corrupt.stderr + corrupt.stdout, /BACKUP_HASH_MISMATCH/);
      assert.equal(
        /** @type {any} */ (
          verifyManifestPrototype(read(legit.dump), sha256Of(other.dump), envelope, policy)
        ).reason,
        MANIFEST_AUTH_REASONS.BINDING,
      );
      fs.copyFileSync(legit.dump, other.dump);

      // (‏2) تعديلٌ متعمَّدٌ للبيان: بصمةُ محتوىً مُعدَّلةٌ بلا إعادةِ ختم ⇒ ‏DIGEST_INVALID؛ بإعادةِ ختم ⇒ تُكشَفُ بعدَ الاستعادة.
      editManifest(other.dump, (m) => {
        const first = String(Object.keys(m.contentDigest.tables)[0]);
        m.contentDigest.tables[first].sha256 = '0'.repeat(64);
      });
      const unsealed = await runNode([BACKUP_SCRIPT, 'verify', other.dump], other.sourceUrl);
      assert.notEqual(unsealed.code, 0);
      assert.match(unsealed.stderr + unsealed.stdout, /BACKUP_DIGEST_INVALID/);
      editManifest(other.dump, (m) => resealDigest(m.contentDigest));
      const resealed = await runNode(
        [RESTORE_SCRIPT, other.dump, '--database', target.name],
        other.sourceUrl,
      );
      assert.notEqual(resealed.code, 0);
      assert.match(resealed.stderr + resealed.stdout, /RESTORE_CONTENT_MISMATCH/);
      assert.equal(
        /** @type {any} */ (
          verifyManifestPrototype(read(other.dump), sha256Of(other.dump), envelope, policy)
        ).reason,
        MANIFEST_AUTH_REASONS.BINDING,
        'التوقيعُ يرفضُ قبلَ لمسِ الهدف — لا بعدَ الاستعادة',
      );

      // (‏3) بيانٌ من نسخةٍ أخرى مع هذا الأرشيف: بصمةُ الملفِّ لا تطابق.
      fs.copyFileSync(legit.dump, other.dump);
      const foreign = JSON.parse(fs.readFileSync(`${legit.dump}.manifest.json`, 'utf8'));
      foreign.sha256 = 'f'.repeat(64);
      fs.writeFileSync(`${other.dump}.manifest.json`, `${JSON.stringify(foreign, null, 2)}\n`);
      const reused = await runNode([BACKUP_SCRIPT, 'verify', other.dump], other.sourceUrl);
      assert.notEqual(reused.code, 0);
      assert.match(reused.stderr + reused.stdout, /BACKUP_HASH_MISMATCH/);
      assert.equal(
        /** @type {any} */ (
          verifyManifestPrototype(foreign, sha256Of(other.dump), envelope, policy)
        ).reason,
        MANIFEST_AUTH_REASONS.BINDING,
      );
    } finally {
      await target.drop();
      await other.source.drop();
      await legit.source.drop();
    }
  },
);

test(
  'WL-608 أصالة: استبدالُ الأرشيفِ والبيانِ معاً بنسخةٍ حقيقيّةٍ من قاعدةِ المهاجم ⇒ الإنتاجُ يُعلنُ [CONTENT_VERIFIED]؛ والتوقيعُ وحدَه يرفض — وإعادةُ تشغيلِ نسخةٍ قديمةٍ موقَّعةٍ لا يرفضُها إلا الرقمُ المتسلسل',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const legit = await seededBackup('auth608c');
    const attacker = await createIsolatedDatabase('auth608evil');
    const target = await createIsolatedDatabase('auth608cdst');
    const replayTarget = await createIsolatedDatabase('auth608rdst');
    const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-auth608-')));
    const evilDump = path.join(dir, 'state.dump');
    try {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
      const evilKey = crypto.generateKeyPairSync('ed25519');
      const policy = {
        trustedKeys: new Map([['k1', publicKey]]),
        database: 'prod-a',
        minSequence: 1,
      };
      const read = (/** @type {string} */ d) =>
        JSON.parse(fs.readFileSync(`${d}.manifest.json`, 'utf8'));
      const legitEnvelope = signManifestPrototype(read(legit.dump), sha256Of(legit.dump), {
        keyId: 'k1',
        sequence: 1,
        database: 'prod-a',
        privateKey,
      });
      // المهاجمُ يملكُ قاعدةً بالمخطّطِ نفسِه ومحتوىً من اختيارِه، وأداةَ النسخِ نفسَها.
      await up(attacker.pool);
      await seedEveryTable(attacker.pool);
      await attacker.pool.query(`UPDATE state.agents SET name = 'Attacker Chosen'`);
      assert.equal(
        (await runNode([BACKUP_SCRIPT, 'create', evilDump], databaseUrlFor(attacker.name))).code,
        0,
      );
      // يضعُها في موضعِ النسخةِ الشرعيّة: الأرشيفُ والبيانُ معاً.
      fs.copyFileSync(evilDump, legit.dump);
      fs.copyFileSync(`${evilDump}.manifest.json`, `${legit.dump}.manifest.json`);
      const restore = await runNode(
        [RESTORE_SCRIPT, legit.dump, '--database', target.name],
        legit.sourceUrl,
      );
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      assert.match(
        restore.stdout,
        /\[CONTENT_VERIFIED\]/,
        'السلامةُ لا تُثبتُ المصدر: المزوَّرُ المتّسقُ يمرّ',
      );
      const names = await target.pool.query(`SELECT DISTINCT name FROM state.agents`);
      assert.deepEqual(
        names.rows.map((r) => r['name']),
        ['Attacker Chosen'],
        'المستعادُ محتوى المهاجم',
      );
      // التوقيع: غائب، أو بمفتاحِ المهاجم، أو توقيعٌ شرعيٌّ منقول — كلُّها تُرفَضُ قبلَ الاستعادة.
      const m = read(legit.dump);
      const sha = sha256Of(legit.dump);
      const reason = (/** @type {any} */ env) =>
        /** @type {any} */ (verifyManifestPrototype(m, sha, env, policy)).reason;
      assert.equal(reason(undefined), MANIFEST_AUTH_REASONS.MISSING);
      assert.equal(
        reason(
          signManifestPrototype(m, sha, {
            keyId: 'k1',
            sequence: 9,
            database: 'prod-a',
            privateKey: evilKey.privateKey,
          }),
        ),
        MANIFEST_AUTH_REASONS.INVALID,
        'مفتاحُ المهاجمِ بمعرّفِ المفتاحِ الموثوق',
      );
      assert.equal(
        reason(
          signManifestPrototype(m, sha, {
            keyId: 'evil',
            sequence: 9,
            database: 'prod-a',
            privateKey: evilKey.privateKey,
          }),
        ),
        MANIFEST_AUTH_REASONS.UNTRUSTED_KEY,
      );
      assert.equal(
        reason(legitEnvelope),
        MANIFEST_AUTH_REASONS.BINDING,
        'توقيعٌ شرعيٌّ لا ينتقلُ إلى أرشيفٍ آخر',
      );
      // توقيعٌ صحيحٌ من قاعدةٍ شرعيّةٍ أخرى (‏مثلاً staging بالمفتاحِ نفسِه) ⇒ هويّةُ القاعدةِ ترفض.
      const staging = signManifestPrototype(m, sha, {
        keyId: 'k1',
        sequence: 5,
        database: 'staging',
        privateKey,
      });
      assert.equal(reason(staging), MANIFEST_AUTH_REASONS.DATABASE);

      // (‏5) إعادةُ التشغيل: النسخةُ الشرعيّةُ القديمةُ (‏sequence 1) بعدَ أن رأى المخزنُ الموثوقُ 2.
      const golden = await sharedGoldenBackup();
      fs.copyFileSync(golden.dump, legit.dump);
      fs.copyFileSync(golden.manifest, `${legit.dump}.manifest.json`);
      fs.chmodSync(`${legit.dump}.manifest.json`, 0o600);
      const old = read(legit.dump);
      const oldSha = sha256Of(legit.dump);
      assert.deepEqual(
        verifyManifestPrototype(old, oldSha, legitEnvelope, policy),
        { ok: true },
        'التوقيعُ وحدَه يقبلُ القديم',
      );
      assert.deepEqual(
        verifyManifestPrototype(old, oldSha, legitEnvelope, { ...policy, minSequence: 2 }),
        { ok: false, reason: MANIFEST_AUTH_REASONS.REPLAY },
        'الرقمُ المتسلسلُ في مخزنٍ موثوقٍ وحدَه يرفضُ القديم',
      );
      const replay = await runNode(
        [RESTORE_SCRIPT, legit.dump, '--database', replayTarget.name],
        legit.sourceUrl,
      );
      assert.equal(replay.code, 0, replay.stderr);
      assert.match(replay.stdout, /\[CONTENT_VERIFIED\]/, 'الإنتاجُ لا يعرفُ أنّ النسخةَ قديمة');
    } finally {
      await replayTarget.drop();
      await target.drop();
      await attacker.drop();
      await legit.source.drop();
    }
  },
);

test(
  'WL-614 LIVE-78/ARCHIVE-TOCTOU: أرشيفٌ يُستبدَلُ في مكانِه بعدَ التحقّقِ وقبلَ pg_restore لا يصلُ إلى الهدف — يُستعادُ ما تحقّقَ منه بايتاً ببايت',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const legit = await seededBackup('toctou');
    const craft = await createIsolatedDatabase('toctoucraft');
    const target = await createIsolatedDatabase('toctoudst');
    try {
      const evilDump = path.join(legit.dir, 'evil.dump');
      await trojanArchive(legit.dump, craft, evilDump);
      const genuine = JSON.parse(fs.readFileSync(`${legit.dump}.manifest.json`, 'utf8'));
      const evilManifest = path.join(legit.dir, 'evil.manifest.json');
      fs.writeFileSync(
        evilManifest,
        JSON.stringify(
          { ...genuine, migrationVersion: Number(genuine.migrationVersion) + 64 },
          null,
          2,
        ),
      );
      // المُفخَّخُ يخالفُ الشرعيَّ في sha256 الأرشيفِ وحدَه: لو قُدِّمَ قبلَ التحقّقِ لرُفِض.
      assert.notEqual(sha256Of(evilDump), genuine.sha256);
      const { wrapper, argsLog } = await swappingRestoreWrapper(legit.dir, {
        dump: legit.dump,
        evilDump,
        evilManifest,
      });

      const restore = await runNode(
        [RESTORE_SCRIPT, legit.dump, '--database', target.name],
        legit.sourceUrl,
        { PG_RESTORE: wrapper },
      );
      // الاستبدالُ وقعَ فعلاً في النافذة (‏وإلّا فالاختبارُ لا يقيسُ شيئاً).
      assert.equal(sha256Of(legit.dump), sha256Of(evilDump), 'الغلافُ لم يستبدلِ الأرشيف');
      assert.equal(restore.code, 0, restore.stderr);
      assert.match(restore.stdout, /\[RESTORE_OK\]/);
      const triggers = await target.pool.query(
        `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'xuux_trojan'`,
      );
      assert.equal(
        triggers.rows[0]['n'],
        0,
        'قادحُ المهاجمِ وصلَ إلى الهدفِ عبرَ نافذةِ ما بعدَ التحقّق',
      );
      assert.equal(await contentsDigest(target.pool), legit.sourceDigest);
      // ما قرأَه `pg_restore` ليسَ مسارَ المستخدم، والنسخةُ الخاصّةُ أُزيلت بعدَ الاستعادة.
      const args = fs.readFileSync(argsLog, 'utf8').trimEnd().split('\n');
      const consumed = args[args.length - 1] ?? '';
      assert.notEqual(path.resolve(consumed), path.resolve(legit.dump));
      assert.equal(fs.existsSync(consumed), false, `النسخةُ الخاصّةُ باقيةٌ: ${consumed}`);
      // ما يُطبَعُ من البيانِ الذي تحقّقَ منه، لا من بيانٍ أُعيدَت قراءتُه بعدَ الاستعادة.
      assert.ok(restore.stdout.includes(String(genuine.contentDigest.sha256)));
      assert.ok(
        restore.stdout.includes(`نسخة الهجرة ${genuine.migrationVersion}.`),
        'المطبوعُ من بيانٍ أُعيدَت قراءتُه بعدَ الاستعادة',
      );
    } finally {
      await target.drop();
      await craft.drop();
      await legit.source.drop();
    }
  },
);

test(
  'WL-614 LIVE-78/ARCHIVE-TOCTOU: النسخةُ الخاصّةُ للأرشيفِ تُزالُ عندَ كلِّ فشل — بصمةٌ لا تطابق، و`pg_restore` يسقط',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const snapshots = () =>
      fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith('xuux-restore-'))
        .sort();
    const before = snapshots();
    const legit = await seededBackup('toctoufail');
    const target = await createIsolatedDatabase('toctoufaildst');
    try {
      // (‏1) فشلُ `pg_restore` بعدَ أخذِ النسخةِ الخاصّة: المسارُ المستهلَكُ يُزالُ والخطأُ مسمّى.
      const { wrapper, argsLog } = await restoreWrapper(legit.dir, { exitCode: 3 });
      const failed = await runNode(
        [RESTORE_SCRIPT, legit.dump, '--database', target.name],
        legit.sourceUrl,
        { PG_RESTORE: wrapper },
      );
      assert.equal(failed.code, 1);
      assert.match(failed.stderr, /\[RESTORE_COMMAND_FAILED\]/);
      const args = fs.readFileSync(argsLog, 'utf8').trimEnd().split('\n');
      const consumed = args[args.length - 1] ?? '';
      assert.notEqual(path.resolve(consumed), path.resolve(legit.dump));
      assert.equal(
        fs.existsSync(consumed),
        false,
        `النسخةُ الخاصّةُ باقيةٌ بعدَ الفشل: ${consumed}`,
      );

      // (‏2) أرشيفٌ لا يطابقُ بيانَه ⇒ رفضٌ قبلَ لمسِ الهدف، ولا نسخةَ خاصّةَ متروكة.
      const bytes = fs.readFileSync(legit.dump);
      const last = bytes.length - 1;
      bytes.writeUInt8(bytes.readUInt8(last) ^ 0xff, last);
      fs.writeFileSync(legit.dump, bytes);
      const mismatch = await runNode(
        [RESTORE_SCRIPT, legit.dump, '--database', target.name],
        legit.sourceUrl,
      );
      assert.equal(mismatch.code, 1);
      assert.match(mismatch.stderr, /\[BACKUP_HASH_MISMATCH\]/);
      assert.equal(await fenceSchemaPresent(target.pool), false);
      assert.deepEqual(snapshots(), before, 'نسخةٌ خاصّةٌ متروكةٌ في مجلّدِ المؤقّتات');
    } finally {
      await target.drop();
      await legit.source.drop();
    }
  },
);

for (const [
  label,
  edit,
  code,
] of /** @type {Array<[string, (m: Record<string, any>) => void, string]>} */ ([
  [
    'عدٌّ مُزاد',
    (m) => {
      const first = Object.keys(m.rowCounts).sort()[0];
      if (first === undefined) throw new Error('بيانٌ بلا جداول');
      m.rowCounts[first] += 1;
    },
    'RESTORE_ROW_COUNT_MISMATCH',
  ],
  [
    'جدولٌ ناقصٌ من البيان',
    (m) => {
      const last = Object.keys(m.rowCounts).sort().at(-1);
      if (last === undefined) throw new Error('بيانٌ بلا جداول');
      delete m.rowCounts[last];
    },
    'RESTORE_ROW_COUNT_MISMATCH',
  ],
  [
    'نسخةُ هجرةٍ مُزادة',
    (m) => {
      m.migrationVersion += 1;
    },
    'RESTORE_MIGRATION_VERSION_MISMATCH',
  ],
])) {
  test(
    `WL-614 LIVE-78/VERIFY-ORDER: فشلُ التحقّقِ (${label}) لا يُركِّبُ دفترَ الهجرات — الهدفُ لا يُقرأُ قاعدةً مُهاجَرةً سليمة`,
    { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
    async () => {
      const { source, sourceUrl, dump } = await seededBackup('verifyorder');
      const target = await createIsolatedDatabase('verifyorderdst');
      try {
        const staging = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'))[
          'ledgerStagingTable'
        ];
        editManifest(dump, edit);
        const before = await targetImage(target.pool);
        const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
        assert.equal(restore.code, 1, restore.stdout);
        assert.match(restore.stderr, new RegExp(`\\[${code}\\]`));
        assert.doesNotMatch(restore.stdout, /RESTORE_OK/);
        const state = await target.pool.query(
          `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ledger,
                  to_regclass($1) IS NOT NULL AS staging,
                  EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE n.nspname = 'public' AND c.relname = $2) AS half_moved`,
          [`state.${staging}`, staging],
        );
        const row = state.rows[0];
        assert.equal(row['ledger'], false, 'دفترُ الهجراتِ مُركَّبٌ بعدَ فشلِ التحقّق');
        assert.equal(row['half_moved'], false, 'الدفترُ المرحليُّ نُقِلَ نصفَ نقلٍ إلى public');
        // ‏`WL-624`: كانَ «الدفترُ المرحليُّ يبقى في state» (‏المستعادُ مُلتزَمٌ غيرَ مُركَّب). الآنَ أضيق: لا شيءَ
        // من المستعادِ أصلاً — التحقّقُ قبلَ `COMMIT` في المعاملةِ نفسِها.
        assert.equal(row['staging'], false, 'بقيَ أثرٌ من استعادةٍ فشلَ تحقّقُها');
        assert.equal(await targetImage(target.pool), before, 'الهدفُ تغيّرَ بعدَ تحقّقٍ فاشل');
      } finally {
        await target.drop();
        await source.drop();
      }
    },
  );
}

test(
  'WL-614 LIVE-78/VERIFY-ORDER: تركيبُ الدفترِ ذرّيّ — فشلُ إعادةِ التسميةِ بعدَ نقلِ المخطّطِ لا يتركُ دفتراً منقولاً نصفَ نقل',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const { source, sourceUrl, dump } = await seededBackup('ledgeratomic');
    const target = await createIsolatedDatabase('ledgeratomicdst');
    try {
      const staging = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'))[
        'ledgerStagingTable'
      ];
      // حقنُ عطلٍ بينَ الأمرَين: محفّزُ حدثٍ على مستوى القاعدة (‏خارجَ `state` فلا يمحوه المسح) يُسقِطُ
      // إعادةَ التسميةِ وحدَها. لو كانَ النقلُ مُلتزَماً منفرداً لبقيَ `public.<staging>`.
      await target.pool.query(
        `CREATE FUNCTION public.wl614_fail_rename() RETURNS event_trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF current_query() ILIKE '%RENAME TO%schema_migrations%' THEN
             RAISE EXCEPTION 'wl614 injected rename failure';
           END IF;
         END $$`,
      );
      await target.pool.query(
        `CREATE EVENT TRIGGER wl614_fail_rename ON ddl_command_end
         WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION public.wl614_fail_rename()`,
      );
      const before = await targetImage(target.pool);
      const restore = await runNode(
        [RESTORE_SCRIPT, dump, '--database', target.name, '--force'],
        sourceUrl,
      );
      assert.equal(restore.code, 1, restore.stdout);
      assert.match(restore.stderr, /wl614 injected rename failure/);
      assert.doesNotMatch(restore.stdout, /RESTORE_OK/);
      assert.equal(await targetImage(target.pool), before, 'الهدفُ تغيّرَ بعدَ فشلِ التركيب');
      await target.pool.query('DROP EVENT TRIGGER wl614_fail_rename');
      const state = await target.pool.query(
        `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ledger,
                to_regclass($1) IS NOT NULL AS staging,
                to_regclass($2) IS NOT NULL AS half_moved`,
        [`state.${staging}`, `public.${staging}`],
      );
      const row = state.rows[0];
      assert.equal(row['ledger'], false, 'دفترُ الهجراتِ مُركَّبٌ رغمَ فشلِ التركيب');
      assert.equal(row['half_moved'], false, 'الدفترُ المرحليُّ نُقِلَ نصفَ نقلٍ إلى public');
      // ‏`WL-624`: كانَ «المرحليُّ باقٍ في state»؛ الآنَ التركيبُ في معاملةِ الاستعادةِ نفسِها ⇒ لا أثر.
      assert.equal(row['staging'], false, 'بقيَ أثرٌ من استعادةٍ فشلَ تركيبُ دفترِها');
    } finally {
      await target.drop();
      await source.drop();
    }
  },
);

test(
  'WL-615 LIVE-78/VERIFY-CLI-TOCTOU: backup.mjs verify يفحصُ بـ--list البايتاتِ نفسَها التي حسبَ بصمتَها — أرشيفٌ يُستبدَلُ بينَهما لا يُشهَدُ له',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const snapshots = () =>
      fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith('xuux-restore-'))
        .sort();
    const before = snapshots();
    const legit = await seededBackup('verifycli');
    const craft = await createIsolatedDatabase('verifyclicraft');
    try {
      const evilDump = path.join(legit.dir, 'evil.dump');
      await trojanArchive(legit.dump, craft, evilDump);
      const genuine = JSON.parse(fs.readFileSync(`${legit.dump}.manifest.json`, 'utf8'));
      assert.notEqual(sha256Of(evilDump), genuine.sha256);
      const { wrapper, listedCopy, listedPath } = await swappingListWrapper(legit.dir, {
        dump: legit.dump,
        evilDump,
      });
      const verify = await runNode([BACKUP_SCRIPT, 'verify', legit.dump], legit.sourceUrl, {
        PG_RESTORE: wrapper,
      });
      // الاستبدالُ وقعَ فعلاً بينَ البصمةِ و`--list` (‏وإلّا فالاختبارُ لا يقيسُ شيئاً).
      assert.equal(sha256Of(legit.dump), sha256Of(evilDump), 'الغلافُ لم يستبدلِ الأرشيف');
      assert.equal(verify.code, 0, verify.stderr);
      assert.match(verify.stdout, /\[BACKUP_OK\]/);
      assert.ok(verify.stdout.includes(String(genuine.sha256)));
      // ما فحصَه `--list` هو ما حُسِبَت بصمتُه: بايتاتُ النسخةِ الخاصّة، لا الملفُّ بعدَ الاستبدال.
      assert.equal(
        sha256Of(listedCopy),
        genuine.sha256,
        '[BACKUP_OK] شهدَ ببصمةِ الأصلِ لأرشيفٍ آخرَ فحصَه --list',
      );
      const listed = fs.readFileSync(listedPath, 'utf8');
      assert.notEqual(path.resolve(listed), path.resolve(legit.dump));
      assert.equal(fs.existsSync(listed), false, `النسخةُ الخاصّةُ باقيةٌ: ${listed}`);
      assert.deepEqual(snapshots(), before, 'نسخةٌ خاصّةٌ متروكةٌ في مجلّدِ المؤقّتات');
      // والملفُّ المستبدَلُ نفسُه يُرفَضُ بتحقّقٍ لاحق: الأمرُ لا يشهدُ لما بعدَه.
      const again = await runNode([BACKUP_SCRIPT, 'verify', legit.dump], legit.sourceUrl);
      assert.equal(again.code, 1, again.stdout);
      assert.match(again.stderr, /\[BACKUP_HASH_MISMATCH\]/);
    } finally {
      await craft.drop();
      await legit.source.drop();
    }
  },
);

test(
  'WL-624 (كانَ WL-615 LIVE-78/LEDGER-COMMIT-UNKNOWN): هدفٌ جديدٌ فارغ وعطبٌ عندَ COMMIT الوحيد — بعدَه ⇒ نجاحٌ محسومٌ من الخادم والدفترُ مُركَّب؛ قبلَه أو FATAL أو ERROR ⇒ RESTORE_COMMIT_FAILED ولا شيءَ من المستعاد',
  { skip: skipWithoutDatabase, timeout: PER_TEST_TIMEOUT_MS },
  async () => {
    const backup = await seededBackup('ledgercommit');
    try {
      const staging = JSON.parse(fs.readFileSync(`${backup.dump}.manifest.json`, 'utf8'))[
        'ledgerStagingTable'
      ];
      for (const mode of /** @type {const} */ (['after', 'before', 'fatal', 'error'])) {
        const target = await createIsolatedDatabase(`ledgercommit${mode}`);
        try {
          if (mode === 'fatal' || mode === 'error') await installCommitGate(target.pool, mode);
          const before = await targetImage(target.pool);
          const restore = await restoreWithCommitFault(backup, target.name, mode, []);
          assertCommitFaultOutcome(restore, mode);
          const placed = await ledgerPlacement(target.pool, staging);
          if (mode === 'after') {
            // كانَ (‏`WL-615`): ‏`RESTORE_LEDGER_OUTCOME_UNKNOWN` والدفترُ مُركَّبٌ فعلاً. الآنَ يُسأَلُ الخادم فيُحسَم.
            assert.deepEqual(placed, { ledger: true, staging: false, half_moved: false }, mode);
            assert.equal(await contentsDigest(target.pool), backup.sourceDigest, mode);
          } else {
            // كانَ: الدفترُ المرحليُّ باقٍ في `state` والمحتوى مستعادٌ غيرَ مُركَّب. الآنَ لا أثرَ أصلاً.
            assert.deepEqual(placed, { ledger: false, staging: false, half_moved: false }, mode);
            assert.equal(await targetImage(target.pool), before, `${mode}: الهدفُ تغيّر`);
          }
        } finally {
          await target.drop();
        }
      }
    } finally {
      await backup.source.drop();
    }
  },
);
