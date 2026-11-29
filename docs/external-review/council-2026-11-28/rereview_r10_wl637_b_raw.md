# مراجعةُ r10-B لـ`WL-637` — النصُّ كما وصلَ (‏منقولٌ بأمانة)

- **النموذج:** Claude Opus 5.5 (‏وكيلٌ فرعيّ `wl637_reviewer_b`، تعليماتٌ عدائيّة؛ الجهدُ المطلوبُ low وأبلغتِ المنصّةُ medium) — **مراجعةٌ متعدّدةُ النماذجِ من العائلةِ نفسِها، ليست مستقلّة**.
- **التاريخ:** 2026-11-29.
- **النطاق:** `29d111c5..17a42bfc`. لم تُعرَضْ عليه نتائجُ المراجعِ A قبلَ تسليمِ تقريره.

---

# Adversarial review — WL-637 (commit 17a42bfc, parent 29d111c5)

- Reviewer: Claude Opus 5.5 (reviewer B)
- Reasoning effort: 10 (low)
- Date: 2026-11-29
- Scope: `git diff 29d111c5 17a42bfc` in /home/user/workspace/xuux-637: scripts/restore.mjs, tests/helpers/pg-fault-proxy.mjs, tests/persistence/restore-admin-partition.test.mjs, scripts/bench/restore-tcp-fault-probe.mjs (read only, not run), docs/ops/restore-tcp-limits-2026-11-29.md, docs/RECOVERY.md. Worktree not modified. Experiments ran in /tmp/rev637_b/wt and /tmp/rev637_b/wt2, which are copies at 17a42bfc. Every DB command ran under `flock /tmp/h/dblock`.

## Verdict

I found no path that COMMITs partial data or destroys the target. The new limits work where the tests exercise them. Running the new test file against the parent code gives tests 1–3 hung (45 s) and the control passing, as the docs say. Four issues remain:

- One proven gap in bounded exit: a target created by this run, then a silent partition. The run takes about 2×STEP_TIMEOUT and leaves the target database behind.
- Several new limits have no test coverage. They survive mutation.
- Admin statement timeouts are misclassified. The query keeps running on the server.
- Evidence and some minor robustness points.

## Experiments run

