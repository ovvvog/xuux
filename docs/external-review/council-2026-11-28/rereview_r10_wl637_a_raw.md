# مراجعةُ r10-A لـ`WL-637` — النصُّ كما وصلَ (‏منقولٌ بأمانة)

- **النموذج:** Claude Opus 5.5 (‏وكيلٌ فرعيّ `wl637_reviewer_a` في Perplexity Computer؛ الجهدُ المطلوبُ high وأبلغتِ المنصّةُ medium، وكتبَ المراجعُ في تقريرِه «10 (low)») — **مراجعةٌ متعدّدةُ النماذجِ من العائلةِ نفسِها، ليست مستقلّة**. طُلِبَ gemini_4_carbon (‏عائلةٌ أخرى) وclaude_opus_5_5_fast فرفضتْهما المنصّة «غيرُ متاح».
- **التاريخ:** 2026-11-29.
- **النطاق:** `29d111c5..17a42bfc` (‏قبلَ إعادةِ التأسيسِ على `b8f95b93`). لم تُعرَضْ عليه نتائجُ مراجعٍ آخر.

---

# Review of commit 17a42bfc (WL-637) — reviewer A

- Reviewer model: Claude Opus 5.5 (Perplexity Computer subagent); reasoning effort: 10 (low)
- Date: 2026-11-29
- Scope: `git diff 29d111c5 17a42bfc` in `/home/user/workspace/xuux-637` (branch `wl-637-restore-admin-conn`): `scripts/restore.mjs`, `tests/helpers/pg-fault-proxy.mjs`, `tests/persistence/restore-admin-partition.test.mjs`, `scripts/bench/restore-tcp-fault-probe.mjs`, `docs/ops/restore-tcp-limits-2026-11-29.md`, `docs/RECOVERY.md`, `docs/ROOT_OF_TRUST.md`.
- Method: worktree untouched. Exported both commits to `/tmp/rev637_a/{new,old}` (plus the gitignored compiled `src/**/*.mjs` build outputs, node_modules symlinked). All DB commands ran under `flock /tmp/h/dblock`. The iptables probe was not run.

## Verdict

The change does what it says for the scenarios it tests, and I found no path that COMMITs partial data or drops the wrong target. Main gap: the pump can still hang without limit when psql waits for a server reply that never comes over a TCP path that stays alive. The watchdog deliberately ignores backpressure, nothing else times the pump, and the ops doc says this case is covered (F1, proven). The other findings are low or info: test gaps shown by surviving mutants, wall-clock use, error labels, process leaks in the test harness, and hazards in the probe tool.

## What I verified (positive evidence)

| Check | Result |
| --- | --- |
| New test file on 17a42bfc | 4/4 pass (22.6 s, 6.0 s, 7.0 s, 9.2 s) — `/tmp/rev637_a/run-new.log` |
| New test file + new proxy on 29d111c5 code | tests 1–3 fail with `hung` at 45 s, test 4 (control) passes — matches the RECOVERY.md claim — `/tmp/rev637_a/run-old.log` |
| Regression: `restore-stall.test.mjs` (proxy `allowHalfOpen` semantics changed) | 4/4 pass |
| Regression: `restore-target-ownership.test.mjs` (WL-627 lock) | 5/5 pass |
| Evidence JSON (untracked in worktree) vs. doc numbers | 20 269 / 15 216 ms, 30 176 ms, 129 542 ms, 25/251 ms, -172/-171, mutation lock=null all match the doc |

Mutation results (`/tmp/rev637_a/mut.py`, `runmut.sh`, logs `mut-*.log`):

| Mutant | Killed? |
| --- | --- |
| M1 remove `writableNeedDrain` guard | killed (test 4) |
| M2 remove `stream.destroy()` in closeAdmin | killed (test 1) |
| M3 remove Pool `query_timeout` | **survived** |
| M4 remove `SERVER_TCP_LIMITS` in `lockTarget` | **survived** (acknowledged in the docs) |
| M5 remove `drain` → `markProgress` | **survived** |
| M6 watchdog kills only pg_restore (not psql) | **survived** (still fails closed, target unchanged) |

## Findings

### F1 — medium — Pump is still unbounded when psql waits for a reply on a TCP path that stays alive; the ops doc overclaims coverage (proven)

