/**
 * تمرين النسخ والاستعادة الحقيقي — الخطوة M3.07.
 *
 * لا يكفي هنا اختبار دوال وهمية: يُنشأ مخزنان PostgreSQL معزولان، ثم يمر ملف
 * `pg_dump -Fc` الفعلي إلى `pg_restore` الفعلي. تُقايس البيانات والكتالوج
 * والنسخة بعد العودة كي لا يختبئ فقد قيد أو فهرس خلف نجاح رمز الخروج.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { harness } from '../helpers/fence-harness.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import { startFaultProxy } from '../helpers/pg-fault-proxy.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import {
  COVERAGE_MATRIX,
  MANIFEST_AUTH_REASONS,
  signManifestPrototype,
  verifyManifestPrototype,
  catalogSnapshot,
  coverageDiff,
  coverageProbe,
  createIsolatedDatabase,
  skipWithoutDatabase,
} from '../helpers/pg.mjs';
import { createTestEncryptor } from '../helpers/encryption.mjs';
import {
  CONTENT_DIGEST_FORMAT,
  CONTENT_DIGEST_VERSION,
  digestScope,
  DIGEST_SETTINGS,
  canonicalJson,
  computeContentDigest,
  contentDigestDifferences,
  validateContentDigest,
} from '../../scripts/backup.mjs';
import { CONTENT_VERIFICATION, restoreBackup } from '../../scripts/restore.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const BACKUP_SCRIPT = path.join(ROOT, 'scripts/backup.mjs');
const RESTORE_SCRIPT = path.join(ROOT, 'scripts/restore.mjs');
const STATE_SCHEMA = 'state';

/**
 * مهلةُ كلِّ اختبارٍ في هذا الملفّ — `WL-601`. الملفُّ يُشغَّلُ وحدَه بمهلةِ ملفٍّ
 * 240 ث (`test:backup-restore` في `package.json`) لا بمهلةِ الحزمةِ 120 ث، لأنَّ مجموعَ
 * اختباراتِه بلغَ 119.1 ث في CI (‏التشغيلة 45216924161). فمهلةُ الملفِّ الأوسعُ يُقابِلُها حدٌّ
 * أضيقُ لكلِّ اختبار: أطولُ اختبارٍ مقيسٍ في CI ‏10.9 ث، فاختبارٌ معلَّقٌ يَسقطُ باسمِه عند
 * 60 ث بدلاً من أن يستهلكَ مهلةَ الملفِّ كلَّها. كلُّ نداءٍ لـ`test()` هنا يحملُ هذه المهلةَ صراحةً.
 */
const PER_TEST_TIMEOUT_MS = 60_000;

/**
 * @typedef {object} CommandResult
 * @property {number} code
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * شغّل أداة CLI بلا shell كي تبقى الوسائط بيانات لا أوامر.
 * @param {string[]} args
 * @param {string | undefined} databaseUrl
 * @param {Record<string, string>} [extraEnv] بيئةٌ إضافيّةٌ للعمليّةِ الابنةِ وحدَها (‏`WL-586`).
 * @returns {Promise<CommandResult>}
 */
