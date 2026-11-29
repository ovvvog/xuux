# إعادةُ مراجعةٍ r10-C لإصلاحاتِ `WL-637` — النصُّ كما وصلَ (‏منقولٌ بأمانة)

- **النموذج:** Claude Opus 5.5 (‏وكيلٌ فرعيّ `wl637_rereviewer_c`؛ طُلِبَ claude_sonnet_5_5 ثمّ claude_opus_5_5_fast فرفضتْهما المنصّة «غيرُ متاح»؛ الجهدُ المطلوبُ high وأبلغتِ المنصّةُ medium) — **مراجعةٌ متعدّدةُ النماذجِ من العائلةِ نفسِها، ليست مستقلّة**.
- **التاريخ:** 2026-11-29.
- **النطاق:** `2b189ba4` و`f06add01` في سياقِ `origin/wl-532-533-integration..f06add01`. لم تُعرَضْ عليه تقاريرُ A وB.

---

# WL-637 re-review C — fix commits 2b189ba4, f06add01

- Reviewer model: Claude (Anthropic), Opus family. The session reports the orchestrator as Claude Opus 5.5; I can't independently verify the exact version of this sub-agent.
- Date: 2026-11-29
- Scope: `git show 2b189ba4 f06add01`, read against `origin/wl-532-533-integration..HEAD` for scripts/restore.mjs, tests/persistence/restore-admin-partition.test.mjs, tests/helpers/pg-fault-proxy.mjs, config/db-connection-map.yaml, docs/RECOVERY.md, docs/ops/restore-tcp-limits-2026-11-29.md, plus the probe signal handler. I did not read prior reviewers' reports.
- What I ran:
  - The full test file on HEAD under flock: 5/5 pass in 83 s. B1 printed `ms=35300`.
  - A mutation in a throw-away copy at /tmp/rev637_c/wt. The repo was not touched.
  - Logs: /tmp/rev637_c/test1.log and /tmp/rev637_c/mut1.log.

## Answers to the three specific questions

- **Can a path drop a database this restore did not create?** No new path. `dropCreatedTarget` still runs only when `created && oid !== null && !unknown`, and the drop is still guarded by the oid. The new bound can only make a drop give up; it never causes one. The existing TOCTOU window remains: oid check by SELECT, then `DROP … ` by name, against actors that are not restores (see I-1).
- **Can a path report success after a partial commit?** Not introduced by these commits. `COMMIT_OUTCOME_UNKNOWN` is still excluded from the drop. On the "transaction changed" path, the partly committed database is still dropped if this run created it (pre-existing, I-2).
- **Can the advisory lock be held indefinitely?** Not via a direct TCP path. `closeAdmin` destroys the socket after 5 s, and the server-side `tcp_user_timeout` (set before the lock) frees it. It can be held indefinitely through a middlebox that keeps the server leg healthy. The docs already state this; with nothing else to bound it, it remains an accepted limit (I-3).

## Findings

### M-1 — The B1 test does not check the property in its title. A mutation that brings back the old bound passes. (medium, proven)
- Location: tests/persistence/restore-admin-partition.test.mjs:181-208; scripts/restore.mjs:827-831.
- Evidence:
  - The test title says "حذفُه بحدِّ الحسمِ لا حدِّ الخطوة" (the drop is bounded by the settle timeout, not the step timeout). The timing is never asserted (comment at :207, "الزمنُ لا يُؤكَّد").
  - Mutation: `query_timeout: SETTLE_TIMEOUT_MS` → `query_timeout: STEP_TIMEOUT_MS` in `bounded`.
  - Result: `ok 2 - … B1 …` with `# WL-637 B1 ms=40277`, against `ms=35300` on HEAD. That 40.3 s matches the "before fix" figure in docs/ops/restore-tcp-limits-2026-11-29.md:65.
  - So the only change that turns the test red on 17a42bfc is the message text, not the bound. `CLI_DEADLINE_MS = 45_000` sits above both 35.3 s and 40.3 s.
- Impact: the bounded-drop half of the fix has no automated regression guard. Two fixes would work:
  - assert `r.ms < STEP+SETTLE+close` with margin, or
  - make the difference larger (e.g. `RESTORE_STEP_TIMEOUT_MS=30000`) and assert `ms < 30000 + 15000`.