- Code: `scripts/restore.mjs:929` `if (child.stdin.writableNeedDrain || idle < PUMP_STALL_TIMEOUT_MS) return;`. During the pump no `PsqlSession` step timer runs: `mark()` is the only timed call, and the pump is a plain `pipe`.
- Doc: `docs/ops/restore-tcp-limits-2026-11-29.md:37`. For a middlebox that keeps its TCP segment alive and swallows bytes, the doc says "here the pump watchdog (`RESTORE_PUMP_STALL_TIMEOUT_MS`), the step limit and the COMMIT-ack limit [cover it]".
- Mechanism: psql sends one statement (for example `COPY … FROM stdin`) and waits for the server's reply. While waiting, it stops reading stdin. If more than about 80 KB of pg_restore output remains (64 KiB pipe plus 16 KiB HWM), `writableNeedDrain` stays true for good. The watchdog treats that as legitimate backpressure, so it never fires. TCP keepalive and `tcp_user_timeout` never fire either, because the peer ACKs. The same applies to a real server-side wait during the pump: pg_restore's text output sets `lock_timeout = 0` and `statement_timeout = 0`. In both cases the admin session holds the advisory lock throughout, so every other restore gets `RESTORE_TARGET_BUSY`.
- Experiment: `/tmp/rev637_a/exp/tests/persistence/rev-middlebox.test.mjs`, run on the 17a42bfc code. Source is `l78Source(..., {bodyRepeat: 3000})`. The proxy uses `severOn('FROM stdin', {mode:'stall'})`. Limits: STEP 8000, PUMP_STALL 3000, COMMIT_ACK 4000, CONNECT 3000, IDLE 3000. Output:
  `RESULT {"fired":true,"hung":true,"code":null,"ms":90008,"err":""}`. The tool had to be SIGKILLed at 90 s. Target unchanged afterwards (asserted).
- This hang existed before the commit, and the watchdog cannot tell this case apart from a legitimately long statement. That is a design limit, but the new doc text says it is covered. Fix options: (a) state in the ops doc and RECOVERY.md that a reply stall with backpressure has no bound; or (b) add an optional total pump deadline, or a "no psql stdin progress for N ms" bound while psql is blocked. Even (b) cannot tell a real long statement from a dead one, so make it opt-in or large.

### F2 — low — Several new mechanisms are not covered by the automated tests (proven by mutation)

- M3: removing the Pool-wide `query_timeout: STEP_TIMEOUT_MS` (`restore.mjs:724`) passes all 4 tests. The per-statement client limit on admin queries (`SET …`, `ensureDatabase`, the lock query's own `query_timeout`) is never tested.
- M5: the `drain` progress mark is not tested. M6: "kill psql first" is not tested. M6 is harmless in practice, because closing stdin without a `COMMIT` still aborts.
- M4: server-side limits are invisible through the proxy, as the docs honestly say. Their only evidence is one manual run per scenario that is not committed (see F9).

### F3 — low — Watchdog uses the wall clock (hypothetical)

- `restore.mjs:918,922,928` use `Date.now()`. A forward NTP step or a VM or laptop suspend of at least `PUMP_STALL_TIMEOUT_MS` makes `idle` jump. A healthy restore is then killed within about 1 s of resuming. It fails closed (no COMMIT), so this costs availability only. Use `performance.now()` or `process.hrtime.bigint()`.

### F4 — low — Admin-query client timeouts are not named or classified (hypothetical, from pg 8.23 source)

- pg's `query_timeout` raises a code-less `Error('Query read timeout')` (`node_modules/pg/lib/client.js:707`). It does not cancel the server statement, and the query stays active on the connection. In `lockTarget` and `ensureDatabase`, this reaches `main` as `⛔ [RESTORE_UNEXPECTED] Query read timeout` (`restore.mjs:1146`).
- On `CREATE DATABASE`, the server may still finish after the client gives up. `ensureDatabase` then throws before returning `created`. The database is left behind with no message saying it may have been created, and the WL-624 "created ⇒ drop" cleanup does not apply. Also, `dropCreatedTarget` after a timed-out admin statement queues behind the still-active query.
- Suggestion: map these to a named code. Where possible, say whether the target may have been touched.

### F5 — low — `RESTORE_ADMIN_UNREACHABLE` is detected by matching a regex on the message (`restore.mjs:735-741`)

- The check is `code === undefined && /timeout/iu.test(error.message)`. It depends on the exact wording of pg-pool ("timeout exceeded when trying to connect") and pg ("Connection terminated due to connection timeout"). A wording change in a pg upgrade silently falls back to the raw error. That is fail-safe, but the label is lost. Test 2 does pin the current behaviour.
- The label also covers "reachable but slow startup/auth" (for example external auth near `authentication_timeout`), which is not really "unreachable". The claim "target not touched" stays true.
- Safer: track the timeout yourself, for example a flag set by your own `setTimeout` around `connect()`.

### F6 — low/info — The connect limit applies only to the admin connection (hypothetical)

- The psql session URL (`restore.mjs:836-845`) adds keepalives and `tcp_user_timeout` but no `connect_timeout`. A silent network between admin connect and psql connect is bounded only by the `BEGIN` mark's step timeout (default 600 s), not by `RESTORE_CONNECT_TIMEOUT_MS` (30 s). The docs present the connect limit as general. Add `connect_timeout` to `sessionUrl` (libpq uses seconds) for consistency.

### F7 — low — The test harness leaks grandchild processes on failure (proven)

- `restore-admin-partition.test.mjs:71`: `runCli` SIGKILLs only the CLI process. On a regression, which is exactly when the deadline fires, psql and the wrapped `pg_restore` are orphaned. After the old-code run I found `25466 ppid=1 etime 03:33 sleep 600`, left by test 3's wrapper, and killed it. The sandbox also reported "stopped background processes this command left running".
- DB sessions are cleaned up by `DROP DATABASE … WITH (FORCE)`, but the processes outlive the test. Spawn the CLI with `detached: true` and use `process.kill(-pid, 'SIGKILL')`, or kill the process tree.

### F8 — low — Probe tool hazards (`scripts/bench/restore-tcp-fault-probe.mjs`, code reading; not run)

- There is no `SIGINT`/`SIGTERM` handler. `blackholeOff()` runs only in `finally` and in the `main().catch`, so Ctrl-C during `blackhole-*` leaves the two `iptables -j DROP` rules for 127.0.0.2 in place.
- `kill-pump` runs `sudo kill -9 <backend>` (line ~247). That makes the postmaster crash-restart every backend on the instance, not just the probe's (the script's own comment says so). The maintenance section of the ops doc warns only that the firewall is changed. It should also warn that kill-pump restarts the whole cluster.