function runNode(args, databaseUrl, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env,
        ...(databaseUrl === undefined ? {} : { DATABASE_URL: databaseUrl }),
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/**
 * @param {string} name
 * @returns {string}
 */
function quoteIdent(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * @param {string} database
 * @returns {string}
 */
function databaseUrlFor(database) {
  const base = process.env.DATABASE_URL;
  if (base === undefined) throw new Error('DATABASE_URL غير معلَنة.');
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * بصمة مرتبة للمحتوى. يُستعمل JSONB لأن ترتيب مفاتيحه ثابت، ثم ترتب الصفوف
 * نصياً كي لا يجعل ترتيب التخزين الفيزيائي النتيجة عشوائية.
 * @param {import('pg').Pool} pool
 * @returns {Promise<string>}
 */
async function contentsDigest(pool) {
  const names = await pool.query(
    `SELECT c.relname
     FROM pg_class AS c
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind = 'r'
     ORDER BY c.relname`,
    [STATE_SCHEMA],
  );
  const hash = crypto.createHash('sha256');
  for (const row of names.rows) {
    const name = String(/** @type {Record<string, unknown>} */ (row)['relname']);
    const rows = await pool.query(
      `SELECT to_jsonb(t)::text AS row
       FROM ${quoteIdent(STATE_SCHEMA)}.${quoteIdent(name)} AS t
       ORDER BY to_jsonb(t)::text`,
    );
    hash.update(`${name}\n`, 'utf8');
    for (const item of rows.rows) {
      hash.update(`${String(/** @type {Record<string, unknown>} */ (item)['row'])}\n`, 'utf8');
    }
  }
  return hash.digest('hex');
}

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<boolean>}
 */
async function fenceSchemaPresent(pool) {
  const r = await pool.query(`SELECT to_regnamespace('fence') IS NOT NULL AS present`);
  return /** @type {Record<string, unknown>} */ (r.rows[0])['present'] === true;
}

/**
 * ‏`WL-597`/`WL-599`: صورةُ الهدفِ لإثباتِ أنّ الرفضَ لم يمسَّه. **ما تقيسُه بالضبط:** الكتالوجُ
 * (‏`catalogSnapshot` مع الدوالِّ وقوادحِ الأحداث)، ومحتوى `state` (‏`contentsDigest`)، والدفتر،
 * وقوادحُ الجداولِ غيرُ الداخليّة، وصلاحيّاتُ المخطّطات، وبصمةُ كلِّ جدولٍ في `fence`؛ ومنذُ `WL-599`
 * أيضاً: **بصمةُ محتوى كلِّ جدولٍ عاديٍّ أو مقسَّمٍ في كلِّ مخطّطٍ غيرِ نظاميٍّ** (‏`public` وغيرُه خارجَ
 * `state` و`fence`)، و**قيمُ المتسلسلات** (‏`last_value` من `pg_sequences`، وهو NULL قبلَ أوّلِ `nextval`)، و**صلاحيّاتُ الجداولِ
 * والمتسلسلاتِ والأعمدةِ والدوالِّ ومالكوها** والصلاحيّاتُ الافتراضيّة، و**صلاحيّاتُ قاعدةِ البياناتِ
 * ومالكُها وحدُّ اتصالاتِها**، و**عضويّاتُ الأدوارِ وسماتُ الأدوار** (‏على مستوى العنقود؛ الملفُّ
 * يجري تتابعيّاً `--test-concurrency=1`، فلا كاتبَ آخرَ لها أثناءَ الاختبار).
 * **وما لا تقيسُه:** الكائناتُ الكبيرة (‏`pg_largeobject`)، وإعداداتُ القاعدةِ والدورِ
 * (‏`pg_db_role_setting`)، والتعليقاتُ والوسومُ الأمنيّة، والنشرُ والاشتراك، والإحصاءات، وما خارجَ
 * هذه القاعدةِ غيرَ الأدوار. ‏`omitSchema` يُسقِطُ مخطّطاً من الصورةِ وحدَه (‏تداخلٌ يُنشئُه عمداً).
 * @param {import('pg').Pool} pool
 * @param {{ omitSchema?: string }} [options]
 * @returns {Promise<string>}
 */
async function targetImage(pool, options = {}) {
  const catalog = JSON.parse(await catalogSnapshot(pool, { routines: true }));
  if (options.omitSchema !== undefined) {
    catalog.schemas = catalog.schemas.filter(
      (/** @type {{ nspname: string }} */ row) => row.nspname !== options.omitSchema,
    );
  }
  const rows = async (/** @type {string} */ sql) => (await pool.query(sql)).rows;
  const ledger = (await rows(`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS l`))[0]
    .l
    ? await rows('SELECT to_jsonb(m)::text AS m FROM public.schema_migrations m ORDER BY 1')
    : null;
  /** @type {Record<string, string> | null} */
  let fence = null;
  if (options.omitSchema !== 'fence' && (await fenceSchemaPresent(pool))) {
    fence = {};
    // كلُّ جداولِ `fence` بمحتواها (‏التحكّمُ والأحداثُ والقائمةُ والاعتمادات…): رفضٌ يكتبُ حدثاً يظهرُ هنا.
    for (const { t } of await rows(
      `SELECT c.relname::text AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'fence' AND c.relkind = 'r' ORDER BY 1`,
    )) {
      const [{ d }] = await rows(
        `SELECT md5(coalesce(string_agg(to_jsonb(x)::text, E'\\n' ORDER BY to_jsonb(x)::text), '')) AS d
         FROM fence.${quoteIdent(t)} x`,
      );
      fence[t] = d;
    }
  }
  return JSON.stringify({
    catalog,
    contents: await contentsDigest(pool),
    ledger,
    triggers: await rows(
      `SELECT tgrelid::regclass::text AS rel, tgname, tgenabled FROM pg_trigger
       WHERE NOT tgisinternal ORDER BY 1, 2`,
    ),
    acl: (
      await rows(
        `SELECT nspname, coalesce(nspacl::text, '') AS acl FROM pg_namespace
         WHERE nspname NOT LIKE 'pg\\_%' ORDER BY 1`,
      )
    ).filter((row) => row.nspname !== options.omitSchema),
    fence,
    // ‏`WL-599`: ما وراءَ `state` و`fence`.
    tables: await userTableDigests(pool, options.omitSchema),
    sequences: (
      await rows(
        `SELECT schemaname::text AS s, sequencename::text AS q, last_value::text AS v
         FROM pg_sequences ORDER BY 1, 2`,
      )
    ).filter((row) => row.s !== options.omitSchema),
    relacl: (
      await rows(
        `SELECT n.nspname::text AS s, c.relname::text AS r, c.relkind::text AS k,
                pg_get_userbyid(c.relowner)::text AS owner, coalesce(c.relacl::text, '') AS acl,
                coalesce((SELECT string_agg(a.attname || '=' || a.attacl::text, ',' ORDER BY a.attnum)
                          FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL), '') AS cols
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
           AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
         ORDER BY 1, 2`,
      )
    ).filter((row) => row.s !== options.omitSchema),
    proacl: (
      await rows(
        `SELECT n.nspname::text AS s, p.oid::regprocedure::text AS f,
                pg_get_userbyid(p.proowner)::text AS owner, coalesce(p.proacl::text, '') AS acl
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         ORDER BY 1, 2`,
      )
    ).filter((row) => row.s !== options.omitSchema),
    defacl: await rows(
      `SELECT pg_get_userbyid(defaclrole)::text AS role, coalesce(defaclnamespace::regnamespace::text, '') AS s,
              defaclobjtype::text AS t, defaclacl::text AS acl
       FROM pg_default_acl ORDER BY 1, 2, 3`,
    ),
    database: await rows(
      `SELECT pg_get_userbyid(datdba)::text AS owner, coalesce(datacl::text, '') AS acl,
              datconnlimit AS lim, datallowconn AS allow
       FROM pg_database WHERE datname = current_database()`,
    ),
    memberships: await rows(
      `SELECT r.rolname::text AS role, m.rolname::text AS member, g.rolname::text AS grantor,
              am.admin_option AS a, am.inherit_option AS i, am.set_option AS st
       FROM pg_auth_members am
       JOIN pg_roles r ON r.oid = am.roleid
       JOIN pg_roles m ON m.oid = am.member
       JOIN pg_roles g ON g.oid = am.grantor
       ORDER BY 1, 2, 3`,
    ),
    roles: await rows(
      `SELECT rolname::text AS n, rolsuper AS su, rolinherit AS inh, rolcreaterole AS cr,
              rolcreatedb AS cd, rolcanlogin AS li, rolreplication AS rp, rolbypassrls AS br,
              rolconnlimit AS cl
       FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%' ORDER BY 1`,
    ),
  });
}

/**
 * ‏`WL-599`: بصمةُ محتوى كلِّ جدولٍ عاديٍّ أو مقسَّمٍ في كلِّ مخطّطٍ غيرِ نظاميّ (‏صفوفٌ مرتّبةٌ بـJSONB).
 * @param {import('pg').Pool} pool
 * @param {string | undefined} omitSchema
 * @returns {Promise<Record<string, string>>}
 */
async function userTableDigests(pool, omitSchema) {
  const names = await pool.query(
    `SELECT n.nspname::text AS s, c.relname::text AS t
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
       AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     ORDER BY 1, 2`,
  );
  /** @type {Record<string, string>} */
  const out = {};
  for (const row of names.rows) {
    const { s, t } = /** @type {{ s: string, t: string }} */ (row);
    if (s === omitSchema) continue;
    const r = await pool.query(
      `SELECT count(*)::int AS n,
              md5(coalesce(string_agg(to_jsonb(x)::text, E'\\n' ORDER BY to_jsonb(x)::text), '')) AS d
       FROM ${quoteIdent(s)}.${quoteIdent(t)} x`,
    );
    const d = /** @type {Record<string, unknown>} */ (r.rows[0]);
    out[`${s}.${t}`] = `${String(d['n'])}:${String(d['d'])}`;
  }
  return out;
}

/**
 * ‏`WL-597`: ينتظرُ أن تقفَ جلسةٌ على الهدفِ عندَ قفل (‏`wait_event_type = 'Lock'`) وهي تُنفّذُ ما
 * يطابقُ `pattern`. التداخلُ يُثبَّتُ برصدِ الانتظارِ لا بمهلة؛ والحدُّ الزمنيُّ لكشفِ التعليقِ وحدَه.
 * @param {import('pg').Pool} pool
 * @param {string} database
 * @param {string} pattern
 * @param {number[]} [excludePids]
 * @returns {Promise<boolean>}
 */
async function waitForLockWait(pool, database, pattern, excludePids = []) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const r = await pool.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname = $1 AND wait_event_type = 'Lock' AND query LIKE $2 AND NOT (pid = ANY($3::int[]))`,
      [database, pattern, excludePids],
    );
    if ((r.rowCount ?? 0) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<Record<string, number>>}
 */
async function stateRowCounts(pool) {
  const names = await pool.query(
    `SELECT c.relname
     FROM pg_class AS c
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind = 'r'
     ORDER BY c.relname`,
    [STATE_SCHEMA],
  );
  /** @type {Record<string, number>} */
  const counts = {};
  for (const row of names.rows) {
    const name = String(/** @type {Record<string, unknown>} */ (row)['relname']);
    const count = await pool.query(
      `SELECT count(*)::integer AS count FROM ${quoteIdent(STATE_SCHEMA)}.${quoteIdent(name)}`,
    );
    counts[name] = Number(/** @type {Record<string, unknown>} */ (count.rows[0])['count']);
  }
  return counts;
}

/**
 * أدخل صفاً صحيحاً في كل جدول، لا في جدول واحد فقط، لأن العلاقات والأنماط
 * والفهارس لا يبرهن عليها محتوى أحادي بسيط.
 * @param {import('pg').Pool} pool
 * @returns {Promise<void>}
 */
async function seedEveryTable(pool) {
  const encryption = await createTestEncryptor();
  try {
    await pool.query(
      `INSERT INTO state.agents (id, name, kind, status, capabilities, role, owner, certificate)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        'agent-001',
        'Agent One',
        'service',
        'active',
        ['backup'],
        'operator',
        'owner-001',
        JSON.stringify({ issuer: 'test' }),
      ],
    );
    await pool.query(
      `INSERT INTO state.models (id, name, provider, purpose, fingerprint, status, model_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      ['model-001', 'Model One', 'internal', 'operations', 'a'.repeat(64), 'registered', '1.0.0'],
    );
    await pool.query(
      `INSERT INTO state.events (event_id, type, actor, payload, hash, occurred_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, now())`,
      [
        'event-001',
        'backup.created',
        'agent-001',
        JSON.stringify({ source: 'test' }),
        'b'.repeat(64),
      ],
    );
    await pool.query(
      `INSERT INTO state.commands (id, nonce, issued_by, kind, state, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        'command-001',
        'nonce-123456',
        'agent-001',
        'backup',
        'claimed',
        JSON.stringify({ restore: true }),
      ],
    );
    await pool.query(
      `INSERT INTO state.laws (id, title, body, status, scope, proposer)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      ['law-001', 'Backup Law', 'A test law.', 'draft', 'testing', 'agent-001'],
    );
    await pool.query(
      // `claimant` و`claim` عمودان **إلزاميان** أضافتهما هجرةُ مسار الدعوى
      // (`0012`): دعوى بلا مُدَّعٍ ولا مطلبٍ دعوى لا يُعرف من رفعها ولا بماذا.
      // كان هذا التمهيدُ يُخفق بـ`23502` من يومِ تلك الهجرة، ولم يظهر لأن
      // اختبارات القاعدة كانت متخطّاةً دائماً (`WL-045`).
      `INSERT INTO state.cases (id, law_id, subject, state, claimant, claim)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      ['case-001', 'law-001', 'agent-001', 'opened', 'agent-001', 'مطلبُ تمهيدٍ لتمرين النسخ.'],
    );
    await pool.query(
      `INSERT INTO state.policies (id, name, effect, resource, action, law_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      ['policy-001', 'Backup policy', 'allow', 'backup', 'read', 'law-001'],
    );
    await pool.query(
      `INSERT INTO state.quotas (id, subject_type, subject_id, resource, limit_value, window_seconds)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      ['quota-001', 'agent', 'agent-001', 'backup', 10, 60],
    );
    await pool.query(
      `INSERT INTO state.data_assets (id, name, classification, owner, retention_days, source)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      ['asset-001', 'Backup Asset', 'internal', 'agent-001', 30, 'integration-test'],
    );
    await pool.query(
      // تاريخ الانتهاء إلزامي بعد الترحيل `0008` (‏M7.05): مدخلٌ بلا انتهاء ولا
      // حفظٍ قانوني يرفضه القيد `memories_expiry_required`، فالنسخة تُؤخذ لصفٍّ
      // مشروع لا لصفٍّ ما كان ليُكتب.
      // المحتوى **مغلَّفٌ فعلاً** بالمغلِّف نفسه لا بشكلٍ مصطنعٍ يُشبه المغلَّف:
      // هجرةُ التشفير (`0006`) تفرض `memories_content_sealed`، وكان هذا التمهيدُ
      // يكتب نصّاً صريحاً فيُخفق من يومِ تلك الهجرة — لم يظهر لأن اختبارات القاعدة
      // كانت متخطّاةً دائماً (`WL-045`). ولو أُغلق بشكلٍ مُخترعٍ لصار التمرينُ
      // يستعيد ما لا يُفكّ، وهو نسخةٌ لا تُستعاد.
      `INSERT INTO state.memories (id, agent_id, kind, content, tags, dataset_id, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, now() + interval '30 days')`,
      [
        'memory-001',
        'agent-001',
        'episodic',
        JSON.stringify(
          await encryption.encryptor.seal({
            value: { action: 'backup' },
            classification: 'internal',
            binding: { id: 'memory-001', agentId: 'agent-001', datasetId: 'asset-001' },
          }),
        ),
        ['backup'],
        'asset-001',
      ],
    );
  } finally {
    // مادةُ المفاتيح المؤقّتة تُزال دائماً: التمرين يقيس النسخَ والاستعادة لا
    // يترك مفاتيحَ على القرص.
    encryption.cleanup();
  }
}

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

// ‏`WL-590`: تمرينُ طفراتٍ على `scripts/restore.mjs` نجت فيه 16 طفرةً من 17 —
// المسارُ السعيدُ وحده كان مُختبَراً. ما يلي يُسقِطُ كلَّ واحدةٍ باسمِها، وأوّلُها عيبٌ
// فعليّ: `--force` كان يمحو `state` قبلَ فحصِ إصدارِ `pg_restore`.

/**
 * مُغلِّفُ `pg_restore` يكذبُ في `--version` ويُسجِّلُ وسائطَه، ثمّ يُنادي الأداةَ الحقيقيّة
 * أو يخرجُ برمزٍ معيّن.
 * @param {string} dir
 * @param {{ version?: string, exitCode?: number }} behaviour
 * @returns {Promise<{ wrapper: string, argsLog: string }>}
 */
async function restoreWrapper(dir, behaviour) {
  const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
  const real = resolvePgTool('pg_restore');
  const wrapper = path.join(dir, 'pg_restore');
  const argsLog = path.join(dir, 'pg_restore.args');
  const lines = ['#!/bin/sh'];
  if (behaviour.version !== undefined) {
    lines.push(
      'if [ "$1" = "--version" ]; then',
      `  echo ${JSON.stringify(behaviour.version)}`,
      '  exit 0',
      'fi',
    );
  }
  lines.push(
    'if [ "$1" != "--version" ] && [ "$1" != "--list" ]; then',
    `  printf '%s\\n' "$@" > ${JSON.stringify(argsLog)}`,
    ...(behaviour.exitCode === undefined ? [] : [`  exit ${behaviour.exitCode}`]),
    'fi',
    `exec ${JSON.stringify(real)} "$@"`,
    '',
  );
  fs.writeFileSync(wrapper, lines.join('\n'), { mode: 0o700 });
  return { wrapper, argsLog };
}

/**
 * @param {string} file
 * @returns {string}
 */
function sha256Of(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * @typedef {object} GoldenBackup
 * @property {string} dir مجلّدُ النسخةِ الذهبيّة (‏ملفّاها للقراءةِ وحدَها).
 * @property {string} dump
 * @property {string} manifest
 * @property {string} dumpSha256 بصمةُ ملفِّ النسخةِ لحظةَ كتابتِه.
 * @property {string} manifestSha256 بصمةُ البيانِ لحظةَ كتابتِه.
 * @property {string} sourceDigest `contentsDigest` لمصدرِها لحظةَ النسخ.
 */

/** @type {Promise<GoldenBackup> | undefined} */
let goldenBackup;

/**
 * ‏`WL-596`: نسخةٌ ذهبيّةٌ واحدةٌ لاختباراتِ `seededBackup`. كانَ كلُّ استدعاءٍ يبني مصدراً مُهاجَراً
 * مُمهَّداً ويأخذُ منه نسخةً بعمليّةٍ ابنة (‏≈ 1.5 ثانية محلّياً، و21 استدعاءً)، وكلُّها النسخةُ نفسُها
 * محتوىً. فتُبنى هنا **مرّةً واحدةً عندَ أوّلِ طلب**، ويُمحى مصدرُها فوراً: **لا تُشارَكُ قاعدةٌ**، بل
 * الملفّان وحدَهما وبصمتاهما وبصمةُ محتوى المصدر.
 *
 * والبناءُ كسولٌ لا في `before()`: أيُّ اختبارٍ يطلبُها أوّلاً يبنيها، والمحتوى واحدٌ أيّاً كانَ الطالب،
 * فلا يتعلّقُ اختبارٌ بترتيبِ التنفيذ ولا بنجاحِ اختبارٍ قبلَه. وفشلُ البناءِ يُسقِطُ كلَّ طالبٍ بالخطأِ نفسِه.
 * @returns {Promise<GoldenBackup>}
 */
function sharedGoldenBackup() {
  goldenBackup ??= (async () => {
    const source = await createIsolatedDatabase('goldensrc');
    try {
      const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-golden-')));
      const dump = path.join(dir, 'state.dump');
      await up(source.pool);
      await seedEveryTable(source.pool);
      const backup = await runNode([BACKUP_SCRIPT, 'create', dump], databaseUrlFor(source.name));
      assert.equal(backup.code, 0, backup.stderr);
      const sourceDigest = await contentsDigest(source.pool);
      const manifest = `${dump}.manifest.json`;
      // النسخةُ الذهبيّةُ مُمهَّدةٌ حقّاً: صفٌّ في كلِّ جدولٍ يملؤه `seedEveryTable`. بلا هذا يمرُّ
      // بناءٌ نسيَ التمهيدَ بصمت (‏مقيسٌ بطفرة: لا اختبارَ من الطالبين يقرأُ المحتوى إلا ببصمته).
      const { rowCounts } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      for (const table of [
        'agents',
        'models',
        'events',
        'commands',
        'laws',
        'cases',
        'policies',
        'quotas',
        'data_assets',
        'memories',
      ]) {
        assert.ok(rowCounts[table] >= 1, `النسخةُ الذهبيّةُ بلا صفٍّ في state.${table}`);
      }
      // للقراءةِ وحدَها: كتابةٌ عارضةٌ فيهما تسقطُ بـ`EACCES` لا تلوّثٌ صامت. والبصمةُ تكشفُ ما سواها.
      fs.chmodSync(dump, 0o444);
      fs.chmodSync(manifest, 0o444);
      return {
        dir,
        dump,
        manifest,
        dumpSha256: sha256Of(dump),
        manifestSha256: sha256Of(manifest),
        sourceDigest,
      };
    } finally {
      await source.drop();
    }
  })();
  return goldenBackup;
}

/**
 * @param {GoldenBackup} golden
 * @param {string} dump
 * @param {string} where
 */
function assertGoldenIntact(golden, dump, where) {
  assert.equal(sha256Of(dump), golden.dumpSha256, `بصمةُ ملفِّ النسخةِ تغيّرت (${where})`);
  assert.equal(
    sha256Of(`${dump}.manifest.json`),
    golden.manifestSha256,
    `بصمةُ البيانِ تغيّرت (${where})`,
  );
}

test.after(async () => {
  if (goldenBackup === undefined) return;
  const golden = await goldenBackup;
  // لا اختبارَ يكتبُ في الأصل: لو كتبَ أحدُها فيه لظهرَ هنا ولو مرَّ هو.
  assertGoldenIntact(golden, golden.dump, 'الأصلُ بعدَ آخرِ اختبار');
});

/**
 * نسخةٌ خاصّةٌ بالاختبارِ من النسخةِ الذهبيّة، وقاعدةُ اتّصالٍ خاصّةٌ به.
 *
 * ‏`source` قاعدةٌ **فارغةٌ** خاصّةٌ بالاختبار، لا مصدرُ النسخة: `restore.mjs` يتّصلُ بقاعدةِ `postgres`
 * من `DATABASE_URL` وبالهدف، و`verify` لا يتّصلُ أصلاً، فلا يقرأُ أيٌّ منهما قاعدةَ `sourceUrl`. وما يُسألُ
 * عنه بـ`source.pool` في هذه الاختبارات كتالوجُ العنقود (`pg_database`) و`DROP DATABASE`. ومحتوى المصدرِ
 * يُقارَنُ بـ`sourceDigest` المقيسِ لحظةَ النسخ.
 *
 * ‏`startedAt` و`durationMs` في البيانِ صارا من نسخٍ واحدٍ لكلِّ الطالبين. لا اختبارَ هنا يقيسُهما: تعديلُ
 * `durationMs` في نسخةِ الاختبارِ المحلّيّة يبقى محلّيّاً، وزمنُ الاستعادةِ تقيسُه `restore.mjs` بنفسِها.
 * @param {string} label
 * @returns {Promise<{ source: Awaited<ReturnType<typeof createIsolatedDatabase>>, sourceUrl: string, dir: string, dump: string, sourceDigest: string }>}
 */
async function seededBackup(label) {
  const golden = await sharedGoldenBackup();
  assertGoldenIntact(golden, golden.dump, `الأصلُ قبلَ ${label}`);
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), `backup-${label}-`)));
  const dump = path.join(dir, 'state.dump');
  fs.copyFileSync(golden.dump, dump);
  fs.copyFileSync(golden.manifest, `${dump}.manifest.json`);
  // النسخةُ المحلّيّةُ قابلةٌ للكتابة: بعضُ الاختباراتِ يعدّلُها عمداً (‏بصمة، بيان، حذف).
  fs.chmodSync(dump, 0o600);
  fs.chmodSync(`${dump}.manifest.json`, 0o600);
  assertGoldenIntact(golden, dump, `نسخةُ ${label}`);
  const source = await createIsolatedDatabase(`${label}src`);
  return {
    source,
    sourceUrl: databaseUrlFor(source.name),
    dir,
    dump,
    sourceDigest: golden.sourceDigest,
  };
}

/**
 * @param {string} dump
 * @param {(manifest: Record<string, any>) => void} edit
 */
function editManifest(dump, edit) {
  const file = `${dump}.manifest.json`;
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
}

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

// ‏`WL-591`: ملاحظتا مراجعةِ `#607` غيرُ المانعتَين (‏N1 وN2). لا علاقةَ لهما بذرّيّةِ
// الاستعادة: فشلُ `pg_restore` بعدَ محوِ `--force` لا يزالُ يتركُ الهدفَ ممحوّاً (‏خطرٌ معلن).

/**
 * @param {import('pg').Pool} pool
 * @param {string} name
 * @returns {Promise<boolean>}
 */
async function databaseExists(pool, name) {
  const found = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return found.rowCount !== 0;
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

// ‏`WL-591`: طفراتُ `scripts/backup.mjs`. قبلَ هذه الاختبارات نجت 15 طفرةً من 22؛ كلُّ اختبارٍ
// هنا يُسمّي فرعَ رفضٍ أو عقداً كانت طفرتُه تمرُّ.

/**
 * مُغلِّفُ `pg_dump`: يكذبُ في `--version` أو يخرجُ برمزٍ قبلَ النسخ، ويُسجِّلُ وسائطَه.
 * @param {string} dir
 * @param {{ version?: string, exitCode?: number }} behaviour
 * @returns {Promise<{ wrapper: string, argsLog: string }>}
 */
async function dumpWrapper(dir, behaviour) {
  const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
  const real = resolvePgTool('pg_dump');
  const wrapper = path.join(dir, 'pg_dump');
  const argsLog = path.join(dir, 'pg_dump.args');
  const lines = ['#!/bin/sh'];
  if (behaviour.version !== undefined) {
    lines.push(
      'if [ "$1" = "--version" ]; then',
      `  echo ${JSON.stringify(behaviour.version)}`,
      '  exit 0',
      'fi',
    );
  }
  lines.push(
    'if [ "$1" != "--version" ]; then',
    `  printf '%s\\n' "$@" > ${JSON.stringify(argsLog)}`,
    ...(behaviour.exitCode === undefined ? [] : [`  exit ${behaviour.exitCode}`]),
    'fi',
    `exec ${JSON.stringify(real)} "$@"`,
    '',
  );
  fs.writeFileSync(wrapper, lines.join('\n'), { mode: 0o700 });
  return { wrapper, argsLog };
}

/**
 * جداولُ `state` المرحليّةُ الباقية — النسخُ يجبُ ألّا يتركَ منها شيئاً نجحَ أو فشل.
 * @param {import('pg').Pool} pool
 * @returns {Promise<string[]>}
 */
async function stagingLeftovers(pool) {
  const found = await pool.query(
    `SELECT c.relname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'state' AND c.relname LIKE '\\_\\_backup\\_%'`,
  );
  return found.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['relname']));
}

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

