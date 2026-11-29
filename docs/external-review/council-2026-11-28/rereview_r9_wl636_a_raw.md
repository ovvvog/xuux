# مراجعةُ r9-A لـ`WL-636` — النصُّ كما وصلَ (‏منقولٌ بأمانة)

- **النموذج:** Claude Opus 5.5 (‏وكيلٌ فرعيّ `wl636_reviewer_a` في Perplexity Computer؛ الجهدُ المطلوبُ high وأبلغتِ المنصّةُ medium) — **مراجعةٌ متعدّدةُ النماذجِ من العائلةِ نفسِها، ليست مستقلّة**. النموذجانِ الآخرانِ المطلوبان (‏gpt_6_2_sol، claude_opus_5_5_fast) رفضتْهما المنصّة: «غيرُ متاح».
- **التاريخ:** 2026-11-29.
- **النطاق:** `29d111c5..9499ed43` (‏`wl-636-sup06-ipc-epipe`). لم تُعرَضْ عليه نتائجُ مراجعٍ آخر. شغّلَ ستَّ حلقاتٍ مشغولةٍ قرابةَ 09:13–09:14 UTC أثناءَ تحقّقٍ محلّيٍّ كانَ قد رسبَ قبلَها.

---

# Review A — WL-636 (SUP-06 worker IPC EPIPE)

- Reviewer model: Claude Opus 5.5 (Perplexity Computer subagent `wl636_reviewer_a`) — same model family as the executor; not an independent family.
- Date: 2026-11-29
- Scope: `git show 9499ed43` on `wl-636-sup06-ipc-epipe` (parent `29d111c5`): `tests/helpers/fence-harness.mjs`, `tests/fence/l75-worker-send.test.mjs`, the WL-636 work-log entry and doc rows; the db-fence.mjs handshake claim; Node v20.20.2 `lib/internal/child_process.js` (fetched from tag `v20.20.2`). Read-only in the repo. No PostgreSQL tests run. Scratch files are in `/tmp/rev_a/` (`natural.mjs`, `robust.mjs`, `slow.cjs`, `cp.js`).
- Disclosure: one load experiment (finding F1) ran 6 CPU busy loops on this 2-vCPU box for about 30 s, around 09:13–09:14 UTC, while the validation run was active (eslint and another `l75-worker-send` process were running). That window may have slowed the validation run. Any timing failure there in that window should be rerun before it is trusted. The busy loops were killed (verified with `pgrep`).

## Verdict

The root-cause mechanism is correct and now has supporting evidence (F0). The fix is sufficient for the send path. The new regression test is not load-robust and fails loudly under CPU contention or slow bootstrap (F1, proven). The docs overclaim "deterministic" and "the cause" (F2). The production note about db-fence is roughly right but incomplete (F4).

## Findings

### F0 — Root-cause claim against Node v20 semantics — info (confirmed), plus new supporting evidence
- Node v20.20.2 `lib/internal/child_process.js:851-884`:
  ```js
  const err = writeChannelMessage(channel, req, message, handle);
  ...
  } else {
    if (!options.swallowErrors) {
      const ex = new ErrnoException(err, 'write');
      if (typeof callback === 'function') { process.nextTick(callback, ex); }
      else { process.nextTick(() => this.emit('error', ex)); }
  ```
  `channel.onread` on EOF calls `target.disconnect()` (line 640), and that sets `this.connected = false` synchronously (line 909). Until the EOF is read, `connected` stays true. So the claim holds: try/catch cannot catch the error, `process.connected` is not a guard, and the callback form routes the error away from `'error'`.
