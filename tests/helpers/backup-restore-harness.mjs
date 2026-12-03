/**
 * عُدّةُ تمرينِ النسخِ والاستعادةِ الحقيقيِّ (‏M3.07) — مشتركةٌ بينَ ملفّاتِه الخمسة (‏`WL-672`، `LIVE-82`).
 *
 * نُقِلَت حرفيّاً من `tests/persistence/backup-restore.test.mjs` حينَ قُسِمَ: كلُّ دالّةٍ وثابتٍ هنا كما كانَ
 * هناك، ولم يتغيّرْ سطرُ منطقٍ ولا تأكيد. والسببُ والقياسُ في `docs/roadmap/05-work-log.md` (‏`WL-672`).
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
import { registerTmpRoot } from './tmp-roots.mjs';
import { startFaultProxy } from './pg-fault-proxy.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import { catalogSnapshot, coverageProbe, createIsolatedDatabase } from './pg.mjs';
import { createTestEncryptor } from './encryption.mjs';
import {
  DIGEST_SETTINGS,
  canonicalJson,
  computeContentDigest,
  contentDigestDifferences,
} from '../../scripts/backup.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const BACKUP_SCRIPT = path.join(ROOT, 'scripts/backup.mjs');
export const RESTORE_SCRIPT = path.join(ROOT, 'scripts/restore.mjs');
export const STATE_SCHEMA = 'state';

/**
 * مهلةُ كلِّ اختبارٍ في هذا الملفّ — `WL-601`. الملفُّ يُشغَّلُ وحدَه بمهلةِ ملفٍّ
 * 240 ث (`test:backup-restore` في `package.json`) لا بمهلةِ الحزمةِ 120 ث، لأنَّ مجموعَ
 * اختباراتِه بلغَ 119.1 ث في CI (‏التشغيلة 45216924161). فمهلةُ الملفِّ الأوسعُ يُقابِلُها حدٌّ
 * أضيقُ لكلِّ اختبار: أطولُ اختبارٍ مقيسٍ في CI ‏10.9 ث، فاختبارٌ معلَّقٌ يَسقطُ باسمِه عند
 * 60 ث بدلاً من أن يستهلكَ مهلةَ الملفِّ كلَّها. كلُّ نداءٍ لـ`test()` هنا يحملُ هذه المهلةَ صراحةً.
 */
