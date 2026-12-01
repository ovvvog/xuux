/**
 * ‏`WL-650` — ‏`LIVE-75/RLS-INITPLAN`: عقدُ القراءةِ أثناءَ الإيقاف مقيساً ومحروساً (‏ما تركَه `WL-642` §3 «للحكم»).
 *
 * **العقدُ المقرَّر (‏`docs/ops/wl650-live75-halted-readers-2026-12-01.md`):**
 *  - ‏قراءةٌ **جديدة** بعدَ `halt_request` تعودُ **فارغةً بلا خطأ** (‏`window_breach(empty) = false`، الهجرة `0037`). الفراغُ هنا
 *    لا يعني «لا بيانات»؛ وسلامتُه أنّ كلَّ كتابةٍ يبنيها مستهلكٌ على هذا الفراغِ تُرفَضُ قبلَ أيِّ صفّ (‏`xf_guard`، `XF005`) —
 *    H1 يُثبِتُه بمستهلكٍ يقرأُ الفراغَ «بدايةً» فيكتبُ صفَّ البداية.
 *  - ‏في REPEATABLE READ لقطةٌ قبلَ الطلبِ تكتبُ بعدَه (‏`WL-642` I3)؛ نقطةُ الخطّيّةِ `halt_lock`. H2 يقيسُ ما كانَ «استنتاجاً من
 *    الكود»: الإيقافُ **الحقيقيُّ** (‏`FenceRoot.halt` بمهلةِ قفلِه) يُنهي تلكَ المعاملةَ فلا تلتزمُ، والجدولُ كما هو.
 *  - ‏تراجعُ ساعةِ القاعدةِ قبلَ بدايةِ النافذة ⇒ `XF012` لا قراءةٌ صامتة (‏H3)؛ يُحاكى بنقلِ النافذةِ إلى المستقبل.
 */

import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { NO_EFFECTS, harness, rejection, t_note } from '../helpers/fence-harness.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';

const ORIG = ['1:a', '2:b', '3:c'];

/** @param {Awaited<ReturnType<typeof harness>>} h */
async function table(h) {
  return (await h.db.pool.query('SELECT id, v FROM state.fence_probe ORDER BY id')).rows.map(
    (r) => `${r.id}:${r.v}`,
  );
}

