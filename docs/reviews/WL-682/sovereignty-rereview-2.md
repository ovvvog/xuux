# WL-682 / PR #693: Second sovereignty re-review at `24c36d92`

- **Reviewer identity:** Perplexity Computer sub-agent `/root/sovereignty_rereviewer_693`. Model: Claude Opus 5.5, the same family as the implementer, so this is a different agent instance, not a different provider. It is **not a human approval**, not a GitHub review, and not an Article 11 council verdict.
- **Mode:** read-only. Clone `/home/user/rv693`, detached at `24c36d92`. No push, comment, approval, merge or setting change.
- **Reviewed head:** `24c36d92fe3104b723534a7fc9659ed2dd68a416` (one commit on top of `32200c63`). PR base: `wl-532-533-integration`, now at **`4d5ced8a`** (#694 merged at 21:43:49Z). Merge-base: `c01eee32`.
- **Measured:** 2026-12-05 22:42Z.
- **Prior report:** `docs/reviews/WL-682/sovereignty-rereview.md`. It is byte-identical to my workspace copy (checked with `diff`).

## Commands

```
git fetch origin; git checkout 24c36d92; git diff 32200c63..24c36d92
git ls-remote origin                       (and: git ls-remote origin refs/heads/wl-688-entry-bundle)
gh api repos/ovvvog/xuux/branches/wl-688-entry-bundle      # 404 Branch not found
gh api repos/ovvvog/xuux/commits/ac39f0da                  # 422 No commit found
gh pr list --state all; gh pr view 693 --json mergeable,mergeStateStatus
git merge-tree --write-tree --name-only origin/wl-532-533-integration 24c36d92
gh run view 47547594974|47553604530|47571376143|47571430136 --json headSha,status,conclusion
gh run list --commit 24c36d92…; gh pr checks 693
gh pr view 694 --json comments; git ls-tree -r 4d5ced8a docs/reviews
flock /tmp/xuux-test.lock npm run guard:{doc-counts,work-log-ids,progress,status-freshness,project-state}
```

## Results of the specific checks

| Check | Result |
| --- | --- |
| WL-688 branch `wl-688-entry-bundle` / commit `ac39f0da` | **Absent.** `git ls-remote` has no matching ref (checked at 22:42Z). `GET …/branches/wl-688-entry-bundle` returns 404 and `GET …/commits/ac39f0da` returns 422. There is no PR |
| #693 merge into `4d5ced8a` | **Conflicts.** `git merge-tree` reports content conflicts in `PROJECT_STATUS.md`, `docs/HANDOFF.md` and `docs/roadmap/05-work-log.md`. GitHub reports `mergeable: CONFLICTING`, `mergeStateStatus: DIRTY` |
| CI on `24c36d92` | **None.** `gh pr checks 693` returns "no checks reported" and `gh run list --commit 24c36d92` is empty, so there is no CI because of the conflict |
| Guards at `24c36d92` (unmerged tree) | All five exit 0 |
| Cited CI runs | 47547594974 is `40512067` success. 47553604530 and 47571376143 are `852e33d6` success; the second was "in progress" at the snapshot and has now finished. 47571430136 is `1b975da8` success, now finished |
| Fingerprints | Unchanged from the previous report. `production-runtime.mts` is `5b6ebe24` on the merged `4d5ced8a` (via `ff4fc9b1`), and `halt-switch.mts` is `617b2708` |
| Integration protection | `required_approving_review_count: 0`, other fields as recorded. `main` count is 1, unchanged |

## Status of N-1…N-7

| Finding | Status | Evidence |
| --- | --- | --- |
| N-1 (High) م2 «منفذ» on a missing branch | **Not closed.** The old branch is now declared lost, but the row still says «منفذ» and cites a new branch and commit that **also do not exist on GitHub**. The key's own gloss (L10) now reads «التزامٌ مدفوعٌ في فرعِ عمل», so the row contradicts the definition. The work log L5 and the HANDOFF status cell repeat «أُعيدَ بناؤه في `wl-688-entry-bundle`» as fact | `docs/EXECUTION_MATRIX.md:20`; `docs/roadmap/05-work-log.md:5,27`; `docs/HANDOFF.md:16` |
| N-2 (Medium) م9 stale | **Closed** for the measured state. The before/after table shows every row «نعم». The record names the actor (`soaav-svg`), the time (20:49Z), the method (PATCH on that field only), the full-JSON comparison, and that `main` was untouched. The obsolete «الأثر» paragraph and «لم يُغيَّرْ شيء» are gone. Residual: N2-1 (Low) | directive L30, L41–56; matrix L27; work log L1, L10 |
| N-2 (owner text) | **Closed honestly.** The annex states that the م9 line is not preserved verbatim, quotes only what is available, and drops «المالكُ أفادَ بإنشائها». Residual: N2-1 | annex L22 |
| N-3 (Medium) stale cells | **Closed as of the 21:55Z snapshot.** Each PR, head and run matches. Now stale: 47571376143 and 47571430136 have finished with success; the governance row's commit should be `24c36d92` (L18 «ثمّ هذه الدفعة»), and it has no CI (see N2-2) | matrix L18–L32 |
| N-4 (Medium) owner approvals | **Closed.** Account, time window, heads, empty body and all the limits are stated, and the approvals do not raise الحالة | matrix L39–40 |
| N-5 (Medium) superseded, not met | **Closed** | ADR 0007 L521; directive L36 |
| N-6 (Low) §9 items 3 and 6 | **Closed** | ADR 0007 L544 |
| N-7 (Low) «منفذ» gloss | **Closed** (marked as an executor gloss). It now makes N-1 a direct contradiction | matrix L10 |
| HANDOFF truncation | **Partly fixed.** The title is fine, but the status cell is now cut off at «`wl-688-entry-b`» | `docs/HANDOFF.md:16` |

## New findings

### HIGH

**N2-0 (carry-over of N-1). WL-688 is still presented as implemented with no artifact on GitHub.** See the table above. This is the only implementation claim on the protected-file bundle (seven files plus `config/royal-console.yaml`), so it must not stand without a pushed commit.

### MEDIUM

**N2-2. #693 does not merge into the current integration head and has no CI on its head.** It conflicts in `PROJECT_STATUS.md`, `docs/HANDOFF.md` and `docs/roadmap/05-work-log.md` against `4d5ced8a`, where the WL-684 entries landed. No check has run on `24c36d92`. The required check «فحص الجودة الكامل» therefore has not passed on any tree that contains these changes, and the governance row's CI cell (47548804983 on `32200c63`) does not describe the head. After rebasing or merging:
- re-run the five guards on the resolved tree;
- keep the work-log order WL-684 above WL-682, and keep the HANDOFF "last entry" consistent with `guard:status-freshness`;
- record the new head and CI run in matrix L18.

### LOW

**N2-1. The authority for the م9 change rests on the executor's interpretation, not on a quotable owner line.** Directive L54–55 says the executor applied the change «بموجبِ م9 = أ». The annex (L22) admits the م9 line itself was not preserved verbatim. The only verbatim support is that option أ, as the owner described it, has «لا توجد موافقات مراجعة مطلوبة», plus «المطلوب تنفيذها وفق نطاقها وشروطها». That is a reasonable reading, and the change was narrow (one field, `main` untouched), so this is not a loosening. But the record should say so plainly. Add to directive §3: «تفسيرُ المنفِّذِ أنّ م9 = أ يأذنُ بالفعل؛ وإقرارُ المالكِ اللاحقُ بالتغييرِ يُطلَبُ ويُسجَّلُ إن صدر». If the owner has confirmed this, quote the confirmation in the annex.

**N2-3. Review reports cited by the matrix are not in the repository, and #694 merged without `docs/reviews/WL-684/`.**
- Matrix L19 cites the root-of-trust review of #694 as «تعليقُ #694». That review exists only as a PR comment (posted by `soaav-svg` at 21:43:45Z, 4 s before the merge) and in the agent workspace. `git ls-tree 4d5ced8a docs/reviews` has no `WL-684/`.
- L31 (ف4 re-review on `be9418db`: R-1 High) and L32 (ف5 operations review) cite reports that are not on their branches either. Branch `wl-686-inference-egress` holds only the `fb1a0240` reports, and `wl-687-incident-drill` has no `docs/reviews/`.

Directive §5.3 requires each report in `docs/reviews/<WL>/`. Mark these cells «التقريرُ خارجَ الشجرة (‏تعليقُ PR)», and add a follow-up to commit `docs/reviews/WL-684/root-of-trust.md` to the integration branch. Commit the WL-686 and WL-687 reports before those PRs merge.

**N2-4. Duplicated `main` paragraph.** Directive L56 and L58–59 both describe `main` protection. This is cosmetic; merge them into one.

### INFO

- The ف4 row now says the WL-686 re-review requests changes (R-1 High), and the owner approved #692 at `be9418db`. With the count at 0, GitHub would let #692 merge. Under directive §5.4, which the matrix restates at L40, it must not merge before R-1…R-4 and R-8 are resolved or answered in writing.
- Newer agent reviews exist in the workspace after the 21:55Z snapshot: WL-685 CI re-review on `852e33d6` and WL-683 docs review on `1b975da8`. The «لا مراجعةَ على `852e33d6`» and «لم تصدُر» cells for م10 and م8 were true at the snapshot. Refresh them at the next update.
- No debt is closed. RISK-0054 is NO-GO. M0.06 is not registered. There is no hardware claim. ADR §13 is unchanged apart from the two additions, and both tighten it.

## Required edits

1. **`docs/EXECUTION_MATRIX.md:20`:** while `wl-688-entry-bundle` / `ac39f0da` is absent from GitHub, set الحالة = «مخطط». Use PR/branch «— (‏يُعادُ بناؤه؛ لم يُدفَعْ بعد)» and commit «—». Restore «منفذ», with the branch and full commit SHA, only after `git ls-remote` shows it. Then re-verify the §10.6 blobs on that commit against package §10.6, base at `4d5ced8a`.
2. **`docs/roadmap/05-work-log.md:5,27` and `docs/HANDOFF.md:16`:** replace «فأُعيدَ بناؤه في `wl-688-entry-bundle`» with «ويُعادُ بناؤه (‏لم يُدفَعْ بعد)» until the push is measured. Fix the HANDOFF cell truncation («wl-688-entry-b»).
3. **Resolve the conflicts with `4d5ced8a`** in `PROJECT_STATUS.md`, `docs/HANDOFF.md` and `docs/roadmap/05-work-log.md` (N2-2). Re-run the guards, get «فحص الجودة الكامل» green on the new head, and put that head and run in matrix L18.
4. **Directive §3 (L54–55):** add the interpretation and confirmation sentence from N2-1. Merge the duplicate `main` paragraph (N2-4).
5. **Matrix L19, L31, L32:** mark the review reports that are outside the tree, and add the follow-up to commit `docs/reviews/WL-684/` (N2-3).
6. **Matrix L26 and L28:** update 47571430136 and 47571376143 to «ناجح». Optionally refresh the م8 and م10 review cells.

## Verdict

**REQUEST CHANGES: 0 Critical, 1 High (carry-over), 1 Medium, 3 Low.**

N-2 to N-7 are closed, and the governance wording (ADR §13, the owner-approvals note, "superseded, not met", §9 items 3 and 6) is now accurate and suitably tight.

#693 is still not mergeable as an accurate record, for two reasons:
- **(N2-0)** the م2 row still claims «منفذ» on `wl-688-entry-bundle` / `ac39f0da`, which do not exist on GitHub at 22:42Z;
- **(N2-2)** the PR conflicts with the integration head `4d5ced8a` and has no CI on `24c36d92`.

Both fixes are documentation and branch-maintenance work. No governance relaxation was found.