### M-2 — The docs claim a 10 s drop bound; the real worst case is about 20 s, and the "not dropped" message can be wrong. (medium/low, proven by code; the wrong-message case is suspected)
- Location: scripts/restore.mjs:825-839; docs/RECOVERY.md:650; docs/ops/restore-tcp-limits-2026-11-29.md:66.
- Evidence:
  - `dropCreatedTarget` runs two statements one after the other, each with `query_timeout: SETTLE_TIMEOUT_MS`: the SELECT, then the DROP.
  - If the SELECT returns and the DROP stalls, the total is about 2×10 s, not "بحدِّ الحسمِ (‏10 ث)".
  - pg 8.23 `query_timeout` only rejects the client promise; it does not cancel anything on the server. node_modules/pg/lib/client.js:706-729: "Query already sent … do nothing if query completes".
  - So a DROP that is slow but in flight (for example, a 5 s wait in `CountOtherDBBackends` plus I/O, or a partition that heals) can still complete on the server. Meanwhile the tool prints the definite "أنشأتْها هذه الاستعادةُ ولم تُحذَف" (created by this restore and not dropped).
- Impact: this errs on the safe side (the operator finds nothing to drop), but the message overclaims. Suggested wording: "may not have been dropped". Either bound the two statements together, or document 2×.

### L-1 — The wrapped error message contradicts itself. (low, proven)
- Location: scripts/restore.mjs:776-780.
- Evidence: actual stderr from the run: `⛔ [RESTORE_COMMAND_FAILED] فشلت استعادةُ pg_restore … — لا COMMIT: الهدفُ كما كان. — لكنّ قاعدةَ الهدفِ «…» أنشأتْها هذه الاستعادةُ ولم تُحذَف (Query read timeout): الهدفُ ليسَ كما كان …`
- Both "الهدفُ كما كان." (target unchanged) and "الهدفُ ليسَ كما كان" (target changed) appear in one line. Any operator tooling or runbook that greps for "الهدفُ كما كان" will misclassify it.
- The test's guard `/الهدفُ كما كان\.?\s*$/u` (:206) has no `m` flag and only checks the end of the string, so it cannot catch this. Suggest removing the inner claim when rewrapping.

### L-2 — The rewrap changes the error class and code for non-Restore errors. (low, proven by code)
- Location: scripts/restore.mjs:775.
- Evidence: `const code = error instanceof RestoreError ? error.code : RESTORE_ERRORS.COMMAND_FAILED;`. `namedFailure` passes `BackupError` through unchanged (restore.mjs:689). On a failed drop, a `BackupError` (e.g. a digest or manifest code) becomes `RESTORE_COMMAND_FAILED` and its original code is lost.

### L-3 — The B1 test does not verify that "not dropped" is true. (low, proven by reading)
- Location: tests/persistence/restore-admin-partition.test.mjs:203-221.
- Evidence: the test asserts only the message. It never queries `pg_database` for `name` before the `finally` cleanup drops it with FORCE. A regression that drops the database but prints the "not dropped" message would pass.

### L-4 — B1 timing margin and flakiness. (low, suspected)
- Evidence: HEAD run took 35.3 s against a 45 s hang deadline. That is about 15 s from the step timeout, 10 s from the settle timeout, 5 s from the close bound, and about 5 s of fixture and boot time. On a slower or loaded 2-vCPU CI runner, boot jitter of more than about 10 s would report a false "hung". The other tests have far more headroom (23 s, 6 s, 7 s, 9 s).

### L-5 — Side effects of process-group isolation in tests. (low, suspected)
- Location: tests/persistence/restore-admin-partition.test.mjs:51-87.
- Evidence: with `detached: true` the CLI and its psql/pg_restore children leave the terminal's foreground group. If the test runner is interrupted (Ctrl-C, or the runner is killed by a CI timeout), they get no SIGINT/SIGHUP and outlive it, keeping a session and the advisory lock until the server limits fire. The group is killed on child `close`, but there is no `process.on('exit')` or signal hook.
- Also, the unconditional `killGroup()` on `close` silently removes orphaned psql/pg_restore processes. If a regression made the CLI exit while leaving its children running, the tests would hide it instead of detecting it.

