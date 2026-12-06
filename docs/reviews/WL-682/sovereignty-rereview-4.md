# WL-682 / PR #693: fourth sovereignty re-review at `fd1b9841`

## Identity
- Reviewer: independent agent (`/root/sovereignty_rereviewer_693`). I am not the implementer. This is a technical agent review, not a human approval. It is not an Article 11 council verdict and does not stand in for one (R3-A-01). It does not close, register, or accept anything on the owner's behalf.
- Mode: read-only. I did not push, comment, approve, merge, or change anything on GitHub.
- Measured at about 00:31–00:45Z on 2026-12-06 (03:31–03:45 +03).

## Head and base
- PR #693 head: `fd1b9841`, committed 23:52:27Z. It merges integration `e1e9141f` (the #695 merge) into `4cc67fde`. Status: OPEN, MERGEABLE/BLOCKED. Its CI run 47588203337 is still in_progress.
- `git ls-remote`: integration = `e1e9141f`; wl-683 = `5734b3de`; wl-686 = `f063c361`; wl-687 = `f206f136`; wl-688-entry-bundle = `af045ad0`.
- `git diff e1e9141f fd1b9841 --stat`: 16 files, all WL-682 governance, review or doc-ledger files. No code and no `ci.yml` change. The merge drops nothing from integration: `ci.yml` is `12981df9` on `852e33d6`, `e8c008f7` and `e1e9141f`, and on the head it is the same as integration.
- These blobs are unchanged since `4cc67fde`: ADR 0007 `fbd10323`, owner directive `3009e004`.
- The committed `docs/reviews/WL-682/sovereignty-rereview-3.md` is byte-identical to my workspace copy.

## Commands
`git ls-remote`; `git diff 4cc67fde fd1b9841` (matrix, response, work log, HANDOFF, PROJECT_STATUS); `git diff --stat e1e9141f fd1b9841`; `git rev-parse <ref>:<path>` (ci.yml, ADR, directive, the 7 §10.6 files plus royal-console.yaml and halt-switch on `f457d492` and `af045ad0`); `gh run view 47580643143 --json jobs`; `gh run view 47579439919 --log-failed`; `gh api actions/runs?head_sha=…` (for `4cc67fde`, `fd1b9841`, `f7c248b1`, `5734b3de`, `f063c361`, `af045ad0`); `gh pr view 695 --json mergedAt`; `gh api …/branches/wl-532-533-integration/protection`; `git ls-tree origin/wl-686-inference-egress docs/reviews/WL-686`. I ran five guards with `flock /tmp/xuux-test.lock`: doc-counts, work-log-ids, progress, status-freshness and project-state. All five passed. The work-log order is WL-685, then WL-684, then WL-682, then WL-681, and the highest ID is WL-685.