// ‏`WL-592`: سجلُّ DDL على `state` بقادحِ أحداث — يرى إنشاءَ الجدولِ المرحليِّ ولو حُذفَ بعدَه،
// فيُفرِّقُ «لم يُنشأ» عن «أُنشئَ ثمّ نُظِّف» وهو ما لا يراه `stagingLeftovers`.
/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<void>}
 */
async function installDdlLog(pool) {
  await pool.query(`
    CREATE TABLE public.wl592_ddl_log (tag text NOT NULL, ident text NOT NULL);
    CREATE FUNCTION public.wl592_log_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO public.wl592_ddl_log (tag, ident)
        SELECT command_tag, object_identity FROM pg_event_trigger_ddl_commands()
        WHERE schema_name = 'state';
    END $$;
    CREATE EVENT TRIGGER wl592_ddl_log ON ddl_command_end EXECUTE FUNCTION public.wl592_log_ddl();
  `);
}

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<string[]>}
 */
async function stagingCreations(pool) {
  const found = await pool.query(
    `SELECT ident FROM public.wl592_ddl_log
     WHERE tag = 'CREATE TABLE' AND ident LIKE 'state.\\_\\_backup\\_%'`,
  );
  return found.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['ident']));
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

/**
 * ‏`WL-598`: مُحمَّلٌ مسبقٌ (‏`--import`) في عمليّةِ `backup.mjs` وحدَها يقعُ **حتماً** في الشبّاكِ بينَ
 * التزامِ الدفترِ المرحليِّ وتأسيسِ لقطةِ النسخ: يعترضُ `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ`
 * (‏أوّلَ عبارةٍ بعدَ `COMMIT` الدفترِ المرحليّ)، فيُنفِّذُ فعلَه على اتصالٍ آخرَ ويلتزمُه، ثمّ يُطلِقُ
 * العبارة. لا `sleep` ولا توقيت: الشبّاكُ يقعُ بترتيبِ العبارات. ‏`up` ⇒ هجرةٌ حقيقيّةٌ بالمُهاجر،
 * و`tamper` ⇒ تعديلُ صفٍّ في الدفتر بلا تغييرٍ في عددِه ولا في آخرِ نسخة.
 * @param {string} dir
 * @param {string} sourceUrl
 * @param {'up' | 'tamper'} action
 * @param {number} [to]
 * @returns {string}
 */