### F9 — info — Evidence and documentation accuracy

- The raw JSON evidence and the doc paragraph pointing to it are uncommitted changes in the worktree (`git status`: `M docs/ops/…`, `?? docs/external-review/evidence/restore-tcp-limits-2026-11-29/`). As committed in 17a42bfc, the numbers in the doc have no artifact behind them.
- The numbers I checked do match the JSON. `before-terminate-pump.json` lists `["terminate-pump","blackhole-pump"]` but contains only one result; the doc's "before blackhole-pump" figure comes from a separate run (`r2`). Every scenario is a single run, which the doc says.
- All server-side measurements use `RESTORE_TCP_USER_TIMEOUT_MS=10000`. With the default 60000, `TCP_USER_TIMEOUT` overrides `keepalives_count`, so lock release after a silent partition should be around 60–70 s, not 15 s. RECOVERY.md labels its 15.2 s figure "with limit 10000", which is accurate. A reader may still assume about 15 s by default, so state the expected default.
- RECOVERY.md "on the code before, the first three hang and the control passes": verified (see the table above). ROOT_OF_TRUST 287 test files: verified with `find tests -name '*.test.mjs' | wc -l` → 287.

### F10 — info — Possible loss of the advisory lock is never re-checked (hypothetical)

- With server keepalives on the admin session, the server can end that session and release the WL-627 lock after about 25–60 s of silence. The tool never checks that it still holds the lock before `COMMIT` or `dropCreatedTarget`.
- On a shared network path, psql's session dies too, so in practice this is benign. `dropCreatedTarget` is by oid and without FORCE, which limits the damage. Noted for completeness.

## Transaction and rollback safety (no defect found)

- The watchdog runs only between pg_restore spawn and exit and is cleared before any COMMIT. `commitSent` stays false on every watchdog path, and the `catch` settles the xid and then throws, so no COMMIT is sent.
- Even M6, where psql gets EOF mid-COPY instead of SIGKILL, leaves the target unchanged: the test asserts `l78TargetImage` equality.
- `closeAdmin` destroying the socket happens only after `restoreInOneTransaction` has returned or thrown, so the lock can no longer protect anything in flight.
- `SERVER_TCP_LIMITS` interpolates only `envMs`-validated integers, and `lock_timeout` is regex-validated: no injection.