1. Baseline at 17a42bfc: `node --test --test-concurrency=1 tests/persistence/restore-admin-partition.test.mjs` gave 4/4 pass in 44.8 s.
2. Mutation matrix. Runner: /tmp/rev637_b/mut/run.sh. Logs: /tmp/rev637_b/mut/*.log. Each mutation is one edit to restore.mjs:

| Mutation | Result (tests 1..4) | Killed? |
| --- | --- | --- |
| parent restore.mjs (29d111c5) | not ok, not ok, not ok, ok (all three are "معلّقةٌ 45000 ms") | the claim holds |
| M2: no `stream.destroy()` in closeAdmin | not ok, ok, ok, ok | killed |
| M3: watchdog ignores `writableNeedDrain` | ok, ok, ok, not ok | killed (by the control test) |
| M10: no `connectionTimeoutMillis` | ok, not ok, ok, ok | killed |
| M1: no `SERVER_TCP_LIMITS` in lockTarget | 4× ok | survives (the docs admit this) |
| M4: no pool `query_timeout`/`keepAlive` | 4× ok | survives |
| M5: no lock-query `query_timeout` | 4× ok | survives |
| M6: watchdog kills only pg_restore, not psql first | 4× ok | survives |
| M9: no `drain` → markProgress | 4× ok | survives |

3. EXP-B (/tmp/rev637_b/wt2/tests/persistence/exp-b.test.mjs, log /tmp/rev637_b/expb.log). Setup: a fresh target name that does not exist yet, so this run creates it. Through the fault proxy, `severOn('COPY ', {mode:'stall', thenStallAll:true})` cuts all traffic during the pump. Env: `RESTORE_STEP_TIMEOUT_MS=15000`, other limits as in LIMITS_ENV. Output:
```
EXP {"firedAt":338,"ms":40315,"code":1,"hung":false,"stderr":"⛔ [RESTORE_COMMAND_FAILED] ... لا ردَّ من الخادمِ خلالَ 15000 ms ... — لا COMMIT: الهدفُ كما كان."}
EXP target exists after: 1
```

## Findings

### B1 — medium — PROVEN: a target created by this run makes the failure path take ~2×STEP, and the target database is left behind
- Location: scripts/restore.mjs:765-769 (`dropCreatedTarget(admin, …).catch(() => undefined)`) together with :724 (`query_timeout: STEP_TIMEOUT_MS` on the admin pool).
- Mechanism:
  - The pump fails on a silent partition, so psql times out after STEP or after the TCP limits.
  - The catch path then runs `dropCreatedTarget` on the admin connection, which is just as partitioned. Its first query waits for the full pool `query_timeout` (STEP).
  - closeAdmin then adds another 5 s.
- Measured: 40.3 s at STEP = 15 s, which is ≈ 15 + 15 + 5 plus setup. With the defaults (600 s) this is roughly 10–20 minutes, depending on whether psql dies by tcp_user_timeout (60 s) or by STEP.
- The created database still exists afterwards ("target exists after: 1"). The tool still prints "الهدفُ كما كان", which is false here: the target did not exist before the run.
- The docs' "tool exits at 20.3 s" (RECOVERY.md table, ops doc) was measured only on a pre-existing target (`--force` on a 1500-row target). It should not be read as a general bound.
- Suggested fix: run the cleanup drop with a short dedicated timeout (for example SETTLE_TIMEOUT_MS). Also change the message when a created database could not be dropped.
- Before this commit that path hung indefinitely, so this is a gap in the fix, not a regression.

### B2 — medium — PROVEN (mutation): most of the new limits have no test coverage
- M1, M4, M5, M6 and M9 all survive the new test file:
  - M1 (server SET tcp_*): the docs acknowledge this; its only evidence is the manual iptables probe.
  - M4 (pool `query_timeout`, `keepAlive`): untested.
  - M5 (`query_timeout` on the advisory-lock query): untested.
  - M6: the claimed ordering "psql first so COPY is not finished with partial data" (restore.mjs:932-934) is untested. Separately, that comment's rationale is weak: SIGKILL of either process cannot produce a COMMIT, because COMMIT is only sent later in the code and the throw at :942 comes first.
  - M9: the `drain` hook is redundant with `data` events. After a drain the pipe resumes and `data` fires immediately.
- The RECOVERY.md row "حدُّ كلِّ عبارةٍ على وصلةِ الإدارة … الأداةُ تخرجُ (مقيس: 20.3 ث)" credits the exit to the statement limit. In the probe, the exit at 20.3 s is psql dying (15.2 s) plus the 5 s closeAdmin bound (M2). No admin statement was in flight. No measurement or test shows the per-statement limit having any effect.

### B3 — low — PROVEN (code reading of pg 8.23): admin statement timeouts are misclassified and leave the query running
- Location: restore.mjs:289-307 and :724. Library behaviour: node_modules/pg/lib/client.js:702-731.
- node-pg's `query_timeout` only fails the JS promise. A query that was already sent is neither cancelled nor dropped on a non-pipelined client: `index === -1`, so the client just calls `_pulseQueryQueue()`. The server keeps running it.
- Consequences:
  - (a) If the lock query hits its client timeout (lock timeout + STEP), the user gets `⛔ [RESTORE_UNEXPECTED] Query read timeout` (main at :1146). It does not get ADMIN_UNREACHABLE or TARGET_BUSY. Only the connect path got classified.
  - (b) If `CREATE DATABASE` in ensureDatabase hits its timeout, the error surfaces with `created` unknown. The server may still create the database afterwards, and nothing drops it (hypothetical).
- In practice the server-side `lock_timeout` (30 s) always fires before the client timeout (630 s) on a live link, so (a) only happens on a silent network.

### B4 — low — HYPOTHETICAL: the advisory lock can now be lost mid-restore without the tool noticing
- The admin session is idle throughout the pump. With `tcp_keepalives_*` plus `tcp_user_timeout` set on the server, a partition of about TCP_USER_TIMEOUT now makes the server end the admin backend and release the lock. Before this commit that took ~2 h.
- The psql backend obeys the same limits, but on separate timer ticks (5 s keepalive granularity versus RTO backoff on the client). A partition that heals in that window can leave the restore transaction alive while its lock is gone.
- `admin.on('error', () => undefined)` swallows the loss, and nothing re-checks that the lock is still held before COMMIT.
- Data safety is still carried by A's AccessExclusive locks: a concurrent restore B blocks on them, and `DROP DATABASE` without FORCE refuses while connected. So I see no partial commit and no destroyed target. The WL-627 promise that "the lock is held for the whole restore" is weakened, though.
- Cheap mitigation: before COMMIT, run `SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()…` on the admin connection, with a short timeout.

### B5 — low — HYPOTHETICAL: the watchdog uses wall-clock time
- Location: restore.mjs:918-929 (`Date.now()`).
- An NTP or VM clock step forward of at least PUMP_STALL_TIMEOUT_MS kills a healthy pump. A step backward delays detection.
- The outcome is safe (rollback with RESTORE_COMMAND_FAILED), but it is a false failure. Use `performance.now()` or `process.hrtime`.

### B6 — info — watchdog false positives on slow restores: none found (reasoning, plus the control test)
- psql busy on a long statement only blocks pg_restore once the 64 KB pipe plus the 16 KB writable buffer fill. At that point `writableNeedDrain` is true and the watchdog skips.
- If the remaining output is smaller than that, pg_restore finishes writing, exits, and `restoreExit` clears the interval.
- So legitimate psql-side slowness cannot trip the watchdog. The control test proves the full-pipe case; M3 kills it.
- The only legitimate trigger left would be pg_restore itself producing nothing for ≥ STEP (600 s), for example skipping data in a huge archive without offsets. That is unlikely.
- The reverse is not covered, as designed: the watchdog never fires under backpressure. A pump statement that waits forever on a lock (pg_dump output sets `lock_timeout = 0`) is still unbounded. That is pre-existing.
- Race with COMMIT: none. The interval is cleared right after `await restoreExit`, the `stalledMs` check throws before any later step, and COMMIT is sent much later.

### B7 — info — closeAdmin
- closeAdmin is correct in the cases I could see:
  - It resolves immediately if the stream is already destroyed.
  - Otherwise it waits on 'end' and destroys after 5 s.
  - The timer is cleared on every path.
  - `pool.end()` resolves at once after `release(true)`, because `_remove` drops the client synchronously.
- On the healthy path it adds no delay (baseline test 4 passes in about 9 s).

### B8 — info — evidence
- The raw probe JSONs (docs/external-review/evidence/restore-tcp-limits-2026-11-29/*.json) and the ops-doc paragraph that references them are untracked or uncommitted in the worktree. They are not part of 17a42bfc, so at this commit the measured numbers have no committed raw data behind them.
- I read the untracked files. The numbers match the doc:
  - blackhole-pump after: tool 20269 ms, lock 15216 ms.
  - before: hung, SIGKILL at 239814 ms, lock null.
  - mutation without server limits: tool 20428 ms, lock null.
  - connect: 129542 ms before, 30176 ms after.
- Each is a single run with `RESTORE_TCP_USER_TIMEOUT_MS=10000`. The doc states this honestly. Release timing with the default of 60000 ms was not measured.

### B9 — info — tests are timing-sensitive but have wide margins
- `r.ms < 20_000` sits against a 3 s connect limit. The control test needs `r.ms > 6_000` while the pump stall limit is 3 s.
- Under a loaded CI the control test could fail if pg_restore startup plus `pg_sleep(6)` interact with the 1 s tick. I saw no flakes in 9 runs of the file.
