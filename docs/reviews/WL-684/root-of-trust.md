# WL-684 / PR #694 — Root of Trust review (LIVE-68 reader epoch floor publication)

- **Reviewer:** independent review agent (Perplexity Computer, Root-of-Trust/security reviewer role). This is **not** a human approval or owner decision. Read-only: no push, comment, approval or merge was made.
- **PR:** ovvvog/xuux #694, branch `wl-684-live68-reader-floor`, state OPEN
- **Head reviewed:** `ff4fc9b116d3f1c70aaa4f5a86263f16c726a98b` (confirmed via `gh pr view`)
- **Base:** `wl-532-533-integration` @ `c01eee32`
- **Scope:** owner decision م1 = س1 (single-host reader floor publication), WL-681 §10.4.

## Verdict: **APPROVE WITH CONDITIONS**

The protected change is byte-for-byte the owner-approved patch and every fingerprint matches. The core security properties hold: the write is atomic, the floor is never lowered, the symlink is replaced rather than followed, relative paths are refused, and a failure fails closed. No Blocking findings. The conditions are follow-ups that must be **registered** (debt/docs). They do not require changing the approved protected blob before merge (see I1, I2).

## Commands run and results

| Command | Result |
| --- | --- |
| `git clone … /home/user/rv694 && git checkout ff4fc9b1` | ok |
| `sha256sum docs/owner-approvals/WL-673-live-68-reader-floor{,-tests}.patch` | `e35095ea…8bb072` / `c08ef1d4…cb738f` — match §10.4 |
| `git diff c01eee32 ff4fc9b1 -- src/root-of-trust/production-runtime.mts \| diff - WL-673-live-68-reader-floor.patch` | **IDENTICAL** (byte-for-byte, index line included) |
| `git diff c01eee32 ff4fc9b1 -- tests/helpers tests/production \| diff - WL-673-live-68-reader-floor-tests.patch` | **IDENTICAL** |
| `git apply --check -R <patch>` on head | ok |
| blobs at head | `production-runtime.mts` `5b6ebe24` (sha256 `459feef8…`), rig `2b09d51a` (`814bb13f…`), new test `c337feb7` (`3a44a955…`), base blobs `67aa6a5b` / `b09c31f9` — all match §10.4 |
| `halt-switch.mts` blob at head | `617b2708` (untouched). `git diff --quiet c01eee32 ff4fc9b1 -- scripts src/fence` → untouched |
| `npm ci`; `flock … npm run build` | 0 / 0 |
| `flock … node --test tests/production/wl-673-reader-floor-publish.test.mjs` | 3/3 pass |
| `flock … node --test tests/root-of-trust/production-runtime.test.mjs tests/root-of-trust/halt-switch.test.mjs tests/fence/wl-664-reader-floor.test.mjs tests/sim/tpm-ceremony-guard.test.mjs` | 114 tests: 110 pass, 0 fail, 4 skip (pwsh unavailable). The static WL-429 guard (`ok 94`) passes |
| Guard mutation: commented out `WL684_OWNER_AUTHORIZED.get(f) ??` (tpm-ceremony-guard.test.mjs:468) | static guard **fails**, naming `src/root-of-trust/production-runtime.mts` only. Restored |
| Behavioural probes (out-of-tree test in `/tmp`, using the WL-348 rig) | see "Probe results" below |

## Mutation results (production-runtime.mts → build → wl-673 test → restore)

| # | Mutation | Result |
| --- | --- | --- |
| M1 | no publish on `raise` (drop `publishReaderFloor()` at :972) | **killed** (① fails) |
| M2 | allow lowering (`current >= value` → `===`, :161) | **killed** (② fails) |
| M3 | tmp = path (write in place, :162) | killed (①②), but only because `'wx'` gives EEXIST, **not** because atomicity is tested |
| M3b | drop the rename (`renameSync(tmp,tmp)`, :170) | **killed** (①②) |
| M4 | durable=false (no file or dir fsync) | **survives** (3/3 pass) |
| M5 | swallow every read error, not only ENOENT (:159) | **survives** |
| M6 | keep a corrupt file (treat it as MAX) | **killed** (②) |
| M7 | accept a relative path (:961) | **killed** (③) |
| M8 | no publish at boot (:975) | **killed** (①②) |
| M9 | wrap publish in try/catch (swallow publish failure) | **survives** |

