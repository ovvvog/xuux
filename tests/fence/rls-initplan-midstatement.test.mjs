/**
 * ‏`WL-642` — ‏`LIVE-75/RLS-INITPLAN`: قياسُ ما كانَ «نظريّاً غيرَ مقيس» في `WL-640` §2 — حدثٌ يلتزمُ **أثناءَ عبارةٍ** جاريةٍ لعاملٍ
 * (‏تجديدُ الإيجار، طلبُ إيقافٍ وقفلُه، إلغاءُ الاعتماد)، والعبارةُ قيّمت `(SELECT fence.read_window())` مرّةً بلقطتِها (‏InitPlan).
 *
 * **الآليّة (‏كمصفوفةِ `WL-638`، بلا نومٍ داخلَ القاعدة):** زنادُ BEFORE ROW (‏UPDATE/DELETE) أو دالّةُ شرطٍ في WHERE (‏SELECT —
 * شرطُ المستخدمِ يُقيَّمُ بعدَ سياسةِ RLS لأنّه ليس leakproof) يطلبُ قفلاً استشاريّاً مشتركاً عندَ الصفِّ 2؛ وصلةُ إدارةٍ تمسكُ
 * الحصريّ. يُرصَدُ وقوفُ الجلسةِ في `pg_stat_activity`، ثمّ يُلتزَمُ الحدثُ من وصلةِ الجذر/السياديّ، ثمّ يُطلَق.
 * لكلِّ حدثٍ قاعدةٌ معزولةٌ وحزامٌ مستقلّ (‏الإيقافُ والإلغاءُ عامّان).
 *
 * **ما يُثبَّتُ هنا سلوكٌ مقيسٌ لا حكمٌ بالقبول:** الحالاتُ التي تلتزمُ بعدَ الحدثِ (‏I3) أو تقرأُ بعدَه (‏I2 وI5 SELECT) تُثبَّتُ
 * كما رُصِدت، والقرارُ فيها للمراجعة/المالك (‏`docs/ops/wl642-rls-initplan-midstatement-2026-11-30.md`).
 */

import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import pg from 'pg';

import { harness, l75Until, t_note } from '../helpers/fence-harness.mjs';
import { databaseUrl, skipWithoutDatabase } from '../helpers/pg.mjs';

const BREACH_TEXT = 'الإيجارُ انقضى أثناءَ العبارة';

/** @param {any} e */
function classify(e) {
  const code = String(e?.code ?? '');
  const message = String(e?.message ?? '');
  let source = 'other';
  if (code === 'XF009' && message.includes(BREACH_TEXT)) source = 'breach';
  else if (code === 'XF005') source = 'halt-guard';
  else if (code === '42501' && e?.routine === 'ExecWithCheckOptions') source = 'with-check';
  else if (code === '57P01') source = 'terminated';
  return { ok: /** @type {false} */ (false), code: code || 'none', source };
}

/** @param {pg.Client} c @param {string} sql */
const run = (c, sql) =>
  c.query(sql).then(
    (r) => ({
      ok: /** @type {true} */ (true),
      command: r.command,
      rowCount: r.rowCount,
      ids: r.command === 'SELECT' ? r.rows.map((x) => Number(x.id)) : undefined,
    }),
    classify,
  );

const OPS = /** @type {const} */ ({
  UPDATE: (/** @type {string} */ t) => `UPDATE state.${t} SET v = v || '-w'`,
  DELETE: (/** @type {string} */ t) => `DELETE FROM state.${t}`,
  SELECT: (/** @type {string} */ t) =>
    `SELECT id FROM state.${t} WHERE state.l75i_pass(id) ORDER BY id`,
});
/** @typedef {keyof typeof OPS} Op */
/** @typedef {Awaited<ReturnType<typeof harness>>} H */

/**
 * يُقيمُ حدثاً واحداً أثناءَ عباراتٍ واقفةٍ عندَ الصفِّ 2.
 * @param {{ label: string, window: number, ops: Array<{ op: Op, iso?: 'repeatable read', then?: Op }>,
 *           event: (h: H, role: string) => Promise<unknown>, afterExpiry?: boolean, renewAtMid?: boolean,
 *           post?: (h: H, ev: any) => Promise<unknown> }} spec
 */
