#!/usr/bin/env node
// @ts-nocheck — أداةُ قياسٍ تُشغَّلُ يدوياً لا وحدةٌ تُستدعى؛ سجلّاتُها كائناتٌ حرّةُ الشكلِ تُكتَبُ JSON خامّاً.
/**
 * ‏`WL-650` (‏`LIVE-75/RLS-INITPLAN`): كلفةُ سياسةِ RLS لكلِّ صفّ (‏`fence.read_window()` مرّةً واحدةً و`clock_timestamp()`
 * في `window_breach` لكلِّ صفٍّ يخرجُ عن النافذة) على قراءةِ العاملِ، مقابلَ القراءةِ نفسِها بلا RLS (‏superuser).
 *
 * **قياسٌ لا اختبار:** خارجَ `npm test`. يستعملُ حزامَ الاختباراتِ نفسَه (‏`tests/helpers/fence-harness.mjs`) فيُنشئُ
 * الأدوارَ ويحذفُها على مستوى العنقود — **لا يُشغَّلُ مع اختبارِ سياجٍ آخرَ على العنقودِ نفسِه**.
 *
 * التشغيل: DATABASE_URL=postgresql://<superuser>@host/db node scripts/bench/l75-rls-clock-cost.mjs \
 *            --sizes 1000,10000,100000,1000000 --repeats 7 [--out file.json]
 */

import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import os from 'node:os';
import { harness } from '../../tests/helpers/fence-harness.mjs';

function parseArgs(argv) {
  const o = { sizes: [1000, 10000, 100000, 1000000], repeats: 7, out: null };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--sizes') o.sizes = argv[i + 1].split(',').map(Number);
    else if (argv[i] === '--repeats') o.repeats = Number(argv[i + 1]);
    else if (argv[i] === '--out') o.out = argv[i + 1];
    else throw new Error(`وسيطٌ مجهول: ${argv[i]}`);
  }
  return o;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

async function timed(client, sql, repeats) {
  await client.query(sql); // تسخين
  const ms = [];
  let rows = null;
  for (let i = 0; i < repeats; i++) {
    const t0 = performance.now();
    const r = await client.query(sql);
    ms.push(performance.now() - t0);
    rows = r.rows[0];
  }
  return { median: median(ms), min: Math.min(...ms), max: Math.max(...ms), rows };
}

const o = parseArgs(process.argv.slice(2));
const QUERIES = {
  count: 'SELECT count(*)::bigint AS n FROM state.fence_probe',
  scan: 'SELECT sum(length(v))::bigint AS n FROM state.fence_probe',
  point: 'SELECT v FROM state.fence_probe WHERE id = 1',
};
const results = [];
for (const size of o.sizes) {
  const h = await harness(`l75bench${size}`);
  try {
    await h.db.pool.query(
      `INSERT INTO state.fence_probe SELECT g, 'v' || g FROM generate_series(1, $1) g`,
      [size],
    );
    await h.db.pool.query('VACUUM ANALYZE state.fence_probe');
    await h.sovereign.command('lease_set', { lease_window_s: 120, lease_renew_s: 1 });
    await h.resume();
    const w = await h.boot('alpha');
    const worker = w.client;
    const su = await h.db.pool.connect();
    try {
      const row = { size };
      for (const [k, sql] of Object.entries(QUERIES)) {
        const a = await timed(worker, sql, o.repeats);
        const b = await timed(su, sql, o.repeats);
        if (k !== 'point' && Number(a.rows.n) !== Number(b.rows.n))
          throw new Error(`العاملُ يرى غيرَ ما يراه superuser عندَ ${size}/${k}`);
        row[k] = { worker: a, superuser: b, ratio: a.median / b.median };
      }
      const plan = await worker.query(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${QUERIES.count}`);
      row.workerPlan = plan.rows.map((r) => r['QUERY PLAN']);
      results.push(row);
      console.log(
        JSON.stringify({
          size,
          count_ms: [row.count.worker.median, row.count.superuser.median].map((x) =>
            Number(x.toFixed(2)),
          ),
          scan_ms: [row.scan.worker.median, row.scan.superuser.median].map((x) =>
            Number(x.toFixed(2)),
          ),
          point_ms: [row.point.worker.median, row.point.superuser.median].map((x) =>
            Number(x.toFixed(3)),
          ),
        }),
      );
    } finally {
      su.release();
    }
  } finally {
    await h.close();
  }
}
const env = {
  node: process.version,
  cpus: os.cpus().length,
  cpu: os.cpus()[0]?.model,
  pg: (await import('pg')).default ? 'pg' : null,
  repeats: o.repeats,
  at: new Date().toISOString(),
};
if (o.out) fs.writeFileSync(o.out, JSON.stringify({ env, results }, null, 2));