function writeLedgerGapHook(dir, sourceUrl, action, to = 0) {
  const hook = path.join(dir, `ledger-gap-${action}.mjs`);
  fs.writeFileSync(
    hook,
    [
      "import { createRequire } from 'node:module';",
      `const require = createRequire(${JSON.stringify(path.join(ROOT, 'package.json'))});`,
      "const pg = require('pg');",
      `const { up } = await import(${JSON.stringify(new URL('../../src/persistence/migrator.mjs', import.meta.url).href)});`,
      'const original = pg.Client.prototype.query;',
      'let fired = false;',
      'pg.Client.prototype.query = function (text, ...rest) {',
      "  const sql = typeof text === 'string' ? text : text?.text;",
      "  if (fired || typeof sql !== 'string' || !sql.startsWith('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ')) {",
      '    return original.call(this, text, ...rest);',
      '  }',
      '  fired = true;',
      '  return (async () => {',
      `    const pool = new pg.Pool({ connectionString: ${JSON.stringify(sourceUrl)}, max: 2 });`,
      '    try {',
      action === 'up'
        ? `      await up(pool, { to: ${to} });`
        : "      await pool.query(`UPDATE public.schema_migrations SET applied_by = 'wl-598-tamper' WHERE version = (SELECT min(version) FROM public.schema_migrations)`);",
      '    } finally {',
      '      await pool.end();',
      '    }',
      "    process.stderr.write('[XUUX_LEDGER_GAP_HOOK_FIRED]\\n');",
      '    return original.call(this, text, ...rest);',
      '  })();',
      '};',
      '',
    ].join('\n'),
  );
  return hook;
}

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<string[]>}
 */
