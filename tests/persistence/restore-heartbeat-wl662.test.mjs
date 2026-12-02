// ‏`WL-662` البند 5: هامشُ نبضةِ وصلةِ الإدارةِ مقابلَ `idle_session_timeout`.
//
// قبلَ الإصلاح كانت النبضةُ `max(100, floor(idle/4))`: حدٌّ ≤ 400 م‌ث يُضيِّقُ الهامشَ دونَ 4×، وحدٌّ ≤ 100 يجعلُ النبضةَ ≥ الحدّ.
// مقيس (‏PG 16، ضخٌّ يتوقّفُ 3 ث): ‏`RESTORE_IDLE_TX_TIMEOUT_MS=100` ⇒ ‏`RESTORE_TARGET_LOCK_LOST` في 2/2. الإصلاح: أدنى 1000 م‌ث
// يُرفَضُ ما دونَه بـ`RESTORE_ARGUMENT` قبلَ أيِّ لمس، والنبضةُ ربعُ الحدِّ دائماً.
//
// التشغيل: DATABASE_URL=... node --test tests/persistence/restore-heartbeat-wl662.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import {
  MIN_IDLE_TX_TIMEOUT_MS,
  RESTORE_ERRORS,
  RestoreError,
  adminHeartbeatMs,
} from '../../scripts/restore.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';
import { l78AdminUrl } from '../helpers/live78-restore.mjs';
import {
  LIMITS_ENV,
  productionSource,
  runCli,
  wrappedRestoreTool,
} from '../helpers/restore-admin-cli.mjs';

/** @param {string} name */
async function databaseExists(name) {
  const admin = new pg.Client({ connectionString: l78AdminUrl() });
  await admin.connect();
  try {
    return (
      (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1
    );
  } finally {
    await admin.end();
  }
}

/** @param {string} name */
async function dropIfExists(name) {
  const admin = new pg.Client({ connectionString: l78AdminUrl() });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

test('WL-662: adminHeartbeatMs — ربعُ الحدِّ، ورفضُ ما دونَ الأدنى بلا أرضيّة', () => {
  assert.equal(MIN_IDLE_TX_TIMEOUT_MS, 1000);
  assert.equal(adminHeartbeatMs(1000), 250);
  assert.equal(adminHeartbeatMs(3000), 750);
  assert.equal(adminHeartbeatMs(60_000), 15_000);
  for (const ms of [999, 400, 200, 100, 1, 0, 1500.5, Number.NaN]) {
    assert.throws(
      () => adminHeartbeatMs(ms),
      (e) => e instanceof RestoreError && e.code === RESTORE_ERRORS.ARGUMENT,
      String(ms),
    );
    // ‏ما يُقبَلُ يحفظُ الهامشَ 4× بالضبط (‏لا أرضيّةَ تأكلُه).
  }
  for (const ms of [1000, 1001, 4000, 600_000])
    assert.ok(ms / adminHeartbeatMs(ms) >= 4, String(ms));
});

test(
  'WL-662: حدُّ خمولٍ دونَ الأدنى ⇒ RESTORE_ARGUMENT ولا قاعدةَ تُنشأ',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('wl662_hb_rej');
    const target = `wl662_hb_rej_t${process.pid}`;
    try {
      for (const ms of ['200', '999']) {
        const r = await runCli([dump, '--database', target], {
          ...LIMITS_ENV,
          RESTORE_IDLE_TX_TIMEOUT_MS: ms,
        });
        assert.equal(r.hung, false);
        assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
        assert.match(r.stderr, /\[RESTORE_ARGUMENT\] RESTORE_IDLE_TX_TIMEOUT_MS=/u, r.stderr);
        assert.doesNotMatch(r.stdout, /RESTORE_OK/u);
        assert.equal(await databaseExists(target), false, `${ms}: الهدفُ أُنشئَ قبلَ الرفض`);
      }
    } finally {
      await dropIfExists(target);
      await fixture.cleanup();
    }
  },
);

test(
  'WL-662: الحدُّ الأدنى (‏1000) يصمدُ أمامَ توقّفِ ضخٍّ أطولَ من الحدّ بثلاثِ مرّات — النبضةُ تُبقي وصلةَ الإدارة',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('wl662_hb_ok');
    const target = `wl662_hb_ok_t${process.pid}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl662-hb-'));
    try {
      // ‏التوقّفُ هنا هو العطلُ المُحاكى (‏ضخٌّ بطيءٌ مشروع)، لا انتظارٌ لشرط: وصلةُ الإدارةِ خاملةٌ طوالَه.
      const tool = wrappedRestoreTool(dir, '"$REAL" "$@" | { head -c 16384; sleep 3; cat; }');
      const r = await runCli([dump, '--database', target], {
        ...LIMITS_ENV,
        RESTORE_IDLE_TX_TIMEOUT_MS: String(MIN_IDLE_TX_TIMEOUT_MS),
        RESTORE_PUMP_STALL_TIMEOUT_MS: '20000',
        PG_RESTORE: tool,
      });
      assert.equal(r.hung, false, r.stderr);
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /RESTORE_OK/u);
      assert.doesNotMatch(r.stderr, /RESTORE_TARGET_LOCK_LOST/u);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      await dropIfExists(target);
      await fixture.cleanup();
    }
  },
);