- Wording nit (low): the write fails synchronously (`uv_try_write` returns EPIPE). Only the delivery of the error is asynchronous (nextTick). Also, async-queued writes (`wasAsyncWrite`) ignore the completion status (`req.oncomplete = () => {... callback(null)}`), so a late failure there can never crash the process.
- New evidence (proven, `/tmp/rev_a/natural.mjs`): this setup has no artificial blocking. The worker does a real TCP round-trip, standing in for the pg query, then calls `send`, and the parent is SIGKILLed at 300 ms.
  - Old send, no delay: 27/40 trials died with EPIPE.
  - Old send, 40 ms delay (the SUP-06 cadence): 1/40.
  - New send, no delay: 0/40.
  - The mechanism happens naturally at about the rarity seen. This supports the diagnosis much better than the 600 ms busy-block test, though it still does not prove what caused the lost original failure.

### F1 — Regression test is timing-dependent; the "window" is not made deterministically — medium (proven)
- Location: `tests/fence/l75-worker-send.test.mjs:25-26,48,103,111`. The parent kills itself 200 ms after `spawn()`. The worker only starts blocking 50 ms after it finishes bootstrapping. If worker bootstrap plus 50 ms is over about 200 ms, the worker's event loop reads the EOF first. Then `connected=false` and both tests fail.
- Evidence:
  - With extra bootstrap time added via `NODE_OPTIONS="--require /tmp/rev_a/slow.cjs"`, it fails at `SLOW_MS=100`, `140`, `170` and `300`: `# pass 0 / # fail 2`, stderr `connected=false`.
  - Under CPU load (6 busy loops on 2 vCPU): 7 of 8 runs failed (`not ok 1 ... connected=false`).
  - Unloaded: 3/3 runs passed.
- Impact: it fails loudly (it never passes falsely), but this adds a new flaky test to a change meant to remove one. The full `npm test` and the pre-push hook run with concurrency on 2 vCPU, which is the setting where the original flake happened.
- Fix (proven, `/tmp/rev_a/robust.mjs`):
  - The worker sends `ready`, and the parent SIGKILLs itself when it receives that message.
  - The worker spins `while (process.ppid === orig) {}`. The kernel closes the parent's fds before it reparents the children, so EPIPE is guaranteed. Then it sends.
  - Old send → `reparented=true connected=true` then `write EPIPE`. New send → `survived`. Both hold even with `SLOW_MS=300`.

### F2 — Docs overclaim — medium (proven by text)
- `05-work-log.md` WL-636 title and item 1 ("السبب (مُستنسَخٌ حتميّاً)"), `PROJECT_STATUS.md:1`, `HANDOFF.md`, and the `06-debt-register.md` LIVE-75 append ("سببُه عُدّةُ الاختبار… مُستنسَخٌ حتميّاً") all state the cause as fact ("سببُه"). They also call the reproduction "deterministic".
- The body admits the failure log was never examined and that SUP-06 itself never reproduced. What was reproduced is the mechanism in a synthetic setup, and F1 shows that setup is not deterministic.
- The "الأثر" line ("صارَ مُفسَّراً ومُصلَحاً بدليل") is too strong for the same reasons.
- Suggested wording: "most likely cause (mechanism reproduced; original log unavailable)". The F0 natural-race numbers could be added as supporting evidence.

### F3 — Fix sufficiency for the stubborn worker — info (reviewed, no defect found)
- All sends in `L75_WORKER_SRC` go through `send` (`fence-harness.mjs:292`, including `write-refused` at :350). `workerFenceHandshake` sends only before supervisor death in SUP-06.
- The other paths are safe:
  - `disconnect`: a no-op for stubborn (:301).
  - The `!connected` path (`ERR_IPC_CHANNEL_CLOSED`): guarded by the `connected` check.
  - stdout: `ignore` (`scripts/fence-lab.mjs:233`).
  - stderr: inherited from the CLI's stderr pipe, whose read end the test keeps draining (`cli.stderr?.on('data')`). The WL-632 stdio hypothesis is therefore rightly rejected.
  - SIGPIPE: ignored by Node.
  - Pool errors: `pool.on('error')` is set, and query rejections are caught.
- Side effect (info): non-stubborn modes that send in the window now exit 70 through the disconnect handler instead of exit 1 from EPIPE. That is more deterministic, and no test depends on the old behaviour (hypothetical check by reading the code).