async function scenario(spec) {
  const h = await harness(spec.label);
  /** @type {pg.Client[]} */
  const admins = [];
  const admin = async () => {
    const u = new URL(databaseUrl() ?? '');
    u.pathname = `/${h.db.name}`;
    const c = new pg.Client({ connectionString: u.toString() });
    c.on('error', () => {});
    await c.connect();
    admins.push(c);
    return c;
  };
  const dbNow = async () =>
    Number(
      (await h.db.pool.query(`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS t`))
        .rows[0].t,
    );
  try {
    for (const sql of [
      `CREATE FUNCTION state.l75i_ms() RETURNS float8 LANGUAGE sql VOLATILE AS $f$ SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 $f$`,
      `CREATE FUNCTION state.l75i_gate() RETURNS void LANGUAGE plpgsql VOLATILE AS $f$
       DECLARE k bigint := nullif(current_setting('l75i.key', true), '')::bigint;
       BEGIN
         IF k IS NULL THEN RETURN; END IF;
         RAISE NOTICE 'l75i gate-enter %', state.l75i_ms();
         PERFORM pg_advisory_lock_shared(k);
         PERFORM pg_advisory_unlock_shared(k);
         RAISE NOTICE 'l75i gate-exit %', state.l75i_ms();
       END $f$`,
      `CREATE FUNCTION state.l75i_pass(id integer) RETURNS boolean LANGUAGE plpgsql VOLATILE AS $f$
       BEGIN
         RAISE NOTICE 'l75i row % %', id, state.l75i_ms();
         IF id = 2 THEN PERFORM state.l75i_gate(); END IF;
         RETURN true;
       END $f$`,
      `CREATE FUNCTION state.l75i_row() RETURNS trigger LANGUAGE plpgsql AS $f$
       BEGIN
         RAISE NOTICE 'l75i row % %', OLD.id, state.l75i_ms();
         IF OLD.id = 2 THEN PERFORM state.l75i_gate(); END IF;
         IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
         RETURN NEW;
       END $f$`,
    ])
      await h.db.pool.query(sql);
    for (const fn of ['l75i_ms()', 'l75i_gate()', 'l75i_pass(integer)', 'l75i_row()'])
      await h.db.pool.query(`REVOKE ALL ON FUNCTION state.${fn} FROM PUBLIC`);
    await h.db.pool.query(
      `GRANT EXECUTE ON FUNCTION state.l75i_ms(), state.l75i_gate(), state.l75i_pass(integer) TO xuux_worker`,
    );
    const tables = spec.ops.map((_, i) => `l75i_t${i}`);
    for (const t of tables) {
      await h.db.pool.query(`CREATE TABLE state.${t} (id integer PRIMARY KEY, v text NOT NULL)`);
      await h.db.pool.query(
        `CREATE TRIGGER l75i_row BEFORE UPDATE OR DELETE ON state.${t} FOR EACH ROW EXECUTE FUNCTION state.l75i_row()`,
      );
      await h.db.pool.query(`INSERT INTO state.${t} VALUES (1, 'r1'), (2, 'r2'), (3, 'r3')`);
      await h.db.pool.query(`GRANT SELECT, UPDATE, DELETE ON state.${t} TO xuux_worker`);
    }
    await h.sovereign.command('lease_set', { lease_window_s: spec.window, lease_renew_s: 1 });
    await h.resume();
    // ‏الجداولُ محروسةٌ فعلاً كأيِّ علاقةٍ محميّة (‏وإلّا فالقياسُ على جدولٍ بلا سياج): لا مشكلةَ تغطيةٍ، و`xf_read` قائمة.
    const problems = JSON.stringify(
      (await h.db.pool.query('SELECT fence.coverage_problems() AS p')).rows[0].p,
    );
    for (const t of tables) {
      assert.ok(!problems.includes(`state.${t}`), `${spec.label}: ${t} غيرُ مغطّى: ${problems}`);
      const pol = await h.db.pool.query(
        `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'state' AND tablename = $1 AND policyname = 'xf_read'`,
        [t],
      );
      assert.equal(pol.rows[0].n, 1, `${spec.label}: ${t} بلا xf_read`);
    }
    const w = await h.boot('alpha', { sessions: spec.ops.length });
    const role = String(w.credential.role_name);
    const exp0 = Number(
      (
        await h.db.pool.query(
          `SELECT (extract(epoch FROM expires_at) * 1000)::float8 AS t FROM fence.run_lease WHERE role_name = $1`,
          [role],
        )
      ).rows[0].t,
    );
    const clients = /** @type {pg.Client[]} */ (w.clients);
    /** @type {Array<Array<{ kind: string, id?: number, t: number }>>} */
    const notes = clients.map(() => []);
    clients.forEach((c, i) =>
      c.on('notice', (n) => {
        const m = /^l75i (gate-enter|gate-exit|row) (?:(\d+) )?(\S+)$/.exec(String(n.message));
        if (m === null) return;
        notes[i]?.push({
          kind: String(m[1]),
          ...(m[2] ? { id: Number(m[2]) } : {}),
          t: Number(m[3]),
        });
      }),
    );
    /** @type {number[]} */
    const pids = [];
    for (const c of clients)
      pids.push(Number((await c.query('SELECT pg_backend_pid() AS p')).rows[0].p));
    const gate = await admin();
    const key = (/** @type {number} */ i) => 642000 + i;
    for (let i = 0; i < spec.ops.length; i++)
      await gate.query('SELECT pg_advisory_lock($1)', [key(i)]);

    /** @type {Promise<any>[]} */
    const pending = [];
    for (let i = 0; i < spec.ops.length; i++) {
      const o = /** @type {(typeof spec.ops)[number]} */ (spec.ops[i]);
      const c = /** @type {pg.Client} */ (clients[i]);
      await c.query(o.iso ? `BEGIN ISOLATION LEVEL ${o.iso.toUpperCase()}` : 'BEGIN');
      await c.query(`SELECT set_config('l75i.key', $1, true)`, [String(key(i))]);
      pending.push(run(c, OPS[o.op](/** @type {string} */ (tables[i]))));
    }
    for (let i = 0; i < spec.ops.length; i++)
      await l75Until(
        async () =>
          (
            await h.db.pool.query(
              `SELECT wait_event_type = 'Lock' AND wait_event = 'advisory' AS w FROM pg_stat_activity WHERE pid = $1`,
              [pids[i]],
            )
          ).rows[0]?.w === true,
        4000,
        `${spec.label}/${i}: العبارةُ لم تقف عندَ البوّابة`,
      );
    const blockedAt = await dbNow();
    assert.ok(blockedAt < exp0, `${spec.label}: الإعدادُ تجاوزَ النافذة — القياسُ باطل`);

    // ‏I1: يُجدَّدُ في منتصفِ النافذة فيبعدُ الانتهاءُ الجديدُ نحوَ نصفِ نافذةٍ عن القديم — هامشٌ لا يتعلّقُ بسرعةِ المُشغِّل.
    if (spec.renewAtMid)
      await l75Until(
        async () => (await dbNow()) > exp0 - (spec.window * 1000) / 2,
        spec.window * 1000,
        'لم يبلغ منتصفَ النافذة',
      );
    // ═══ الحدث — يلتزمُ والعباراتُ واقفة ═══
    const eventResult = await spec.event(h, role);
    const eventAt = await dbNow();
    if (spec.afterExpiry)
      await l75Until(async () => (await dbNow()) > exp0 + 20, 8000, 'النافذةُ الأصليّةُ لم تنقضِ');
    const exp1 = Number(
      (
        await h.db.pool.query(
          `SELECT coalesce((SELECT (extract(epoch FROM expires_at) * 1000)::float8 FROM fence.run_lease WHERE role_name = $1), 0) AS t`,
          [role],
        )
      ).rows[0].t,
    );
    const releasedAt = await dbNow();
    await gate.query('SELECT pg_advisory_unlock_all()');

    const out = [];
    for (let i = 0; i < spec.ops.length; i++) {
      const o = /** @type {(typeof spec.ops)[number]} */ (spec.ops[i]);
      const c = /** @type {pg.Client} */ (clients[i]);
      const t = /** @type {string} */ (tables[i]);
      const result = await pending[i];
      const then = o.then && result.ok ? await run(c, OPS[o.then](t)) : undefined;
      const commit = await run(c, 'COMMIT');
      const final = (await h.db.pool.query(`SELECT id, v FROM state.${t} ORDER BY id`)).rows.map(
        (r) => `${r.id}:${r.v}`,
      );
      out.push({
        op: o.op,
        iso: o.iso ?? 'read committed',
        result,
        then,
        commit: commit.ok ? commit.command : commit.source,
        final,
        notes: notes[i],
      });
    }
    const post = spec.post ? await spec.post(h, eventResult) : undefined;
    const facts = {
      label: spec.label,
      post,
      exp0,
      exp1,
      blockedAt,
      eventAt,
      releasedAt,
      eventResult,
      out,
    };
    t_note(spec.label, facts);
    return facts;
  } finally {
    for (const c of admins) await c.end().catch(() => {});
    await h.close();
  }
}

