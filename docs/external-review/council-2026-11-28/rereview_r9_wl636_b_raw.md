# مراجعةُ r9-B لـ`WL-636` — النصُّ كما وصلَ (‏منقولٌ بأمانة)

- **النموذج:** Claude Opus 5.5 (‏وكيلٌ فرعيّ `wl636_reviewer_b`، تعليماتٌ عدائيّة؛ الجهدُ المطلوبُ low وأبلغتِ المنصّةُ medium) — **مراجعةٌ متعدّدةُ النماذجِ من العائلةِ نفسِها، ليست مستقلّة**.
- **التاريخ:** 2026-11-29.
- **النطاق:** `29d111c5..9499ed43`. لم تُعرَضْ عليه نتائجُ المراجعِ A قبلَ تسليمِ تقريره.

---

# Adversarial review: commit 9499ed43 (WL-636, branch wl-636-sup06-ipc-epipe)

- Reviewer: Perplexity Computer, Claude Opus 5.5 (reviewer_b). This is the same model family as the implementer, so it does not count as an independent review.
- Date: 2026-11-29
- Scope: `git show 9499ed43`, meaning `tests/helpers/fence-harness.mjs` (L75_SEND_SRC / L75_WORKER_SRC), `tests/fence/l75-worker-send.test.mjs`, SUP-06 (`tests/fence/fence-lifecycle.test.mjs` ~1639-1760), the worker spawn in `scripts/fence-lab.mjs supervise`, the worker-side code in `src/fence/db-fence.mjs`, the Node v20 `child_process` IPC send path, WL-636 (top of `docs/roadmap/05-work-log.md`), the LIVE-75 row append in `docs/roadmap/06-debt-register.md`, and the PROJECT_STATUS and HANDOFF headlines.
- Constraints followed: read-only on the repo, no PostgreSQL tests, scratch files only in /tmp/rev_b. Environment: Node v20.20.2, 2 vCPU, with a concurrent validation run on the box (load average 2-3.5).

## Verdict

- **Mechanism: confirmed.** In Node 20, `process.send(m)` without a callback, called after the parent has died but before EOF is processed, emits an `'error'` event on `process` via nextTick. `try/catch` cannot catch it, so the worker exits with code 1.
- **Fix: correct and sufficient for this mechanism.** I measured it in a loop shaped like SUP-06: the old send died 3 times out of 250, the new send 0 out of 100.
- **Causation of the original SUP-06 failure: plausible but not proven.** The documents claim it as fact.
- **Main defect: the new regression test is itself timing-flaky.** It fails, proven, when worker start-up is about 85 ms slower than on an idle box. The failure mode is "window not made" (connected=false). It fails loudly, never falsely green. The documents also call the reproduction "deterministic", which it is not.

## Findings

### F1: the regression test is timing-flaky under load (HIGH, proven)

- **Where:** `tests/fence/l75-worker-send.test.mjs:48` (the parent kills itself at a fixed 200 ms), `:34` (the worker waits 50 ms before blocking), `:26` (a 600 ms busy-wait).
- **What the test needs:** the parent must die after the worker's event loop is already blocked. So worker start-up plus 50 ms must be under 200 ms, which means start-up has to stay under about 150 ms.
- **Baseline here:** worker start-up for `--input-type=module -e` is about 61-69 ms (10 samples, `/tmp/rev_b/st.mjs`).
- **If start-up is slower:** the parent dies before the busy-wait begins. The worker's event loop processes EOF first, so it prints `connected=false` and both tests fail with «النافذةُ لم تُصنَع».
- **Evidence:**
  - With an injected start-up delay (`NODE_OPTIONS=--require /tmp/rev_b/slow.cjs`, worker only):
    - 0 ms: 2 of 2 pass.
    - 100, 160 and 250 ms: 0 of 2 pass, with `connected=false`.
  - Without injection, 4 copies in parallel × 3 rounds: 8 of 12 runs had failing subtests, all with `connected=false` (`/tmp/rev_b/par_*.txt`).
  - My first 3 serial runs, with the validation run loading the box: 0/2, 1/1, then 2/0. Outputs were not captured, but the pattern matches the above.
  - 20 serial runs on a quieter box: 20 of 20 passed.