export const PER_TEST_TIMEOUT_MS = 60_000;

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
export function runNode(args, databaseUrl, extraEnv = {}) {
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
export function quoteIdent(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * @param {string} database
 * @returns {string}
 */
export function databaseUrlFor(database) {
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
export async function contentsDigest(pool) {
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
export async function fenceSchemaPresent(pool) {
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
export async function targetImage(pool, options = {}) {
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
export async function userTableDigests(pool, omitSchema) {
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
export async function waitForLockWait(pool, database, pattern, excludePids = []) {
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
export async function stateRowCounts(pool) {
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
export async function seedEveryTable(pool) {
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
export async function restoreWrapper(dir, behaviour) {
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
export function sha256Of(file) {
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
export let goldenBackup;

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
export function sharedGoldenBackup() {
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
export function assertGoldenIntact(golden, dump, where) {
  assert.equal(sha256Of(dump), golden.dumpSha256, `بصمةُ ملفِّ النسخةِ تغيّرت (${where})`);
  assert.equal(
    sha256Of(`${dump}.manifest.json`),
    golden.manifestSha256,
    `بصمةُ البيانِ تغيّرت (${where})`,
  );
}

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
export async function seededBackup(label) {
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
export function editManifest(dump, edit) {
  const file = `${dump}.manifest.json`;
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
}

// ‏`WL-591`: ملاحظتا مراجعةِ `#607` غيرُ المانعتَين (‏N1 وN2). لا علاقةَ لهما بذرّيّةِ
// الاستعادة: فشلُ `pg_restore` بعدَ محوِ `--force` لا يزالُ يتركُ الهدفَ ممحوّاً (‏خطرٌ معلن).

/**
 * @param {import('pg').Pool} pool
 * @param {string} name
 * @returns {Promise<boolean>}
 */
export async function databaseExists(pool, name) {
  const found = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return found.rowCount !== 0;
}

// ‏`WL-591`: طفراتُ `scripts/backup.mjs`. قبلَ هذه الاختبارات نجت 15 طفرةً من 22؛ كلُّ اختبارٍ
// هنا يُسمّي فرعَ رفضٍ أو عقداً كانت طفرتُه تمرُّ.

/**
 * مُغلِّفُ `pg_dump`: يكذبُ في `--version` أو يخرجُ برمزٍ قبلَ النسخ، ويُسجِّلُ وسائطَه.
 * @param {string} dir
 * @param {{ version?: string, exitCode?: number }} behaviour
 * @returns {Promise<{ wrapper: string, argsLog: string }>}
 */
export async function dumpWrapper(dir, behaviour) {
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
export async function stagingLeftovers(pool) {
  const found = await pool.query(
    `SELECT c.relname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'state' AND c.relname LIKE '\\_\\_backup\\_%'`,
  );
  return found.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['relname']));
}

// ‏`WL-592`: سجلُّ DDL على `state` بقادحِ أحداث — يرى إنشاءَ الجدولِ المرحليِّ ولو حُذفَ بعدَه،
// فيُفرِّقُ «لم يُنشأ» عن «أُنشئَ ثمّ نُظِّف» وهو ما لا يراه `stagingLeftovers`.
/**
 * @param {import('pg').Pool} pool
 * @returns {Promise<void>}
 */
export async function installDdlLog(pool) {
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
export async function stagingCreations(pool) {
  const found = await pool.query(
    `SELECT ident FROM public.wl592_ddl_log
     WHERE tag = 'CREATE TABLE' AND ident LIKE 'state.\\_\\_backup\\_%'`,
  );
  return found.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['ident']));
}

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
export function writeLedgerGapHook(dir, sourceUrl, action, to = 0) {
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
export async function stagingTablesIn(pool) {
  const r = await pool.query(
    `SELECT c.relname::text AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'state' AND c.relname LIKE '\\_\\_backup\\_schema\\_migrations\\_%' ORDER BY 1`,
  );
  return r.rows.map((row) => String(/** @type {Record<string, unknown>} */ (row)['t']));
}

/**
 * ‏`WL-597`: `--force` على هدفٍ يُفترَضُ رفضُه، والصورةُ قبلُ وبعدُ متطابقة.
 * @param {{ dump: string, sourceUrl: string }} backup
 * @param {string} database
 * @param {import('pg').Pool} pool
 * @param {string} code
 * @param {string} why
 */
export async function assertForceRefused(backup, database, pool, code, why) {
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
export async function fenceState(pool) {
  const r = await pool.query(`SELECT fence.effective_state()->>'state' AS s`);
  return String(/** @type {Record<string, unknown>} */ (r.rows[0])['s']);
}

/**
 * ‏`WL-597`: هدفٌ غيرُ مُسيَّجٍ مشغول (‏مُهاجَرٌ إلى 23 وفيه صفّ) وجلستان عليه.
 * @param {string} label
 */
export async function raceTarget(label) {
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
export async function installCommitGate(pool, mode) {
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
export async function removeCommitGate(pool) {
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
export function proxiedUrl(proxy, databaseUrl) {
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
export async function restoreWithCommitFault(backup, database, mode, extra) {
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
export function assertCommitFaultOutcome(restore, mode) {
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
export async function seedStaleTarget(pool) {
  await up(pool, { to: 23 });
  await pool.query(
    `INSERT INTO state.models (id, name, provider, purpose, fingerprint, status, model_version)
     VALUES ('stale-model', 'Stale', 'internal', 'operations', $1, 'registered', '0.0.1')`,
    ['f'.repeat(64)],
  );
}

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
export async function ledgerInstalled(pool) {
  const found = await pool.query(`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS l`);
  return /** @type {Record<string, unknown>} */ (found.rows[0])['l'] === true;
}

/**
 * يعيدُ حسابَ البصمةِ العليا بعدَ تعديلٍ متعمَّد — يحاكي مَن يزوّرُ البيانَ متّسقاً مع نفسِه.
 * @param {Record<string, any>} digest
 */
export function resealDigest(digest) {
  const { sha256: _old, ...body } = digest;
  digest.sha256 = crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

/**
 * قاعدةٌ صغيرةٌ بمخطّطِ `state` يدويٍّ ودفترٍ أدنى — لفحصِ حساسيّةِ البصمةِ وحتميّتِها مباشرة.
 * @param {string} label
 * @param {string[]} statements
 */
export async function digestScratch(label, statements) {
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

// ═══ ‏`WL-608` — ‏`LIVE-78/DIGEST-COVERAGE`: ما تغطّيه البصمةُ وما لا تغطّيه، مقيساً ═══════════════════
// نموذجٌ مختبريّ (‏`coverageProbe` في `tests/helpers/pg.mjs`) لا يلمسُ بيانَ الإنتاج. يُقاسُ بنسخٍ واستعادةٍ
// حقيقيّين: (‏1) أيُّ فئةٍ تعبرُ النسخةَ وأيُّها تضيعُ تصميماً؛ (‏2) تلاعبٌ بكلِّ فئةٍ داخلَ الأرشيفِ بعدَ
// الاستعادة لا تراه بصمةُ `WL-606` (‏فـ`[CONTENT_VERIFIED]` كانَ سيُعلَن) ويراه النموذجُ في فئتِه وحدَها؛
// (‏3) الثبات: تكرار، ‏VACUUM/REINDEX، إعادةُ إنشاءِ قيدٍ بـOID جديد؛ (‏4) الكلفة. ‏`LIVE-78/DIGEST-COVERAGE` يبقى OPEN.

export const WL608_ROLE = `wl608_reader_${process.pid}`;
export const WL608_OBJECTS = [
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
export async function wl608RoundTrip(label) {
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
export async function productionDigestDiff(pool, manifest) {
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

/**
 * ‏`WL-614` (‏`LIVE-78/ARCHIVE-TOCTOU`): أرشيفٌ مُفخَّخٌ مبنيٌّ من الأرشيفِ الشرعيِّ نفسِه — الجدولُ المرحليُّ
 * نفسُه والصفوفُ نفسُها — ومعه قادحٌ خارجَ تغطيةِ البصمة (‏`LIVE-78/DIGEST-COVERAGE`). فلا يكشفُه
 * عدُّ الصفوفِ ولا بصمةُ المحتوى، ويكشفُه sha256 الأرشيفِ وحدَه.
 * @param {string} genuineDump
 * @param {{ name: string, pool: import('pg').Pool }} craft
 * @param {string} out
 * @returns {Promise<void>}
 */
export async function trojanArchive(genuineDump, craft, out) {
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
export async function swappingRestoreWrapper(dir, swap) {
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
export async function swappingListWrapper(dir, swap) {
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

/**
 * @param {import('pg').Pool} pool
 * @param {string} staging
 * @returns {Promise<{ ledger: boolean, staging: boolean, half_moved: boolean }>}
 */
export async function ledgerPlacement(pool, staging) {
  const r = await pool.query(
    `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ledger,
            to_regclass($1) IS NOT NULL AS staging,
            to_regclass($2) IS NOT NULL AS half_moved`,
    [`state.${staging}`, `public.${staging}`],
  );
  return /** @type {any} */ (r.rows[0]);
}

/**
 * ‏`WL-596`: بعدَ آخرِ اختبارٍ في الملفِّ المُنادي — لا اختبارَ يكتبُ في أصلِ النسخةِ الذهبيّة. كانَ خطّافاً في أعلى
 * الملفِّ الواحد؛ وصارَ دالّةً يُناديها كلُّ ملفٍّ من الخمسةِ فيُسجَّلُ في عمليّتِه هو (‏`WL-672`).
 */
export function registerGoldenIntactCheck() {
  test.after(async () => {
    if (goldenBackup === undefined) return;
    const golden = await goldenBackup;
    // لا اختبارَ يكتبُ في الأصل: لو كتبَ أحدُها فيه لظهرَ هنا ولو مرَّ هو.
    assertGoldenIntact(golden, golden.dump, 'الأصلُ بعدَ آخرِ اختبار');
  });
}