const ORIG = ['1:r1', '2:r2', '3:r3'];

/**
 * البوّابةُ الأولى (‏عبارةُ القياس، لا عبارةُ `then`) فُتِحت بعدَ التزامِ الحدث (‏دليلُ الترتيب).
 * @param {any} o @param {number} eventAt
 */
const gateAfterEvent = (o, eventAt) => {
  const enter = o.notes.find((/** @type {any} */ n) => n.kind === 'gate-enter');
  const exit = o.notes.find((/** @type {any} */ n) => n.kind === 'gate-exit');
  return enter !== undefined && enter.t < eventAt && exit !== undefined && exit.t > eventAt;
};

describe(
  'WL-642 LIVE-75/RLS-INITPLAN: حدثٌ يلتزمُ أثناءَ عبارةٍ جارية — مقيسٌ ببوّاباتٍ استشاريّةٍ لا بنوم',
  { skip: skipWithoutDatabase },
  () => {
    /** @type {Record<string, any>} */
    const facts = {};
    /** فشلُ سيناريو لا يُلغي غيرَه: يُحفَظُ ويُرمى في اختبارِه. @param {string} id @param {Parameters<typeof scenario>[0]} spec */
    const keep = async (id, spec) => {
      try {
        facts[id] = await scenario(spec);
      } catch (e) {
        facts[id] = { error: e };
      }
    };
    before(async () => {
      await keep('I1', {
        label: 'wl642i1',
        window: 10,
        afterExpiry: true,
        renewAtMid: true,
        ops: [{ op: 'UPDATE' }, { op: 'DELETE' }, { op: 'SELECT' }],
        event: (h, role) =>
          h.rootClient.query('SELECT fence.renew_lease($1) AS e', [role]).then((r) => r.rows[0].e),
      });
      await keep('I2', {
        label: 'wl642i2',
        window: 60,
        ops: [{ op: 'UPDATE' }, { op: 'DELETE' }, { op: 'SELECT', then: 'SELECT' }],
        event: (h) =>
          h.sovClient.query(`SELECT fence.halt_request('wl642') AS id`).then((r) => r.rows[0].id),
      });
      await keep('I3', {
        label: 'wl642i3',
        window: 60,
        ops: [{ op: 'UPDATE', iso: 'repeatable read', then: 'UPDATE' }],
        // ‏الطلبُ يلتزمُ ثمّ يبدأُ `halt_lock` (‏الخطوةُ 3، نقطةُ الخطّيّة) فوراً على وصلةِ الجذرِ دونَ انتظار — يُقاسُ متى ينتهي.
        event: async (h) => {
          const id = Number(
            (await h.sovClient.query(`SELECT fence.halt_request('wl642') AS id`)).rows[0].id,
          );
          // ‏pid وصلةِ الجذرِ قبلَ الإرسال — لا بحثَ في `pg_stat_activity` يسبقُ وصولَ العبارة (‏مراجعة B1).
          const rootPid = Number(
            (await h.rootClient.query('SELECT pg_backend_pid() AS p')).rows[0].p,
          );
          const lock = h.rootClient.query('SELECT fence.halt_lock($1) AS r', [id]).then(
            async (/** @type {any} */ r) => ({
              ok: true,
              r: r.rows[0].r,
              at: Number(
                (
                  await h.db.pool.query(
                    `SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS t`,
                  )
                ).rows[0].t,
              ),
            }),
            (/** @type {any} */ e) => ({ ok: false, code: String(e?.code ?? e?.message) }),
          );
          await l75Until(
            async () =>
              (
                await h.db.pool.query(
                  `SELECT wait_event_type = 'Lock' AS w FROM pg_stat_activity WHERE pid = $1`,
                  [rootPid],
                )
              ).rows[0]?.w === true,
            4000,
            'halt_lock لم ينتظر قفلَ صفِّ التحكّم',
          );
          return { id, rootPid, lock: { pending: lock } };
        },
        post: async (h, ev) => {
          const lock = await ev.lock.pending;
          const state = String(
            (await h.db.pool.query(`SELECT state FROM fence.control WHERE id`)).rows[0].state,
          );
          return { lock, state };
        },
      });
      await keep('I5', {
        label: 'wl642i5',
        window: 60,
        ops: [{ op: 'SELECT', then: 'SELECT' }],
        // ‏الطلبُ ثمّ `halt_lock` يلتزمانِ والقراءةُ واقفة — القارئُ لا يمسكُ صفَّ التحكّم، فالقفلُ لا ينتظرُه.
        event: async (h) => {
          const id = Number(
            (await h.sovClient.query(`SELECT fence.halt_request('wl642') AS id`)).rows[0].id,
          );
          const r = (await h.rootClient.query('SELECT fence.halt_lock($1) AS r', [id])).rows[0].r;
          return { id, lock: r };
        },
      });
      await keep('I4', {
        label: 'wl642i4',
        window: 60,
        ops: [{ op: 'UPDATE' }, { op: 'SELECT' }],
        event: (h, role) =>
          h.rootClient
            .query(`SELECT fence.revoke_credential($1, 'wl642') AS n`, [role])
            .then((r) => r.rows[0].n),
      });
    });

    /** @param {string} id */
    const of = (id) => {
      if (facts[id]?.error) throw facts[id].error;
      return facts[id];
    };
    const get = (/** @type {string} */ id, /** @type {number} */ i) => of(id).out[i];

    test('I1 تجديدُ الإيجارِ أثناءَ العبارة ثمّ انقضاءُ النافذةِ الأصليّة: العبارةُ تُرفَضُ بالنافذةِ القديمة (‏رفضٌ زائد) — لا كتابةَ ولا قراءةَ ناقصة', () => {
      const f = of('I1');
      assert.ok(f.exp1 > f.exp0, `التجديدُ لم يمدَّ الإيجار (${f.exp0} ⇒ ${f.exp1})`);
      assert.ok(f.releasedAt > f.exp0 && f.releasedAt < f.exp1, 'الإطلاقُ ليس بينَ النهايتين');
      const [u, d, s] = [get('I1', 0), get('I1', 1), get('I1', 2)];
      assert.deepEqual(u.result, { ok: false, code: '42501', source: 'with-check' }, 'UPDATE');
      assert.deepEqual(d.result, { ok: false, code: 'XF009', source: 'breach' }, 'DELETE');
      assert.deepEqual(s.result, { ok: false, code: 'XF009', source: 'breach' }, 'SELECT');
      for (const o of [u, d]) assert.deepEqual(o.final, ORIG, `${o.op}: تغيّرَ الجدول`);
    });

    test('I2 طلبُ إيقافٍ أثناءَ العبارة (‏READ COMMITTED): الكتابةُ تسقطُ عندَ حارسِ النهاية (‏XF005)؛ والقراءةُ تُكمِلُ بنافذتِها ثمّ تصيرُ صفراً في العبارةِ التالية', () => {
      const f = of('I2');
      const [u, d, s] = [get('I2', 0), get('I2', 1), get('I2', 2)];
      for (const o of [u, d]) {
        assert.equal(gateAfterEvent(o, f.eventAt), true, `${o.op}: البوّابةُ لم تُفتَح بعدَ الحدث`);
        assert.deepEqual(o.result, { ok: false, code: 'XF005', source: 'halt-guard' }, o.op);
        assert.equal(o.commit, 'ROLLBACK');
        assert.deepEqual(o.final, ORIG, `${o.op}: تغيّرَ الجدول`);
      }
      // ‏مُثبَّتٌ كما رُصِد: الصفّانِ 2 و3 يُعادانِ بعدَ التزامِ طلبِ الإيقاف (‏النافذةُ من لقطةِ بدءِ العبارة).
      assert.equal(gateAfterEvent(s, f.eventAt), true);
      assert.deepEqual(s.result, { ok: true, command: 'SELECT', rowCount: 3, ids: [1, 2, 3] });
      assert.deepEqual(
        s.then,
        { ok: true, command: 'SELECT', rowCount: 0, ids: [] },
        'العبارةُ التالية',
      );
    });

    test('I3 طلبُ إيقافٍ أثناءَ عبارةٍ في REPEATABLE READ: حارسُ النهايةِ يقرأُ لقطةَ المعاملة — مُثبَّتٌ كما رُصِد', () => {
      const f = of('I3');
      const u = get('I3', 0);
      assert.equal(gateAfterEvent(u, f.eventAt), true, 'البوّابةُ لم تُفتَح بعدَ الحدث');
      // ‏مُثبَّتٌ لا مقبول: العبارةُ الواقفةُ وعبارةٌ جديدةٌ بعدَ الطلبِ في المعاملةِ نفسِها تلتزمان.
      assert.deepEqual(u.result, { ok: true, command: 'UPDATE', rowCount: 3, ids: undefined });
      assert.deepEqual(u.then, { ok: true, command: 'UPDATE', rowCount: 3, ids: undefined });
      assert.equal(u.commit, 'COMMIT');
      assert.deepEqual(u.final, ['1:r1-w-w', '2:r2-w-w', '3:r3-w-w']);
      // ‏والخطّيّةُ قائمة: ‏`halt_lock` انتظرَ قفلَ صفِّ التحكّم (‏FOR SHARE للعامل) ولم ينتهِ إلّا بعدَ التزامِه، ثمّ أغلقَ السياج.
      assert.ok(f.eventResult.rootPid > 0, 'لم تُرصَد جلسةُ halt_lock');
      assert.equal(f.post.lock.ok, true, JSON.stringify(f.post.lock));
      assert.ok(f.post.lock.at > f.releasedAt, 'halt_lock انتهى قبلَ إطلاقِ العامل');
      assert.equal(f.post.state, 'HALT_REQUESTED');
    });

    test('I5 طلبُ إيقافٍ وقفلُه (‏`halt_lock`) يلتزمانِ أثناءَ قراءة: القفلُ لا ينتظرُ القارئ، والقراءةُ تُكمِلُ بنافذتِها — مُثبَّتٌ كما رُصِد', () => {
      const f = of('I5');
      assert.equal(f.eventResult.lock.state, 'HALT_REQUESTED', JSON.stringify(f.eventResult));
      const s = get('I5', 0);
      assert.equal(gateAfterEvent(s, f.eventAt), true);
      assert.deepEqual(s.result, { ok: true, command: 'SELECT', rowCount: 3, ids: [1, 2, 3] });
      assert.deepEqual(
        s.then,
        { ok: true, command: 'SELECT', rowCount: 0, ids: [] },
        'العبارةُ التالية',
      );
    });

    test('I4 إلغاءُ الاعتمادِ أثناءَ العبارة: الجلسةُ تُنهى قبلَ أيِّ صفٍّ بعدَ البوّابة — لا كتابةَ ولا قراءة', () => {
      const f = of('I4');
      assert.ok(Number(f.eventResult) >= 2, `الإلغاءُ لم يُنهِ الجلستين (${f.eventResult})`);
      const [u, s] = [get('I4', 0), get('I4', 1)];
      for (const o of [u, s]) {
        assert.equal(o.result.ok, false, `${o.op}: نجحت`);
        assert.equal(o.result.source, 'terminated', `${o.op}: ${JSON.stringify(o.result)}`);
        assert.equal(
          o.notes.some((/** @type {any} */ n) => n.kind === 'gate-exit'),
          false,
          `${o.op}: البوّابةُ فُتِحت بعدَ الإلغاء`,
        );
      }
      assert.deepEqual(u.final, ORIG);
    });
  },
);
