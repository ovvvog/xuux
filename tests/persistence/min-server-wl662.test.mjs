// ‏`WL-662` البند 6: الحدُّ الأدنى لخادمِ PostgreSQL (‏16) — على خادمٍ أقدمَ **حقيقيّ** لا مِحاكاة.
//
// مقيسٌ قبلَ الإصلاح (‏13.23 و15.20): ‏`migrate up` يُطبِّقُ 1–23 ثمّ تفشلُ 0024 بـ`42601` فتبقى القاعدةُ على 23 بلا سياج؛
// والاستعادةُ على 13 تسقطُ بـ`42704` خامٍ (‏`SET idle_session_timeout`)، وعلى 15 (‏`--allow-cross-major-structure`) **تنجحُ**
// معلنةً الهجرةَ 38 ودوالُّ السياجِ تقرأُ `pg_auth_members.set_option` الغائبَ في 15. بعدَ الإصلاح: رفضٌ برمزٍ قبلَ أيِّ لمس.
//
// ‏`XUUX_LEGACY_PG_URL`: وصلةٌ إداريّةٌ إلى خادمٍ < 16 (‏في CI خدمةُ `postgres:15` — غيابُه هناك **رسوبٌ** لا تخطٍّ).
// التشغيل: DATABASE_URL=... XUUX_LEGACY_PG_URL=postgresql://state:state@127.0.0.1:5415/postgres node --test <هذا الملف>

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { MIGRATION_ERRORS, MigrationError, up } from '../../src/persistence/migrator.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';
import { productionSource, runCli } from '../helpers/restore-admin-cli.mjs';

const LEGACY = process.env['XUUX_LEGACY_PG_URL'];
const inCi = process.env['CI'] === 'true';
const skip =
  skipWithoutDatabase || (LEGACY === undefined && !inCi ? 'XUUX_LEGACY_PG_URL غيرُ معلَنة' : false);

test('WL-662: CI يُعلِنُ خادماً قديماً — لا تخطٍّ صامتٌ هناك', { skip: !inCi }, () => {
  assert.ok(LEGACY, 'XUUX_LEGACY_PG_URL مطلوبةٌ في CI (‏خدمةُ postgres:15)');
});

/** @param {string} db */
function legacyUrl(db) {
  const u = new URL(/** @type {string} */ (LEGACY));
  u.pathname = `/${db}`;
  return u.toString();
}

/** @template T @param {(c: pg.Client) => Promise<T>} fn */
async function withLegacyAdmin(fn) {
  const c = new pg.Client({ connectionString: legacyUrl('postgres') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

test(
  'WL-662: الخادمُ المُعلَنُ أقدمُ من 16 فعلاً (‏وإلّا فالاختبارُ لا يقيسُ شيئاً)',
  { skip },
  async () => {
    const num = await withLegacyAdmin(async (c) =>
      Number((await c.query(`SELECT current_setting('server_version_num') v`)).rows[0].v),
    );
    assert.ok(num > 0 && num < 160000, `server_version_num=${num}`);
  },
);

test(
  'WL-662: migrate up على خادمٍ < 16 ⇒ MIGRATION_SERVER_UNSUPPORTED ولا جدولَ هجراتٍ يُنشأ',
  { skip },
  async () => {
    const db = `wl662_mig_${crypto.randomBytes(4).toString('hex')}`;
    await withLegacyAdmin((c) => c.query(`CREATE DATABASE ${db}`));
    const pool = new pg.Pool({ connectionString: legacyUrl(db), max: 2 });
    try {
      await assert.rejects(
        up(pool),
        (e) => e instanceof MigrationError && e.code === MIGRATION_ERRORS.SERVER_UNSUPPORTED,
      );
      const r = await pool.query(
        `SELECT count(*)::int n FROM pg_class WHERE relname = 'schema_migrations'
          OR relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('state', 'fence'))`,
      );
      assert.equal(r.rows[0].n, 0, 'كُتِبَ شيءٌ قبلَ الرفض');
    } finally {
      await pool.end();
      await withLegacyAdmin((c) => c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`));
    }
  },
);

test(
  'WL-662: الاستعادةُ على خادمٍ < 16 ⇒ RESTORE_SERVER_UNSUPPORTED ولا هدفَ يُنشأ — حتى مع --allow-cross-major-structure',
  { skip, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('wl662_min');
    const target = `wl662_min_t${crypto.randomBytes(4).toString('hex')}`;
    try {
      for (const extra of [[], ['--allow-cross-major-structure']]) {
        const r = await runCli([dump, '--database', target, ...extra], {
          DATABASE_URL: legacyUrl('postgres'),
        });
        assert.equal(r.hung, false, r.stderr);
        assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
        assert.match(r.stderr, /\[RESTORE_SERVER_UNSUPPORTED\]/u, r.stderr);
        assert.doesNotMatch(r.stdout, /RESTORE_OK/u);
        const exists = await withLegacyAdmin(
          async (c) =>
            (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [target])).rowCount,
        );
        assert.equal(exists, 0, `${extra.join(' ')}: أُنشئَ الهدف`);
      }
    } finally {
      await withLegacyAdmin((c) => c.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`));
      await fixture.cleanup();
    }
  },
);