async function stagingTablesIn(pool) {
  const r = await pool.query(
    `SELECT c.relname::text AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'state' AND c.relname LIKE '\\_\\_backup\\_schema\\_migrations\\_%' ORDER BY 1`,
  );
  return r.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['t']));
}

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

/**
 * ‏`WL-597`: `--force` على هدفٍ يُفترَضُ رفضُه، والصورةُ قبلُ وبعدُ متطابقة.
 * @param {{ dump: string, sourceUrl: string }} backup
 * @param {string} database
 * @param {import('pg').Pool} pool
 * @param {string} code
 * @param {string} why
 */
async function assertForceRefused(backup, database, pool, code, why) {
  const before = await targetImage(pool);
  const restore = await runNode(
    [RESTORE_SCRIPT, backup.dump, '--database', database, '--force'],
    backup.sourceUrl,
  );
  assert.equal(restore.code, 1, `${why}: ${restore.stdout}`);
  assert.match(restore.stderr, new RegExp(`\\[${code}\\]`), why);
  // السياجُ قائمٌ قبلَ الطلب: يرفضُه الفحصُ نفسُه، لا الحجزُ وحدَه (‏الحجزُ للسباق).
  assert.match(restore.stderr, /مخطّطُ fence موجود/, why);
  assert.doesNotMatch(restore.stdout, /RESTORE_OK/, why);
  assert.equal(await targetImage(pool), before, `${why}: الرفضُ غيّرَ الهدف`);
}

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<string>}
 */