/** @param {string} label */
async function running(label) {
  const h = await harness(label);
  await h.db.pool.query(`INSERT INTO state.fence_probe VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
  await h.sovereign.command('lease_set', { lease_window_s: 30, lease_renew_s: 1 });
  await h.resume();
  const w = await h.boot('alpha');
  const c = /** @type {import('pg').Client} */ (w.client);
  const pid = Number((await c.query('SELECT pg_backend_pid() AS p')).rows[0].p);
  return { h, w, c, pid };
}

/** @param {unknown} e */
const code = (e) => String(/** @type {{ code?: string }} */ (e)?.code ?? 'none');

describe(
  'WL-650 — LIVE-75: القراءةُ أثناءَ الإيقاف ومستهلكُ الفراغ',
  { skip: skipWithoutDatabase },
  () => {
    test('L75-H1 READ COMMITTED: قراءةٌ جديدةٌ بعدَ الطلبِ فارغةٌ بلا خطأ، ومستهلكٌ يبني على الفراغِ كتابةً يُرفَضُ بـXF005 قبلَ أيِّ صفّ', async () => {
      const { h, c } = await running('l75h1');
      try {
        assert.equal((await c.query('SELECT id FROM state.fence_probe')).rowCount, 3);
        await h.sovClient.query(`SELECT fence.halt_request('l75h1')`);
        const empty = await c.query('SELECT id FROM state.fence_probe');
        assert.equal(empty.rowCount, 0, 'العقد: فارغةٌ بلا خطأ');
        // ‏المستهلك: «لا صفوف» ⇒ يكتبُ صفَّ البداية (‏نمطُ `RunLedger.#head` حينَ يعودُ المستودعُ فارغاً).
        const outcomes = /** @type {Record<string, string>} */ ({});
        for (const [k, sql] of /** @type {Array<[string, string]>} */ ([
          ['insert-new', `INSERT INTO state.fence_probe VALUES (4, 'genesis')`],
          [
            'insert-dup',
            `INSERT INTO state.fence_probe VALUES (1, 'genesis') ON CONFLICT DO NOTHING`,
          ],
          ['update-none', `UPDATE state.fence_probe SET v = 'x' WHERE id = 99`],
          ['delete-all', `DELETE FROM state.fence_probe`],
        ])) {
          const e = await rejection(() => c.query(sql));
          outcomes[k] = code(e);
          assert.equal(code(e), 'XF005', `${k}: كتابةٌ بُنيت على الفراغ`);
        }
        assert.deepEqual(await table(h), ORIG);
        t_note('L75-H1', { outcomes });
      } finally {
        await h.close();
      }
    });

    test('L75-H2 REPEATABLE READ تحتَ الإيقافِ الحقيقيّ: كتابةٌ بعدَ الطلبِ من لقطةٍ قديمة لا تلتزم — `FenceRoot.halt` يقطعُها بمهلةِ قفلِه', async () => {
      const { h, c, pid } = await running('l75h2');
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await c.query('SELECT count(*) FROM state.fence_probe');
        await h.sovClient.query(`SELECT fence.halt_request('l75h2-operator')`);
        // ‏مقيسٌ في `WL-642` I3 ويُعادُ هنا شرطاً مسبقاً: اللقطةُ لا ترى الطلبَ فتقرأُ وتكتب.
        assert.equal((await c.query('SELECT id FROM state.fence_probe')).rowCount, 3);
        assert.equal((await c.query(`UPDATE state.fence_probe SET v = v || '-rr'`)).rowCount, 3);
        const t0 = performance.now();
        const halt = await h.root.halt('l75h2', { effects: NO_EFFECTS });
        const haltMs = performance.now() - t0;
        const commit = await c.query('COMMIT').then(
          () => 'committed',
          (e) => code(e),
        );
        const alive = (
          await h.db.pool.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1', [
            pid,
          ])
        ).rows[0].n;
        const timedOut = halt.steps.filter(
          (/** @type {any} */ s) => s.step === 4 && s.lockTimeout === true,
        ).length;
        t_note('L75-H2', { haltMs, commit, alive, timedOut, reason: halt.reason ?? 'complete' });
        assert.equal(halt.dbFenced, true, 'السياجُ أُغلِق');
        assert.ok(timedOut >= 1, 'halt_lock انتظرَ المعاملةَ وانقضت مهلتُه (‏الخطوة 4)');
        assert.notEqual(commit, 'committed', 'المعاملةُ القديمةُ التزمت بعدَ الإيقاف');
        assert.equal(alive, 0, 'جلسةُ العاملِ باقية');
        assert.deepEqual(await table(h), ORIG, 'الكتابةُ من اللقطةِ القديمة بقيت');
      } finally {
        await h.close();
      }
    });

    test('L75-H3 تراجعُ الساعةِ قبلَ بدايةِ النافذة ⇒ XF012 للقراءةِ والكتابة، لا صفوفَ صامتة', async () => {
      const { h, c, w } = await running('l75h3');
      try {
        const role = String(w.credential.role_name);
        // ‏محاكاةُ تراجعِ الساعة: النافذةُ تُنقَلُ ساعةً إلى المستقبل (‏ما يراه الخادمُ لو رجعت ساعتُه ساعةً بعدَ التجديد).
        // ‏الحزامُ superuser (‏حدُّه المعلن)، وزناداتُ السياجِ على `run_lease` تُتجاوَزُ للحظةِ المحاكاةِ وحدَها.
        const moved = await h.db.pool.query(
          `BEGIN; SET LOCAL session_replication_role = replica;
         UPDATE fence.run_lease SET renewed_at = clock_timestamp() + interval '1 hour',
                                    expires_at = clock_timestamp() + interval '2 hours'
          WHERE role_name = '${role}';
         COMMIT;`,
        );
        assert.ok(moved, 'المحاكاة');
        const read = await rejection(() => c.query('SELECT id FROM state.fence_probe'));
        const write = await rejection(() => c.query(`UPDATE state.fence_probe SET v = 'x'`));
        t_note('L75-H3', { read: code(read), write: code(write) });
        assert.equal(code(read), 'XF012', 'القراءة');
        assert.notEqual(code(write), 'none', 'الكتابة');
        assert.deepEqual(await table(h), ORIG);
      } finally {
        await h.close();
      }
    });
  },
);