After the run the file was restored with `git checkout`. Blob re-measured at `5b6ebe24…`, rebuilt, and `git status` is clean. The five mutations in the work-log/§10.4 (no publish on raise, no publish at boot, lowering, keep corrupt, accept relative) correspond to M1, M8, M2, M6 and M7, and all are killed, so that claim is accurate.

## Probe results (head build)

- **Symlink at the floor path** pointing to a victim file with non-numeric content: the victim is **unchanged**, and the path is replaced by a regular file. `rename` replaces the link and does not write through it. Good.
- **Path is a directory:** boot fails with `EISDIR` (fail-closed).
- **Parent directory missing:** boot fails with `ENOENT` (fail-closed).
- **File mode:** `0644` at umask 022. No `.tmp` left behind on success.
- **Floor dir made read-only after boot, then a sovereign halt:** the console raises `CONSOLE_EFFECT_REFUSED … EACCES`. Because the epoch is reserved first (halt-switch.mts:1784 `#writeEpoch` → `raise`), `halt.read()` is **`halted` epoch=1** (`HALT_DIRECTIVE_MISSING`). The reader file stays 0, but a reader also sees `epochFile=1` with no directive and reads halted. So the outcome is fail-closed. Teardown afterwards threw `CommitBarrierError`, which is expected after an injected disk fault.
- **400-digit value in the file:** root never rewrites it (`current = Infinity ≥ value`). The reader also reads ≥ every epoch, so it stays halted. This is a DoS but fail-closed.

## Findings

### Blocking
None.

### Important

- **I1 — Durability and fail-closed-on-error are claimed but not tested.** M4 (no fsync), M5 (swallow non-ENOENT read errors) and M9 (swallow publish failure) all survive the test file. `production-runtime.mts:145-150` and §10.4/§(ب) claim "fsync ثمّ rename ثمّ fsync للمجلّد" and "فشلُه يُرفَعُ … فشلٌ مغلق". The code does implement these (:159, :165, :171-177, and :968-973 has no catch), but no test pins them. M9 is the most important: a refactor that swallows the publish error would silently bring back the LIVE-68 gap after a disk fault.
  **Condition:** register a follow-up (test-only, outside the protected path) that injects a publish failure, for example a read-only floor directory as in my probe, and asserts the halt does not report success and the reader reads `halted`. It should also inject a non-ENOENT read error such as EISDIR/EACCES at boot and assert that boot is refused. The fsync calls can be covered with an fs spy or accepted as a declared limitation. This does not require changing `5b6ebe24`.