- **Mitigating factor:** `test:suite` uses `--test-concurrency=1`. Even so, the pre-push hook and CI share the CPU with PostgreSQL, and WL-635 itself reports a slower runner. A test added to explain a flake now introduces its own flake.
- **Fix:** take the timing out of the start-up path.
  - The worker sends `ready`. The parent kills itself on receiving that message, not on a timer.
  - The worker then busy-waits synchronously until `process.ppid` changes (getppid is re-read on each access, and reparenting happens at the parent's death), with a deadline of a few seconds.
  - Only then does it read `process.connected` and send.
  - This keeps the event loop blocked across the death without any fixed 200/600 ms assumptions.

### F2: «استنساخٌ حتميٌّ» (deterministic reproduction) is an overclaim (MEDIUM, proven by F1)

- **Where:** WL-636 title and item 1 (`docs/roadmap/05-work-log.md:1`, `:8`); the test header comment (`l75-worker-send.test.mjs:5`, «يُصنَعُ هذا الترتيبُ حتميّاً»); the HANDOFF and PROJECT_STATUS headlines.
- **What is true:** the outcome is deterministic once `connected=true` is observed. Producing the window is not.
- **Credit:** the guard assertion `connected=true` correctly turns the non-determinism into a loud failure rather than a false pass.

### F3: the causal claim «سببُه» is stated as fact without the failure log (MEDIUM, documentation)

- **Where:** WL-636 title, PROJECT_STATUS.md:1, docs/HANDOFF.md:12 and :16, and the LIVE-75 append in `06-debt-register.md:311` («رسوبُ … سببُه عُدّةُ الاختبار»).
- **The gap:** the WL body correctly says the log `/tmp/h/push628d-fail-sup06.log` was never examined. What was shown is that the mechanism exists and that the fix removes it. Nothing shows that this mechanism caused that particular failure.
- **Supporting evidence I gathered:**
  - Without any artificial blocking, a SUP-06-shaped worker died this way in about 1.2% of trials (3 of 250; `/tmp/rev_b/sim.mjs`). That worker does an async socket round-trip (standing in for pg), then `send`, then a 40 ms sleep, while its parent is SIGKILLed at a random time.
  - That rate is consistent with "one failure in 3834 tests". So the cause is plausible and probably the most likely one, but it is still inferred.
  - I found no competing cause (F6).
- **Suggested wording:** "most likely cause; mechanism reproduced; original log unavailable" in the headline and in the debt-row append.

### F4: SUP-06 discards the evidence that would have confirmed the diagnosis (MEDIUM, proven by code reading)

- **Where:** `tests/fence/fence-lifecycle.test.mjs:1700` has `cli.stderr?.on('data', () => {})`.
- **How the evidence is lost:**
  - The worker's stderr is inherited from the CLI (`scripts/fence-lab.mjs:233`, `['ignore','ignore','inherit','ipc']`), which pipes to the test, which discards it.
  - The `Unhandled 'error' event … EPIPE` stack would therefore not appear in the hook log. Even the missing log would probably not have confirmed or refuted the diagnosis.
  - Alpha's exit code and signal are not observable either, because alpha is a grandchild.
- **Recommendation:** buffer `cli.stderr` and include it in the message of the `assert.ok(alive(alphaPid), …)` assertion. Do the same in SUP-12 (`tests/fence/halt-integrity.test.mjs` launchCli). If it recurs, the next failure then diagnoses itself.

### F5: imprecise mechanism wording, "the write fails asynchronously" (LOW, proven)

- **Where:** WL-636 item 1, the `fence-harness.mjs:285-290` JSDoc, and the debt append.
- **What Node actually does** (v20 `lib/internal/child_process.js`, `target._send`):
  - `writeChannelMessage` returns `err` synchronously. EPIPE is reported at once by the try-write on a closed AF_UNIX peer.
  - Only the emission is deferred: `process.nextTick(() => this.emit('error', ex))`, or `nextTick(callback, ex)` when a callback is given.
  - The async-write branch (`req.oncomplete`) ignores the status entirely.
- **Correct wording:** "fails synchronously, the error is emitted on nextTick, so try/catch cannot see it." The fix is unaffected.
- **Minor gap:** with a dead peer that had unread data, Linux may report ECONNRESET rather than EPIPE. The fix covers both. The regression regex `/…EPIPE/` assumes EPIPE, which holds for this test because the parent never had unread data.

### F6: alternative causes for the stubborn worker dying (INFO, examined and none supported)

1. **stderr EPIPE (the WL-632 hypothesis).** Rejected, and I agree with the rejection. Worker stdout is `ignore`. stderr is the CLI's stderr pipe, whose read end is held and drained by the live test process (`fence-lifecycle.test.mjs:1700`).
2. **process.exit paths in L75_WORKER_SRC.** In stubborn mode, `disconnect` does not exit and `write-refused` does not exit. Exits 11-14 and 64 all happen before `ready`.
3. **Top-level-await rejection.** The only post-ready await outside try/catch is `assertFencedSession` (harness line ~331). It could reject (SESSION_NOT_FENCED) only if alpha were still inside it when the CLI dies. But the supervisor launches workers in sequence and emits `cli_started` only after beta has finished its handshake and seal, so alpha is long past that call. Hypothetical, very unlikely.
4. **pg errors after supervisor death.** Idle-client errors are handled by `pool.on('error', () => {})`. In-flight query errors are caught in the loop's try/catch. Lease lapse or termination just produces `write-refused`, and stubborn mode continues.
5. **Signals.**
   - `cli.kill('SIGKILL')` targets one pid, not the process group.
   - The spawn is not detached, has no tty, so no SIGHUP. Orphaned-pgrp SIGHUP needs stopped members, and there are none.
   - Node sets no PDEATHSIG and ignores SIGPIPE.
6. **Supervisor killing alpha before its own death.** Alpha is RUNNING and healthy at `cli_started`, and the kill follows immediately. There is no path for this.
7. **Zombies.** Reaping only affects the beta check ("beta still alive" would be a different assertion) and the liveness probe `process.kill(pid,0)` in the new test (see F7).

The one remaining unhandled-send path in the worker is the IPC send, and the fix routes all harness sends (`l75/wrote`, `write-refused`, `sealed`, `seal-failed`, `ready`) through L75_SEND_SRC. I verified this by grep: no other bare `process.send(` exists in `tests/`.

### F7: regression-test leaks and assumptions (LOW, hypothetical)

- **Zombies:** liveness is polled with `process.kill(pid, 0)` (`l75-worker-send.test.mjs:~79`). In a container whose PID 1 does not reap orphans, a dead worker stays a zombie and reads as alive. Both tests would then time out, kill the worker, and resolve with `timedOut:true`. That fails loudly, not falsely green. GitHub runners are not affected.
- **Leaks:** if the parent never reports a pid (the reject path), the worker is not killed by the test. It exits by itself within about 1.1 s (either `exit(0)` or the EPIPE crash), so the leak is bounded. Acceptable.
- **stdout read on 'exit':** the test reads parent stdout on `'exit'` rather than `'close'`. That is safe in practice because the pid is written 200 ms before death.

### F8: the production note is incomplete (LOW, proven by grep)

- **Where:** WL-636 «مُلاحَظٌ إنتاجيٌّ» (`05-work-log.md:12`).
- **The gap:** it names only the handshake `channel.send` (`src/fence/db-fence.mjs:1901`, `:1928`). The same pattern, without a callback, also exists in the worker `seal()` helper at `db-fence.mjs:2118` and `:2121`, and in `scripts/task-runner.mjs:37` (`process.send(message)`).
- **Severity:** all of these are fail-closed (the worker dies when its supervisor or parent is gone), so the "not a defect" judgement probably holds. The note should still list every site.
- **Supervisor side is safe:** `child.send` (`db-fence.mjs:1949/1960/1965`) is covered by `child.on('error', …)` (`:2868`), so a worker dying mid-handshake cannot crash the supervisor.

### F9: documentation checks that pass (INFO)

- "No assertion, skip or timeout changed": true. `fence-lifecycle.test.mjs` and `halt-integrity.test.mjs` are not touched.
- The test-file count of 287 matches the `test:suite` find expression.
- The debt-register row count is unchanged before and after (no new row).
- The LIVE-75 change is a pure append: the diff of the row is an insertion only, before ` | كلُّ بندٍ يُغلَقُ …`.
- The HANDOFF table drops WL-628 to keep a fixed window, which looks like the existing convention.

## Measurements (files in /tmp/rev_b)

| Experiment | Result |
| --- | --- |
| `node --test l75-worker-send.test.mjs`, 20 serial runs, quieter box | 20/20 pass |
| Same, first 3 serial runs during the validation load | 0/2, 1/1, 2/0 (not captured) |
| 4 parallel × 3 rounds | 8/12 runs with failures, all `connected=false` |
| Worker start-up delay injected: 0 / 100 / 160 / 250 ms | pass / fail / fail / fail (`slow_*.txt`) |
| Worker start-up baseline | 61-69 ms |
| SUP-06-shaped simulation, old send (`sim.mjs old`) | 3 EPIPE deaths in 250 (100 + 150 trials) |
| SUP-06-shaped simulation, new send (`sim.mjs new`) | 0 deaths in 100 |

## Recommended actions

1. **Must:** remove the start-up timing dependence in the regression test (F1). Use a ready-message-triggered parent kill and a ppid-change busy-wait.
2. **Should:** downgrade «سببُه» and «حتميّ» to "most likely cause / mechanism reproduced" in WL-636, PROJECT_STATUS, HANDOFF and the LIVE-75 append (F2, F3).
3. **Should:** capture CLI or worker stderr in SUP-06 and SUP-12 failure messages (F4).
4. **Nice:** fix the mechanism wording (F5) and complete the production-site list (F8).