### L-6 — Probe signal handler. (low, proven by code; lab-only)
- Location: scripts/bench/restore-tcp-fault-probe.mjs:411-417.
- Evidence: `process.once(signal, () => { blackholeOff(); process.exit(130); })`.
  - It exits with 130 for every signal (SIGTERM should be 143).
  - It does not kill the spawned restore CLI (`spawn(` at :182) or drop the `probe_l78_*` databases. An interrupted run leaves an orphaned restore and lab databases.
  - The firewall cleanup, which was the stated goal, is handled.

### L-7 — Evidence provenance. (low/info, proven)
- docs/ops/restore-tcp-limits-2026-11-29.md:66 says B1 is "أحمرُ على `17a42bfc`" (red on 17a42bfc). `git merge-base --is-ancestor 17a42bfc HEAD` fails: that commit is not in branch history (it appears to be a pre-rebase twin of 1d7e430d), so it may be garbage-collected later. Cite 1d7e430d instead.
- after-all.json has no commit SHA. It was produced before 2b189ba4 changed restore.mjs (connect_timeout, drop bound), so the "after" column is not measured on HEAD. For these scenarios that likely doesn't matter, because the probe uses an existing target and the drop path never runs. Still, the docs don't say so.
- docs/RECOVERY.md:654 says "خمسة؛ الخامسُ «B1»" (five tests, the fifth being B1), but B1 is the second test in the file. The same paragraph's "الثلاثةُ الأولى معلّقةٌ" (the first three hung) on old code now covers a different set, and B1 on pre-WL-637 code was not shown to hang.

### I-1 — Pre-existing TOCTOU between the oid check and DROP by name. (info, suspected)
- scripts/restore.mjs:833-838: the SELECT by name and oid, then `DROP DATABASE IF EXISTS <name>`.
- The advisory lock only excludes other restores. A non-restore actor that drops and recreates the same name inside that window gets its database dropped. The window is unchanged by these commits, apart from now being bounded.
- Fix: check and drop in one round trip (a DO block is impossible for DROP DATABASE), or re-check the oid after a failed drop. At minimum, document it.

### I-2 — Pre-existing: a partly committed, self-created database is dropped. (info)
- On "تبدّلت معاملةُ الاستعادة … ما قبلَه قد التُزِم. افحصِ الهدفَ يدوياً" (the restore transaction changed and earlier work was committed; inspect the target manually) with `created=true`, the drop runs and removes the committed data, while the message tells the operator to inspect the target.
- This arguably returns to the "absent" prior state, but the message no longer matches reality. Not introduced here.

### I-3 — The lock can be held indefinitely through a middlebox. (info, documented)
- The docs (ops :45-48) correctly say that TCP limits only govern the segment each side sees. Behind a NAT or proxy that keeps the server leg healthy, the server keeps the session and lock after the client destroys its socket.
- The lock is not provably released in that setup. This is acceptable as a stated limit.

### I-4 — `connect_timeout` details. (info)
- scripts/restore.mjs:865: `Math.max(2, ceil(ms/1000))` is correct for libpq, whose minimum is 2 s.
- libpq applies `connect_timeout` per host or address, so `localhost` resolving to ::1 and 127.0.0.1, or multi-host URLs, can take N× the bound.
- A user-supplied `connect_timeout` in the URL wins (the `has(key)` guard). That is good, but it means the "same bound for both connections" claim (RECOVERY.md:652) holds only when the user hasn't set one.

### I-5 — Watchdog on `performance.now()`. (info, no defect)
- scripts/restore.mjs:941-960: monotonic and immune to wall-clock jumps.
- Suspend and resume on Linux do not advance CLOCK_MONOTONIC, so there are no spurious kills after sleep.
- `Math.round` only affects the message.
- The documented gap remains: backpressure with a healthy TCP connection and a silent server means no bound (F1).

### I-6 — closeAdmin. (info, no defect found)
- The 5 s race, then `stream.destroy()`, is sound.
- A `query_timeout`'d query left in flight on the admin client does not block release, and the 5 s bound covers it.
- The success path is unaffected.