## Status of round-3 findings
| ID | Status at `fd1b9841` | Evidence |
| --- | --- | --- |
| N3-1 (L31: `2965dec7` claimed but not on GitHub) | Fixed for the snapshot | L31 now says the pushed head is `be9418db`, R-1…R-4/R-8 are open, and the fixes are local-only "at the snapshot". |
| N3-2 (L26/L28 cells ahead of reality) | Fixed | L26: F1 "to be measured by the push", F2/F3 "awaiting explicit owner acceptance; no text yet". L28: #695 merged at 23:50:22Z into `e1e9141f`. Run 47580643143 on `e8c008f7` succeeded on all four jobs (validate, tpm-sim, «فحص الجودة الكامل», G0/G1). |
| N3-3 (royal-console.yaml wording) | Fixed | L20 now says `d4a189ec` follows the §10.2 patch (`88d4fec3` ⇒ `d4a189ec`), not §10.6. |
| N3-4 (#698 CI failure unrecorded) | Fixed | L20 records 47579439919 as failed. The log confirms the cause: `guard:project-state` PS4/UNRECORDED-FILE on `config/unmounted-libraries.yaml` (WL-329 step), plus the G0/G1 report. |
| N3-5 (trailing pipes) | Fixed | All rows 18–37 have the same column count. |

## Staleness caused by newer events (not errors)
These cells were true when written and later events overtook them. Refresh them on the next pass.
1. **L31 (#692).** `wl-686-inference-egress` is now `f063c361`, committed 23:32Z. That branch now has `docs/reviews/WL-686/security-rereview.md`. /root reports that a final security re-review gave APPROVE WITH CONDITIONS. I did not find that verdict as a PR comment, so I have not verified it. #692 is CONFLICTING/DIRTY, and GitHub shows no CI run for `f063c361`. The row should move to: pushed `f063c361`, final re-review APPROVE WITH CONDITIONS (with a path to the report), the conditions still open, and no CI on the head until the conflicts are resolved.
2. **L26 (#697).** The head is now `5734b3de`, which merges `e1e9141f`. `f7c248b1` is an ancestor of it. The run on `f7c248b1` that the matrix calls "running" (47583880958) ended **cancelled**, not passed. Run 47587184719 on `5734b3de` is in_progress. #697 is now MERGEABLE, so F1 can be recorded as resolved once that run is green. F2/F3 still have no owner text. The current wording is right, keep it.
3. **L20 (#698).** The head moved to `af045ad0` (one commit: tests addressing the security review). All 7 §10.6 blobs, `royal-console.yaml` `d4a189ec` and `halt-switch.mts` `617b2708` are unchanged on `af045ad0`. #698 is CONFLICTING/DIRTY and has no CI run on `af045ad0`. "Independent security: not yet issued" also needs checking, since af045ad0's message says it addresses the security review.
4. **L18 (#693).** 47581754295 on `4cc67fde` is no longer running. It **succeeded** (finished 00:05:35Z). The new head `fd1b9841` has run 47588203337, still in_progress.

## Errors in the record
These were already wrong when `fd1b9841` was written.
1. **E4-1 (Low) — snapshot timestamp, `docs/EXECUTION_MATRIX.md:14`.** The header still says "لقطةُ 2026-12-06 00:55 +03", unchanged from `4cc67fde`. 00:55 +03 is 21:55Z on 12-05. That is before facts the matrix now states: #695 merged at 23:50Z (02:50 +03), run 47581754295 was created at 23:19Z, and run 47580643143 passed. Since the matrix says it is "a snapshot dated by the head", the header must not predate its contents. Use about 02:52 +03 (commit time) or the actual measurement time.
2. **E4-2 (Low) — L28 status column, `docs/EXECUTION_MATRIX.md:28`.** The status column says `منفذ`, but the same row says #695 is **مدموج** into `e1e9141f`. The م1 row (L19) uses `مدمج` for a merged PR, so use the same term here. The "next step" column `—` is fine.

I found no new overclaims of closure, owner acceptance, registration, hardware or approval. The owner-account approvals are still described as not technical review or Article 11. The ADR 0007 amendment is unchanged and still does not claim the old condition was met. Integration protection still has required_approving_review_count = 0, which is consistent with the directive.

## Findings by severity
- High: none.
- Medium: none.
- Low: E4-1 (matrix L14 timestamp) and E4-2 (matrix L28 status `منفذ` ⇒ `مدمج`).
- Informational (event staleness): L31, L26, L20, L18, as listed above.

## Required edits
1. `docs/EXECUTION_MATRIX.md:14`: correct the snapshot time so it does not predate its contents.
2. `docs/EXECUTION_MATRIX.md:28`: change status to `مدمج`.
3. Next pass (event-driven): refresh L31 (`f063c361`, final re-review APPROVE WITH CONDITIONS with the report path and the open conditions, CONFLICTING, no CI). Refresh L26 (`5734b3de`; 47583880958 cancelled; 47587184719 result; F1 resolved only once green; F2/F3 still await the owner). Refresh L20 (`af045ad0`, blobs unchanged, CONFLICTING, no CI, security-review status). Refresh L18 (47581754295 succeeded; 47588203337 result).
4. Optional: add rows for E4-1/E4-2 to the response table in `docs/reviews/WL-682/response.md`.

## Verdict
**APPROVE WITH CONDITIONS** (technical agent review, not human approval, not an Article 11 verdict). All round-3 findings are fixed, and the record has no substantive errors. Conditions:
- (a) CI 47588203337 on `fd1b9841`, or its successor, is green.
- (b) E4-1 and E4-2 are corrected.
- (c) The event-stale rows L18/L20/L26/L31 are refreshed before merge, so the merged snapshot does not describe #692/#697/#698 at heads they have left.