- **I2 — The security boundary depends on file-system ACLs, and they are not documented for operators.** Any principal that can write the floor file or its directory can lower it between raises, since root only republishes at boot and on `raise`. With the floor lowered, an erased triple reads `running` at the reader. The decision package states this residual risk (WL-681 ~L113 "كاتبٌ بنفسِ المستخدمِ يستطيعُ تخفيضَ الملفّ…"). However, the code applies no ownership or mode check: `isAbsolute` is the only validation at :961, and `0o644` at :163 depends on umask. `config/environment.yaml:289-295` still describes `XUUX_HALT_EPOCH_FLOOR` only as the strict-guard input. It does not say that the root process now **writes** this path, or that the directory must be writable only by the root-of-trust user and read-only to workers. A worker or supervisor cannot use the root's code path to lower or bypass the owner, because root never reads its own floor from this file (`composedFloor` at :964 comes from the sealed manifest and sealed log only). A worker with write access to the directory can, though.
  **Condition:** update the env statement / ROOT_OF_TRUST deployment note with the write-ownership and ACL requirement, and record a debt (or extend LIVE-68's residual text) that no in-code owner/mode check exists.

### Minor

- **m1:** The console reports `CONSOLE_EFFECT_REFUSED` while the halt switch is in fact `halted` (epoch reserved, directive not published) when the reader-floor write fails. This is safe but operationally confusing, and the burned epoch is a known LIVE-67 semantic. Document it in the runbook.
- **m2:** A huge numeric value (≥ 2^53 or 400 digits) or `Infinity` in the file means root never republishes. The reader is halted forever until someone fixes it by hand. This is a DoS but fail-closed.
- **m3:** The tmp name `path.pid.Date.now().tmp` (:162) is predictable. Anyone who can write the directory can pre-create it, so `'wx'` fails with EEXIST and the raise or halt fails (DoS, fail-closed). `'wx'` correctly refuses to follow a planted symlink. The same principal could lower the file anyway (I2), so this adds no new privilege.
- **m4:** If `writeSync` or `fsyncSync` throws after `openSync`, the `.tmp` is left behind (no unlink in `finally`). This is cosmetic.
- **m5:** A FIFO at the floor path would block boot in `readFileSync`, and the path is not normalized (`/a/./b` is accepted). Both require control of the configuration or directory, so they are out of the threat model.
- **m6:** Ordering: the reader floor is published **before** the manifest checkpoint (`manifestHaltFloor.raise` is in memory). After a crash, the reader file may be ahead of the manifest. That only makes the reader stricter (STALE → halted), and root's next epoch still comes from `epochFile`/history. This is acceptable and consistent with "never lowers".

## Docs and register claims vs code

- The work-log WL-684, `06-debt-register.md` (§4.6 row 304 and the §8 LIVE-68 row), `UNIFIED_DEBT_REGISTER.md` (regenerated, source hash updated), PROJECT_STATUS and HANDOFF all state **"منفَّذٌ مختبَرٌ، غيرُ مغلق حتّى الدمج"**, class B unchanged. LIVE-68 is **not** falsely claimed closed.
- The single-host limitation is declared: the §4.6 row says "والقيدُ المعلَنُ للمضيفِ الواحد", the work-log says "والقيدُ المعلَنُ للمضيفِ الواحدِ باقٍ", and WL-681 §(ج) says "العاملُ على مضيفٍ آخرَ لا يرى الملفّ (قيدٌ معلَن)". `verifyHistory()` not comparing against the floor is declared as intentional.
- The fingerprints quoted in the work-log match what I measured. The test counts the work-log quotes (114/108/6 skip) used a slightly different file set from mine (114/110/4 skip). There are no failures in either.

## Non-code scoping

- `tests/sim/tpm-ceremony-guard.test.mjs:412-421,463-468`: the `WL684_OWNER_AUTHORIZED` map contains **one** file (`production-runtime.mts` → `5b6ebe24…`) and sits first in the newest-authorization-wins chain. Reverting the file to `67aa6a5b` or making any further edit is therefore rejected. `halt-switch.mts`, `R3-A-01` and `SUPPORTED_FRESHNESS_BACKENDS` are untouched. I verified that removing the map entry makes the guard fail, naming only that file.
- `config/work-log-ids.yaml` and `docs/audit/work-log-id-map.md`: WL-682 and WL-683 are declared as temporary gaps for unmerged coordinator PRs, following the WL-529 precedent, with removal-on-merge text. They are scoped correctly.
- `docs/ROOT_OF_TRUST.md`: the test-file count changes from 312 to 313, which is consistent with one new test file.
- No changes to `src/` other than the approved file, and no changes to `scripts/` or `src/fence/`.

## Cleanup

No worktrees were created. The mutations ran in `/home/user/rv694` and were reverted (`git status` clean, blob `5b6ebe24`, dist rebuilt). The probe tests live only in `/tmp/rv694probe`, outside the repo.