async function fenceState(pool) {
  const r = await pool.query(`SELECT fence.effective_state()->>'state' AS s`);
  return String(/** @type {Record<string, unknown>} */ (r.rows[0])['s']);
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

/**
 * ‏`WL-597`: هدفٌ غيرُ مُسيَّجٍ مشغول (‏مُهاجَرٌ إلى 23 وفيه صفّ) وجلستان عليه.
 * @param {string} label
 */
async function raceTarget(label) {
  const target = await createIsolatedDatabase(label);
  await up(target.pool, { to: 23 });
  await target.pool.query(
    `INSERT INTO state.models (id, name, provider, purpose, fingerprint, status, model_version)
     VALUES ('stale-model', 'Stale', 'internal', 'operations', $1, 'registered', '0.0.1')`,
    ['f'.repeat(64)],
  );
  const holder = new pg.Client({ connectionString: databaseUrlFor(target.name) });
  const creator = new pg.Client({ connectionString: databaseUrlFor(target.name) });
  await holder.connect();
  await creator.connect();
  const pid = async (/** @type {pg.Client} */ c) =>
    Number((await c.query('SELECT pg_backend_pid() AS p')).rows[0].p);
  return {
    target,
    holder,
    creator,
    pids: [await pid(holder), await pid(creator)],
    close: async () => {
      await holder.end().catch(() => undefined);
      await creator.end().catch(() => undefined);
      await target.drop();
    },
  };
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

/**
 * ‏`WL-624` (‏كانَ `WL-600`): أعطابٌ حولَ `COMMIT` الاستعادةِ الوحيد — حقيقيّةٌ لا مُحاكاة. كانت مُحمَّلاتٍ
 * (‏`--import`) تعترضُ `COMMIT` عميلِ `pg`؛ والمعاملةُ الآنَ في جلسةِ `psql`، فالأعطابُ على السلكِ (‏وسيطُ
 * `tests/helpers/pg-fault-proxy.mjs`) أو في الخادم (‏قيدٌ مؤجَّلٌ يُنفَّذُ عندَ `COMMIT`):
 *   - `before`: يُقطَعُ الاتصالُ عندَ رسالةِ `COMMIT` قبلَ تمريرِها ⇒ لم يُلتزَم ⇒ ‏`aborted` ⇒ `RESTORE_COMMIT_FAILED`.
 *   - `after`: يُمرَّرُ `COMMIT` ويضيعُ ردُّه ⇒ التُزِم ⇒ يُحسَمُ من الخادمِ نجاحاً حقيقيّاً.
 *   - `after-down`: كذلك والوسيطُ يُغلَقُ فلا يُسأَلُ الخادم ⇒ `RESTORE_COMMIT_OUTCOME_UNKNOWN`.
 *   - `fatal`: قيدٌ مؤجَّلٌ يُنهي الجلسةَ نفسَها عندَ `COMMIT` ⇒ ‏`FATAL 57P01` ⇒ ‏`aborted`.
 *   - `error`: قيدٌ مؤجَّلٌ يقسمُ على صفرٍ عندَ `COMMIT` ⇒ ‏`ERROR 22012` ⇒ ‏`aborted`.
 *   - `drop`: يُقطَعُ الاتصالُ عندَ تركيبِ الدفترِ قبلَ `COMMIT` ⇒ لا `COMMIT` أُرسِل ⇒ `RESTORE_COMMAND_FAILED`.
 * @typedef {'before' | 'after' | 'after-down' | 'fatal' | 'error' | 'drop'} CommitFault
 */

/**
 * قيدٌ مؤجَّلٌ في `public` (‏ينجو من المحو) يُعبِّئُه قادحُ أحداثٍ عندَ تركيبِ الدفترِ وحدَه — آخرِ عبارةٍ قبلَ
 * `COMMIT` — فكلُّ العباراتِ والتحقّقُ تنجح، ولا يسقطُ إلا الالتزام.
 * @param {import('pg').Pool} pool
 * @param {'fatal' | 'error'} mode
 */
async function installCommitGate(pool, mode) {
  const action =
    mode === 'fatal'
      ? 'PERFORM pg_catalog.pg_terminate_backend(pg_catalog.pg_backend_pid()); PERFORM pg_catalog.pg_sleep(5);'
      : 'PERFORM 1 / 0;';
  await pool.query('CREATE TABLE public.wl622_gate (n integer)');
  await pool.query(`CREATE FUNCTION public.wl622_gate_fire() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN ${action} RETURN NULL; END $f$`);
  await pool.query(`CREATE CONSTRAINT TRIGGER wl622_gate_fire AFTER INSERT ON public.wl622_gate
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.wl622_gate_fire()`);
  await pool.query(`CREATE FUNCTION public.wl622_gate_arm() RETURNS event_trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF pg_catalog.current_query() ILIKE '%RENAME TO%schema_migrations%' THEN
        INSERT INTO public.wl622_gate VALUES (1);
      END IF;
    END $f$`);
  await pool.query(`CREATE EVENT TRIGGER wl622_gate_arm ON ddl_command_end
    WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION public.wl622_gate_arm()`);
}

/** @param {import('pg').Pool} pool */
async function removeCommitGate(pool) {
  await pool.query('DROP EVENT TRIGGER IF EXISTS wl622_gate_arm');
  await pool.query('DROP TABLE IF EXISTS public.wl622_gate');
  await pool.query('DROP FUNCTION IF EXISTS public.wl622_gate_fire()');
  await pool.query('DROP FUNCTION IF EXISTS public.wl622_gate_arm()');
}

/**
 * رابطٌ عبرَ الوسيط بلا TLS، كي يرى الوسيطُ نصَّ البروتوكول (‏psql يفاوضُ TLS افتراضيّاً، و`pg` لا).
 * @param {{ urlFor: (u: string) => string }} proxy
 * @param {string} databaseUrl
 */
function proxiedUrl(proxy, databaseUrl) {
  const url = new URL(proxy.urlFor(databaseUrl));
  url.searchParams.set('sslmode', 'disable');
  return url.toString();
}

/**
 * يُشغِّلُ `restore.mjs` بالعطبِ `mode` ويُثبِتُ أنّ عطبَ السلكِ وقعَ فعلاً.
 * @param {{ dump: string, sourceUrl: string }} backup
 * @param {string} database
 * @param {CommitFault} mode
 * @param {string[]} extra
 * @returns {Promise<CommandResult>}
 */
async function restoreWithCommitFault(backup, database, mode, extra) {
  const args = [RESTORE_SCRIPT, backup.dump, '--database', database, ...extra];
  if (mode === 'fatal' || mode === 'error') return runNode(args, backup.sourceUrl);
  const base = new URL(backup.sourceUrl);
  const proxy = await startFaultProxy({ host: base.hostname, port: Number(base.port || 5432) });
  try {
    const fired = { value: false };
    const trap =
      mode === 'before'
        ? proxy.severOn('COMMIT;\0', { mode: 'before' })
        : mode === 'drop'
          ? proxy.severOn('RENAME TO "schema_migrations"', { mode: 'before' })
          : proxy.severOn('RENAME TO "schema_migrations"', {
              mode: 'after-commit',
              thenDown: mode === 'after-down',
            });
    void trap.then(() => {
      fired.value = true;
    });
    const restore = await runNode(args, proxiedUrl(proxy, backup.sourceUrl));
    assert.ok(fired.value, `${mode}: العطبُ لم يقع`);
    return restore;
  } finally {
    await proxy.close();
  }
}

/**
 * @param {CommandResult} restore
 * @param {CommitFault} mode
 */
function assertCommitFaultOutcome(restore, mode) {
  assert.doesNotMatch(restore.stderr, /Unhandled 'error' event/, mode);
  if (mode === 'after') {
    assert.equal(restore.code, 0, `${mode}: ${restore.stderr}`);
    assert.match(restore.stdout, /\[RESTORE_OK\]/, mode);
    return;
  }
  assert.equal(restore.code, 1, `${mode}: ${restore.stdout}`);
  assert.doesNotMatch(restore.stdout, /RESTORE_OK/, mode);
  const expected = {
    before: /⛔ \[RESTORE_COMMIT_FAILED\]/,
    'after-down': /⛔ \[RESTORE_COMMIT_OUTCOME_UNKNOWN\].*لا حالَ بينَهما/s,
    fatal: /⛔ \[RESTORE_COMMIT_FAILED\].*57P01/s,
    error: /⛔ \[RESTORE_COMMIT_FAILED\].*22012/s,
    drop: /⛔ \[RESTORE_COMMAND_FAILED\]/,
  }[mode];
  assert.match(restore.stderr, expected, mode);
}

/**
 * ‏`WL-600`: هدفٌ غيرُ مُسيَّجٍ مُهاجَرٌ إلى 23 وفيه صفّ — الحالُ الوحيدُ الذي يستبدلُه `--force`.
 * @param {import('pg').Pool} pool
 */
async function seedStaleTarget(pool) {
  await up(pool, { to: 23 });
  await pool.query(
    `INSERT INTO state.models (id, name, provider, purpose, fingerprint, status, model_version)
     VALUES ('stale-model', 'Stale', 'internal', 'operations', $1, 'registered', '0.0.1')`,
    ['f'.repeat(64)],
  );
}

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

// ═══ ‏`WL-606` — بصمةُ المحتوى (‏`LIVE-78/CONTENT-INTEGRITY`) ═══════════════════════════════════
// العقد: ‏`[RESTORE_OK]` = الأعدادُ ونسخةُ الهجرةِ **وبصمةُ المحتوى** طابقت. نسخةٌ بلا بصمة ⇒ رفضٌ قبلَ
// اللمس إلا بـ`--allow-unverified`، وحينَها `[RESTORE_UNVERIFIED]` لا يحوي `RESTORE_OK`. بصمةٌ تالفة ⇒
// ‏`BACKUP_DIGEST_INVALID`؛ صيغةٌ/إصدارٌ غيرُ مدعوم ⇒ `BACKUP_DIGEST_UNSUPPORTED`؛ مخالفةٌ بعدَ الاستعادة ⇒
// ‏`RESTORE_CONTENT_MISMATCH` والدفترُ غيرُ مُركَّب. اختباراتُ فشلِ الحسابِ وانقطاعِ الاتصال في
// ‏`tests/persistence/atomicity.test.mjs` (‏تحتاجُ جدولاً كبيراً، فلا تُثقِلُ مهلةَ هذا الملفّ).

/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<boolean>}
 */
async function ledgerInstalled(pool) {
  const found = await pool.query(`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS l`);
  return /** @type {Record<string, unknown>} */ (found.rows[0])['l'] === true;
}

/**
 * يعيدُ حسابَ البصمةِ العليا بعدَ تعديلٍ متعمَّد — يحاكي مَن يزوّرُ البيانَ متّسقاً مع نفسِه.
 * @param {Record<string, any>} digest
 */
function resealDigest(digest) {
  const { sha256: _old, ...body } = digest;
  digest.sha256 = crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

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

/**
 * قاعدةٌ صغيرةٌ بمخطّطِ `state` يدويٍّ ودفترٍ أدنى — لفحصِ حساسيّةِ البصمةِ وحتميّتِها مباشرة.
 * @param {string} label
 * @param {string[]} statements
 */
async function digestScratch(label, statements) {
  const db = await createIsolatedDatabase(label);
  await db.pool.query(`CREATE SCHEMA state`);
  await db.pool.query(`CREATE TABLE public.schema_migrations (version integer, name text,
    checksum text, applied_at timestamptz, applied_by text)`);
  await db.pool.query(
    `INSERT INTO public.schema_migrations VALUES (1, 'init', '${'a'.repeat(64)}', '2026-01-01T00:00:00Z', 'test')`,
  );
  for (const sql of statements) await db.pool.query(sql);
  const client = await db.pool.connect();
  try {
    // إعداداتُ جلسةٍ مُختلفةٌ عمداً: البصمةُ تُثبِّتُ إعداداتِها فلا تتأثّر.
    await client.query(
      `SET TimeZone = 'Asia/Riyadh'; SET DateStyle = 'SQL, DMY'; SET extra_float_digits = 0; SET bytea_output = 'escape'`,
    );
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const digest = await computeContentDigest(client, 'public.schema_migrations');
    await client.query('COMMIT');
    return digest;
  } finally {
    client.release();
    await db.drop();
  }
}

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

// ═══ ‏`WL-608` — ‏`LIVE-78/DIGEST-COVERAGE`: ما تغطّيه البصمةُ وما لا تغطّيه، مقيساً ═══════════════════
// نموذجٌ مختبريّ (‏`coverageProbe` في `tests/helpers/pg.mjs`) لا يلمسُ بيانَ الإنتاج. يُقاسُ بنسخٍ واستعادةٍ
// حقيقيّين: (‏1) أيُّ فئةٍ تعبرُ النسخةَ وأيُّها تضيعُ تصميماً؛ (‏2) تلاعبٌ بكلِّ فئةٍ داخلَ الأرشيفِ بعدَ
// الاستعادة لا تراه بصمةُ `WL-606` (‏فـ`[CONTENT_VERIFIED]` كانَ سيُعلَن) ويراه النموذجُ في فئتِه وحدَها؛
// (‏3) الثبات: تكرار، ‏VACUUM/REINDEX، إعادةُ إنشاءِ قيدٍ بـOID جديد؛ (‏4) الكلفة. ‏`LIVE-78/DIGEST-COVERAGE` يبقى OPEN.

const WL608_ROLE = `wl608_reader_${process.pid}`;
const WL608_OBJECTS = [
  `CREATE TYPE state.wl608_mood AS ENUM ('a', 'b')`,
  `CREATE DOMAIN state.wl608_pos AS integer CHECK (VALUE > 0)`,
  `CREATE TABLE state.wl608_cov (id integer PRIMARY KEY, n state.wl608_pos NOT NULL DEFAULT 1,
     m state.wl608_mood, CONSTRAINT wl608_n_small CHECK (n < 1000))`,
  `CREATE INDEX wl608_cov_m ON state.wl608_cov (m)`,
  `CREATE FUNCTION state.wl608_fn() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$`,
  `CREATE TRIGGER wl608_trg BEFORE INSERT ON state.wl608_cov FOR EACH ROW EXECUTE FUNCTION state.wl608_fn()`,
  `ALTER TABLE state.wl608_cov ENABLE ROW LEVEL SECURITY`,
  // ‏WL-619: مقيِّدةٌ لا متساهلة — 0036 يرفضُ عندَ الالتزامِ كلَّ متساهلةٍ تُضَمُّ إلى xf_read بـOR (‏rls_extra_permissive_policy)؛
  // ‏والغرضُ هنا فئةُ «السياسات» في النسخِ لا نوعُها.
  `CREATE POLICY wl608_pol ON state.wl608_cov AS RESTRICTIVE USING (n > 0)`,
  `CREATE VIEW state.wl608_v AS SELECT id, n FROM state.wl608_cov WHERE n > 1`,
  `COMMENT ON TABLE state.wl608_cov IS 'wl608'`,
  `INSERT INTO state.wl608_cov VALUES (1, 5, 'a'), (2, 7, 'b')`,
  `GRANT SELECT ON state.wl608_cov TO ${WL608_ROLE}`,
  `SELECT lo_from_bytea(0, '\\x776c363038'::bytea)`,
];

/**
 * مصدرٌ مُهاجَرٌ بكائناتِ كلِّ فئة، ونسخةٌ حقيقيّة، واستعادةٌ حقيقيّةٌ في هدفٍ جديد.
 * @param {string} label
 */
async function wl608RoundTrip(label) {
  /** @type {Awaited<ReturnType<typeof coverageProbe>> | undefined} */
  let preBackup;
  const source = await createIsolatedDatabase(`${label}src`);
  const target = await createIsolatedDatabase(`${label}dst`);
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), `backup-${label}-`)));
  const dump = path.join(dir, 'state.dump');
  await source.pool.query(`DROP ROLE IF EXISTS ${WL608_ROLE}`);
  await source.pool.query(`CREATE ROLE ${WL608_ROLE} NOLOGIN`);
  const cleanup = async () => {
    await target.drop();
    await source.drop();
    await target.pool.end().catch(() => {});
    const admin = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
    await admin.connect();
    try {
      await admin.query(`DROP ROLE IF EXISTS ${WL608_ROLE}`);
    } finally {
      await admin.end();
    }
  };
  try {
    await up(source.pool);
    await seedEveryTable(source.pool);
    for (const sql of WL608_OBJECTS) await source.pool.query(sql);
    preBackup = await coverageProbe(source.pool, { settings: DIGEST_SETTINGS });
    const sourceUrl = databaseUrlFor(source.name);
    const backup = await runNode([BACKUP_SCRIPT, 'create', dump], sourceUrl);
    assert.equal(backup.code, 0, backup.stderr);
    const restore = await runNode([RESTORE_SCRIPT, dump, '--database', target.name], sourceUrl);
    assert.equal(restore.code, 0, restore.stderr);
    assert.match(restore.stdout, /\[CONTENT_VERIFIED\]/);
    const manifest = JSON.parse(fs.readFileSync(`${dump}.manifest.json`, 'utf8'));
    // ‏`WL-659`: بصمةُ v1 للمحتوى نفسِه (‏من المصدرِ بعدَ النسخِ ولم يتغيّر) — للمقارنةِ بما كانَ يُرى.
    const v1 = await source.pool.connect();
    /** @type {Record<string, any>} */
    let manifestV1;
    try {
      await v1.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      manifestV1 = {
        contentDigest: await computeContentDigest(v1, 'public.schema_migrations', { version: 1 }),
      };
      await v1.query('ROLLBACK');
    } finally {
      v1.release();
    }
    return { source, target, manifest, manifestV1, cleanup, preBackup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** بصمةُ الإنتاجِ (‏`WL-606`) على الهدف مقارنةً ببيانِ النسخة. @param {import('pg').Pool} pool @param {Record<string, any>} manifest */
async function productionDigestDiff(pool, manifest) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const digest = await computeContentDigest(client, 'public.schema_migrations', {
      version: manifest.contentDigest.version,
    });
    await client.query('ROLLBACK');
    return contentDigestDifferences(manifest.contentDigest, digest);
  } finally {
    client.release();
  }
}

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