### F4 — Production db-fence claim is accurate for the handshake but incomplete — low (proven by code)
- `src/fence/db-fence.mjs:1901,1928`: the handshake `channel.send` calls have no callback. The try/catch at 1899-1910 cannot catch EPIPE.
- If the supervisor dies there, the worker either crashes (in the race) or times out with `HANDSHAKE_FAILED` (`timeoutMs`, default 15 s). It has no credential either way, so "fail-closed" holds.
- The claim does not mention `prepareFencedWorker().seal` at `db-fence.mjs:2118,2121` (`channel.send?.(sealed / seal-failed)`), which has the same pattern after the credential and seal.
- "Fail-closed" there is incidental, not designed:
  - Production has no `on('disconnect')` and no `uncaughtException` handler in `src/`. `rg "uncaughtException|on\('disconnect'" src scripts` returns no matches.
  - Without the race, a production worker whose supervisor died keeps running. That is the declared SUP-06 window, bounded by the DB lease.
  - A host app that installs `uncaughtException` would turn the crash into silent survival.
  - Recommendation: record this as an observation in the docs and do not lean on "dies ⇒ fail-closed" as a property.
- The supervisor side is safe: `FenceSupervisor` attaches `child.on('error')` (`db-fence.mjs:2868`) before `superviseWorkerHandshake` sends. The exported `superviseWorkerHandshake` would crash any other caller that has no `'error'` listener on the child (hypothetical).

### F5 — `process.kill(pid, 0)` polling in the regression test — low (hypothetical)
- `l75-worker-send.test.mjs:76-94`.
  - (a) Zombies: if the orphan is reparented to a reaper that does not reap (a container without init), `kill(pid,0)` stays true. The test then takes the 5 s timeout and fails with `timedOut`. It fails loudly. Here PID 1 is systemd, so this is fine.
  - (b) PID reuse: on timeout, `process.kill(pid,'SIGKILL')` could hit an unrelated process, or throw `ESRCH` inside a timer, which crashes the file. Both are very unlikely.
  - (c) The 100 ms grace period to collect stderr is heuristic.
- Fix: resolve on `parent.stderr` `'close'`. The worker holds the inherited write end, so `'close'` means the worker has exited and all of its output has arrived. This removes (a), (b) and (c). `robust.mjs` uses this.
- The same zombie caveat applies to SUP-06 `alive()` (`fence-lifecycle.test.mjs:1724-1732`). There it could turn a dead stubborn worker into a false pass. Info only.

### F6 — Orphan or leak behaviour — info (reviewed)
- The test's workers exit by themselves within about 1.1 s, so a failed or cancelled test leaves no long-lived orphan.
- The `reject` path ("parent didn't report pid") does not kill the worker, but the worker exits by itself. No defect.

### F7 — Counters — info (verified)
- `git ls-files 'tests/**/*.test.mjs' 'tests/*.test.mjs' | wc -l` gives 287, which matches `ROOT_OF_TRUST.md` going from 286 to 287.

## Summary table
| ID | Severity | Status | Location |
|---|---|---|---|
| F0 | info | proven (mechanism), supports diagnosis | Node `lib/internal/child_process.js:851-884,640,909` |
| F1 | medium | proven | `tests/fence/l75-worker-send.test.mjs:25-26,48,103,111` |
| F2 | medium | proven (text) | `05-work-log.md` WL-636; `PROJECT_STATUS.md:1`; `HANDOFF.md`; `06-debt-register.md` LIVE-75 |
| F3 | info | reviewed, no defect | `tests/helpers/fence-harness.mjs:292-352` |
| F4 | low | proven (code) | `src/fence/db-fence.mjs:1901,1928,2118,2121,2868` |
| F5 | low | hypothetical | `tests/fence/l75-worker-send.test.mjs:76-94`; `fence-lifecycle.test.mjs:1724-1732` |
| F6 | info | reviewed | same file |
| F7 | info | verified | `docs/ROOT_OF_TRUST.md` |
