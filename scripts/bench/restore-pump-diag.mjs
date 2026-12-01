// @ts-nocheck — أداةُ رصدٍ تُحمَّلُ مسبقاً في عمليّةِ `scripts/restore.mjs` (‏`NODE_OPTIONS=--import=<هذا الملفّ>`) لا وحدةٌ تُستدعى.
/**
 * ‏`WL-651` (‏`LIVE-78`): رصدُ الضخِّ من **داخلِ** عمليّةِ الاستعادة بلا تعديلِ `scripts/restore.mjs`.
 *
 * يلفُّ `child_process.spawn` (‏ثمّ `syncBuiltinESMExports` فيرى الاستيرادُ المُسمّى في `restore.mjs` الغلاف) فيلتقطُ
 * `psql` و`pg_restore`، ويكتبُ كلَّ `XUUX_RESTORE_DIAG_MS` (‏افتراضيّاً 200) سطرَ JSON إلى `XUUX_RESTORE_DIAG`:
 *   - ‏`psqlStdin`: `writableNeedDrain` و`writableLength` (‏ما يحبسُه node لـpsql)؛
 *   - ‏`restoreStdout`: `readableFlowing` و`readableLength` (‏ما ينتظرُ في node من خرجِ `pg_restore`)؛
 *   - ‏حالُ العمليّتين من `/proc/<pid>/stat` (‏R/S/Z…) و`wchan`، ورمزُ الخروجِ وحدثا `exit`/`close` كلٌّ بزمنِه؛
 *   - ‏طولُ طابورِ الإرسالِ والاستقبالِ لمقابسِ psql من `/proc/net/tcp` (‏بمطابقةِ inode).
 * والأحداثُ (‏`spawn`/`exit`/`close`) تُكتَبُ فورَ وقوعِها. خارجَ `npm test` وخارجَ الإنتاج.
 */

import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';

const OUT = process.env.XUUX_RESTORE_DIAG;
const EVERY = Number(process.env.XUUX_RESTORE_DIAG_MS ?? 200);

if (OUT) {
  const t0 = performance.now();
  const t = () => Math.round(performance.now() - t0);
  const write = (o) => fs.appendFileSync(OUT, `${JSON.stringify({ t: t(), ...o })}\n`);
  const procs = {};
  const procState = (pid) => {
    try {
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const state = st.slice(st.lastIndexOf(')') + 2).split(' ')[0];
      let wchan = null;
      try {
        wchan = fs.readFileSync(`/proc/${pid}/wchan`, 'utf8');
      } catch {
        /* غيرُ متاح */
      }
      return { state, wchan };
    } catch {
      return { state: 'gone' };
    }
  };
  const sockets = (pid) => {
    try {
      const inodes = new Set();
      for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
        const l = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
        const m = /^socket:\[(\d+)\]$/.exec(l);
        if (m) inodes.add(m[1]);
      }
      const out = [];
      for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
        let txt = '';
        try {
          txt = fs.readFileSync(f, 'utf8');
        } catch {
          continue;
        }
        for (const line of txt.split('\n').slice(1)) {
          const c = line.trim().split(/\s+/);
          if (c.length < 10 || !inodes.has(c[9])) continue;
          const [tx, rx] = c[4].split(':').map((h) => parseInt(h, 16));
          out.push({ local: c[1], remote: c[2], st: c[3], txQueue: tx, rxQueue: rx });
        }
      }
      return out;
    } catch {
      return null;
    }
  };
  const orig = cp.spawn;
  cp.spawn = function spawnWithDiag(cmd, args, opts) {
    const child = orig.call(this, cmd, args, opts);
    const name = /pg_restore/.test(String(cmd))
      ? 'pg_restore'
      : /psql/.test(String(cmd))
        ? 'psql'
        : null;
    if (name !== null) {
      procs[name] = { child, exit: null, closeAt: null };
      write({ ev: 'spawn', name, pid: child.pid });
      child.on('exit', (code, signal) => {
        procs[name].exit = { code, signal, at: t() };
        write({ ev: 'exit', name, code, signal });
      });
      child.on('close', (code, signal) => {
        procs[name].closeAt = t();
        write({ ev: 'close', name, code, signal });
      });
    }
    return child;
  };
  syncBuiltinESMExports();
  const timer = setInterval(() => {
    const p = procs['psql'];
    const r = procs['pg_restore'];
    if (!p && !r) return;
    write({
      ev: 'sample',
      psqlStdin: p
        ? {
            needDrain: p.child.stdin?.writableNeedDrain ?? null,
            length: p.child.stdin?.writableLength ?? null,
          }
        : null,
      restoreStdout: r
        ? {
            flowing: r.child.stdout?.readableFlowing ?? null,
            length: r.child.stdout?.readableLength ?? null,
          }
        : null,
      psql: p
        ? { ...procState(p.child.pid), exited: p.exit !== null, sockets: sockets(p.child.pid) }
        : null,
      pgRestore: r
        ? { ...procState(r.child.pid), exited: r.exit !== null, closed: r.closeAt !== null }
        : null,
    });
  }, EVERY);
  timer.unref();
  process.on('exit', (code) => write({ ev: 'tool-exit', code }));
}