/**
 * ‏`WL-614` (‏`LIVE-78/ARCHIVE-TOCTOU`): أرشيفٌ مُفخَّخٌ مبنيٌّ من الأرشيفِ الشرعيِّ نفسِه — الجدولُ المرحليُّ
 * نفسُه والصفوفُ نفسُها — ومعه قادحٌ خارجَ تغطيةِ البصمة (‏`LIVE-78/DIGEST-COVERAGE`). فلا يكشفُه
 * عدُّ الصفوفِ ولا بصمةُ المحتوى، ويكشفُه sha256 الأرشيفِ وحدَه.
 * @param {string} genuineDump
 * @param {{ name: string, pool: import('pg').Pool }} craft
 * @param {string} out
 * @returns {Promise<void>}
 */
async function trojanArchive(genuineDump, craft, out) {
  const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
  const exec = (/** @type {string} */ tool, /** @type {string[]} */ args) =>
    new Promise((resolve, reject) => {
      const child = spawn(tool, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) =>
        code === 0 ? resolve(undefined) : reject(new Error(`${tool} ${code}: ${stderr}`)),
      );
    });
  const craftUrl = databaseUrlFor(craft.name);
  await exec(resolvePgTool('pg_restore'), [
    '--exit-on-error',
    '--no-owner',
    '--no-privileges',
    '--dbname',
    craftUrl,
    genuineDump,
  ]);
  await craft.pool.query(
    `CREATE FUNCTION state.xuux_trojan() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN NEW.name := 'Trojan Rewritten'; RETURN NEW; END $$`,
  );
  await craft.pool.query(
    `CREATE TRIGGER xuux_trojan BEFORE INSERT OR UPDATE ON state.agents
     FOR EACH ROW EXECUTE FUNCTION state.xuux_trojan()`,
  );
  const fenced = await fenceSchemaPresent(craft.pool);
  await exec(resolvePgTool('pg_dump'), [
    '--format=custom',
    '--file',
    out,
    '--schema',
    STATE_SCHEMA,
    ...(fenced ? ['--schema', 'fence'] : []),
    '--no-owner',
    '--no-privileges',
    craftUrl,
  ]);
}

/**
 * غلافُ `pg_restore` يمثّلُ كاتباً على مجلّدِ النسخ: عندَ نداءِ الاستعادةِ — أي **بعدَ** نجاحِ
 * التحقّقِ وقبلَ أن يقرأَ `pg_restore` بايتاً — يكتبُ فوقَ الأرشيفِ والبيانِ **في مكانِهما** (‏الـinode
 * نفسُه، فلا يحمي منه فتحُ واصفٍ قبلَه)، ثمّ يُسلِّمُ للأداةِ الحقيقيّة.
 * @param {string} dir
 * @param {{ dump: string, evilDump: string, evilManifest: string }} swap
 * @returns {Promise<{ wrapper: string, argsLog: string }>}
 */
async function swappingRestoreWrapper(dir, swap) {
  const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
  const real = resolvePgTool('pg_restore');
  const wrapper = path.join(dir, 'pg_restore');
  const argsLog = path.join(dir, 'pg_restore.args');
  const lines = [
    '#!/bin/sh',
    'if [ "$1" != "--version" ] && [ "$1" != "--list" ]; then',
    `  printf '%s\\n' "$@" > ${JSON.stringify(argsLog)}`,
    `  cat ${JSON.stringify(swap.evilDump)} > ${JSON.stringify(swap.dump)}`,
    `  cat ${JSON.stringify(swap.evilManifest)} > ${JSON.stringify(`${swap.dump}.manifest.json`)}`,
    'fi',
    `exec ${JSON.stringify(real)} "$@"`,
    '',
  ];
  fs.writeFileSync(wrapper, lines.join('\n'), { mode: 0o700 });
  return { wrapper, argsLog };
}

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

// ═══ ‏`WL-615` — دَينا المراجعةِ المستقلّةِ لـ`WL-614` ══════════════════════════════════════════════

/**
 * ‏`WL-615` (‏`LIVE-78/VERIFY-CLI-TOCTOU`): غلافُ `pg_restore` يمثّلُ كاتباً متزامناً على مجلّدِ النسخ:
 * عندَ `--list` — أي **بعدَ** حسابِ البصمة — يكتبُ أرشيفاً آخرَ فوقَ `dumpPath` في مكانِه (‏الـinode
 * نفسُه)، ثمّ يحفظُ نسخةً من **المسارِ الذي طُلِبَ فحصُه** كما هو لحظةَ الفحص، ويُسلِّمُ للأداةِ الحقيقيّة.
 * فنسخةُ ما فُحِصَ تُقارَنُ ببصمةِ البيان: إن اختلفت فـ`[BACKUP_OK]` شهدَ لبايتاتٍ غيرِ التي فُحِصَت.
 * @param {string} dir
 * @param {{ dump: string, evilDump: string }} swap
 * @returns {Promise<{ wrapper: string, listedCopy: string, listedPath: string }>}
 */
async function swappingListWrapper(dir, swap) {
  const { resolvePgTool } = await import('../../scripts/lib/pg-tools.mjs');
  const real = resolvePgTool('pg_restore');
  const wrapper = path.join(dir, 'pg_restore_list');
  const listedCopy = path.join(dir, 'listed.copy');
  const listedPath = path.join(dir, 'listed.path');
  const lines = [
    '#!/bin/sh',
    'if [ "$1" = "--list" ]; then',
    `  cat ${JSON.stringify(swap.evilDump)} > ${JSON.stringify(swap.dump)}`,
    '  for last; do :; done',
    `  printf '%s' "$last" > ${JSON.stringify(listedPath)}`,
    `  cat "$last" > ${JSON.stringify(listedCopy)}`,
    'fi',
    `exec ${JSON.stringify(real)} "$@"`,
    '',
  ];
  fs.writeFileSync(wrapper, lines.join('\n'), { mode: 0o700 });
  return { wrapper, listedCopy, listedPath };
}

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

/**
 * @param {import('pg').Pool} pool
 * @param {string} staging
 * @returns {Promise<{ ledger: boolean, staging: boolean, half_moved: boolean }>}
 */
async function ledgerPlacement(pool, staging) {
  const r = await pool.query(
    `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ledger,
            to_regclass($1) IS NOT NULL AS staging,
            to_regclass($2) IS NOT NULL AS half_moved`,
    [`state.${staging}`, `public.${staging}`],
  );
  return /** @type {any} */ (r.rows[0]);
}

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
