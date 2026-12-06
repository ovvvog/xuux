# WL-682 / PR #693: Sovereignty re-review at `32200c63`

- **Reviewer identity:** Perplexity Computer sub-agent `/root/sovereignty_rereviewer_693`. Model: Claude Opus 5.5, the same model family as the implementer and the first reviewer. I am a different agent instance, not a different provider, so this review does not meet the GOVERNANCE_RULE Article 11 multi-provider council standard.
- **This is an automated independent technical review. It is not a human approval** and not a GitHub approving review. I did not write or edit any part of PR #693.
- **Mode:** read-only. Clone at `/home/user/rv693`, detached at `32200c63`. No push, comment, approval or merge. No test suite run.
- **Reviewed head:** `32200c63419b666acd27782698c6867428a154be` (commits `decd2357`, `b6630569`, `32200c63`). Base: `wl-532-533-integration` = `c01eee32355d40a6d720cd11a4afdda7b2117f3d`. `main` = `a5af34f5` (unchanged).
- **Prior review:** `docs/reviews/WL-682/sovereignty.md` (at `b6630569`). The implementer's response is `docs/reviews/WL-682/response.md`.
- **Measurement time:** 2026-12-05 21:34Z, which is after the parent's snapshot of about 21:00Z. One fact changed in between: PR #697 now exists (see N-3).

## Commands run (all read-only)

```
git clone https://github.com/ovvvog/xuux /home/user/rv693 && git checkout 32200c63
git diff --stat c01eee32..32200c63 ; git diff c01eee32..32200c63 -- docs/adr/ PROJECT_STATUS.md docs/CURRENT_STATE.md docs/HANDOFF.md docs/roadmap/05-work-log.md
git ls-remote origin
gh pr view {692..697} --json headRefName,headRefOid,baseRefName,state,createdAt
gh pr list --state open
gh api repos/ovvvog/xuux/pulls/{692..696}/reviews
gh api repos/ovvvog/xuux/branches/wl-532-533-integration/protection
gh api repos/ovvvog/xuux/branches/main/protection
gh api repos/ovvvog/xuux/branches/wl-688-m2-bundle            # 404
gh api repos/ovvvog/xuux/commits/a17c3621                     # 422 No commit found
git merge-base --is-ancestor <cited sha> origin/<branch>
git rev-parse <ref>:src/root-of-trust/production-runtime.mts | halt-switch.mts | .github/workflows/ci.yml | §10.6 files   (28615b5b, c01eee32, 32200c63, each PR head)
gh pr checks {692..697} ; gh run list --commit <head>
flock /tmp/xuux-test.lock npm ci --ignore-scripts
flock /tmp/xuux-test.lock npm run guard:{doc-counts,work-log-ids,progress,status-freshness,project-state}
```

Guards at `32200c63`: all five exit 0. `guard:work-log-ids` gives max = WL-682 and contiguous numbering. `guard:progress` is consistent.

## Measured state (2026-12-05 21:34Z)

| Item | Measured |
| --- | --- |
| Integration head | `c01eee32` |
| #692 WL-686 ف4 | OPEN, head `be9418db`, CI 47551104838 success |
| #693 WL-682 | OPEN, head `32200c63`, CI 47548804983 success |
| #694 WL-684 م1 | OPEN, head `ff4fc9b1`, CI 47545096936 success |
| #695 WL-685 م10 | OPEN, head `852e33d6` (CI 47553604530 success; 47571376143 in progress) |
| #696 WL-687 ف5 | OPEN, head `f206f136`, CI 47552456434 success |
| #697 WL-683 م8 | **OPEN (created 21:29:04Z)**, head `1b975da8`, CI 47571430136 in progress |
| WL-688 (م2 bundle) | branch `wl-688-m2-bundle` returns 404; commit `a17c3621` returns 422. It does not exist on GitHub |
| Integration protection | `required_approving_review_count: 0`; contexts `["فحص الجودة الكامل"]`; `strict: false`; `enforce_admins: true`; force-push and deletions `false`; conversation resolution `false` |
| `main` protection | unchanged: count 1, same check, `enforce_admins`, conversation resolution `true`, no force-push or delete |
| Owner approvals | `xuuux-voox` APPROVED #692 (21:06:11Z, `be9418db`), #693 (21:06:28Z, `32200c63`), #694 (21:07:05Z and 21:07:32Z, `ff4fc9b1`), #695 (21:07:57Z, `852e33d6`), #696 (21:08:14Z, `f206f136`). All have empty bodies. #697 has no review |

## Fingerprints (cited vs actual blobs)

| Path | Cited | `28615b5b` | `c01eee32` / `32200c63` | PR head | Result |
| --- | --- | --- | --- | --- | --- |
| `src/root-of-trust/production-runtime.mts` | before `67aa6a5b…` ⇒ after `5b6ebe24…` (matrix L19, directive L22, package §10.4) | `67aa6a5b` | `67aa6a5b` | #694 `ff4fc9b1`: `5b6ebe245baea7f67e78a90f59fc8b76a34e1736` | **match** |
| `src/root-of-trust/halt-switch.mts` | `617b2708…`, not to be touched | `617b2708` | `617b2708` | `617b2708` on all six PR heads | **match, untouched** |
| `.github/workflows/ci.yml` | `5e6218f9` (package §10.5) ⇒ `12981df9` (WL-685 review) | `5e6218f9` | `5e6218f9` | #695 `852e33d6`: `12981df9` | **match** |
| §10.6 base files (`production-entry.mjs`, `production-door.mjs`, `db.mjs`, `factor-secrets-credential-dir.mjs`, `royal-console.mjs`, `problem.mjs`, `config/royal-console.yaml`) | package measured on `28615b5b` | — | identical blobs at `c01eee32` | no PR (WL-688 lost) | Base unchanged, so the §10.6 map can still be re-applied. It is **unimplemented** |
| Matrix commit cells `320a2a01`, `40512067`, `098a7f51` | — | — | — | each is an ancestor of its branch but **not the head** (`1b975da8`, `852e33d6`, `be9418db`) | stale |
| Matrix commit `a17c3621` (م2) | — | — | — | not present | **non-existent** |

## Prior findings: status at `32200c63`

| Finding | Status | Evidence |
| --- | --- | --- |
| M-1 status vocabulary | **Closed (form).** Every الحالة cell (matrix L18–L37) now uses exactly one key value, and the decision state moved to the القرار column. **But the value is wrong for م2** (see N-1) | `docs/EXECUTION_MATRIX.md:10-11,18-37` |
| M-2 م6 fence | **Closed** | directive L27 «وسياجٌ إلزاميٌّ في الإنتاج … superuser خارجَ السياج، لا يُغلَق»; matrix L24 |
| M-3 §13.2 scope / R3-A-01 | **Closed.** §13.2 is limited to the tools, adapters and implementation PRs (ق-6, ر1). §13.3 keeps the R3-A-01 closure verdict and the council rounds, including the fourth, with the council. The status line mirrors this. Residual: N-6 (Low) | ADR 0007 L3, L531–L537; directive §5.6 L79–80 |
| M-4 verbatim owner text | **Mostly closed.** The annex `WL-682-annex-owner-text-excerpts.md` holds the quoted excerpts and says honestly that the full text is not in the repo. Residual: directive L30 «والمالكُ أفادَ بإنشائها (‏الملحق ح2)» has no matching excerpt in ح2 (annex L21), and the owner's later م9 authorization to change the protection is not in the annex (see N-2) | annex L16–L23 |
| L-1 EXT-6 | **Closed** | matrix L18 |
| L-2 labels | **Closed** | matrix L12, L32, L35; directive L33, L84 |
| L-3 §12 / W-P1 | **Closed** | ADR 0007 L538 |
| L-4 review path | **Partly closed.** Both reports are committed. The governance row's commit and CI cells still read «يُحدَّث», and its review cell already says «عولِجَت» before this re-review | matrix L18 |
| INFO م3 / م10 | **Closed** | directive L24; matrix L28 |
| INFO HANDOFF truncation | **Open (cosmetic).** The title is still cut off at «وانحر» | `docs/HANDOFF.md:16` |

## New findings

### HIGH

**N-1. The م2 row claims «منفذ» for a branch and commit that do not exist.** `docs/EXECUTION_MATRIX.md:20` gives الحالة = «منفذ», PR/branch = `wl-688-m2-bundle`, commit = `a17c3621`. The key (L10) defines «منفذ» as «التزامٌ في فرعِ عمل». The branch returns 404 and the commit returns 422. Nothing on GitHub supports the claim, so this is an execution overclaim on the protected-file bundle (7 files plus `config/royal-console.yaml`). The same assumption appears in `docs/roadmap/05-work-log.md:5` and `:27` («التنفيذُ في `WL-683`…`WL-688`») and in `docs/HANDOFF.md:16`.

### MEDIUM

**N-2. م9 and integration protection are stale and now false.** The PR says the count is 1, nothing changed, and the row is waiting on the owner. The measured value is now `required_approving_review_count: 0`, changed under the owner's م9 authorization. Only that field changed, and `main` is untouched. Affected text:
- directive L30 («انحرافٌ مقيسٌ عن الخيار»), L46 (`**1**` … `**لا**`), L52–53 (the «الأثر» paragraph about needing another account's approval), and L54 («لم يُغيَّرْ شيء»);
- matrix L27 (الحالة «بانتظار المالك», العائق «موافقةٌ مطلوبةٌ = 1 خلافَ الخيار أ», next step «قرارُ المالك»);
- work log L1 (the title «وانحرافٌ مقيسٌ في حمايةِ التكامل (‏موافقةٌ مطلوبةٌ = 1)»), L10 (item 4), and L26 («حمايةُ التكامل لم تُعدَّل»);
- `docs/HANDOFF.md:16`. The title ends in «وانحر» and should not carry the obsolete deviation.

The owner's authorization to make this change is not quoted in the annex, and the record does not say who applied the change or when. The only م9 quote, at annex L21, is «تحقق من الإعداد الحالي…», which authorizes measurement, not modification.

**N-3. PR, commit and CI columns are stale for five rows, and #697 is missing.**
- L18 (governance): commit/CI «يُحدَّث» should be `32200c63` and run 47548804983 success.
- L19 (م1): PR column has no PR. It should be **#694** · `ff4fc9b1` · 47545096936 success. Review cell «بعدَ فتحِ الطلب» and blocker «الدفعُ في الطابور» are stale. Also, no `docs/reviews/WL-684/` exists on `ff4fc9b1`, so the root-of-trust review is not yet documented.
- L26 (م8): should be **#697** · `1b975da8` (not `320a2a01`), CI 47571430136 in progress. Blocker «الدفعُ في الطابور» is stale.
- L28 (م10): should be **#695** · `852e33d6` (not `40512067`). The CI review `docs/reviews/WL-685/ci.md` approved `40512067`. The row must say the review head differs from the PR head.
- L31 (ف4): `098a7f51` should be `be9418db`. The security and quality reports on the branch reviewed `fb1a0240`. CI 47551104838 success.
- L32 (ف5): should be **#696** · `f206f136` · 47552456434 success. No `docs/reviews/WL-687/` exists.

**N-4. The owner's GitHub approvals are not recorded, and the PR does not stop them from being misread.** `xuuux-voox` approved #692–#696 at 21:06–21:08Z with empty bodies. The matrix has no field for this, and nothing says what those approvals mean. Per the owner's own rule («لا تعتبر اعتماد المالك دليلاً على أن العمل نُفذ», annex L30) and directive §5.4–5.5, the PR must state that:
- each is a sovereign owner approval that satisfies the GitHub gate;
- it is not an independent technical review, not an Article 11 council verdict, not test or hardware evidence, and not a debt closure;
- it does not waive §5.4. Blocking findings on each PR must still be resolved or answered in writing before merge, including the WL-686 S-1…S-3 conditions and this re-review.

The الحالة value must not be raised to «مراجع» on the basis of these approvals.

**N-5. The record does not formally state that the old conditions were superseded rather than met.** ADR 0007 §7 (L229) requires separate explicit approvals for five items. §13.1 (L519–L529) lists the five and marks items 2, 3 and 5 «معتمَد/معتمَدة». The owner's own §7 instruction, quoted at annex L30 («أزل اشتراط الموافقات البشرية الخارجية»), and §13.2 replace the external-human-approval part. No sentence says that the condition as written in §7 was **not met** and was **replaced** by owner decision. The same applies to WL-681 L549, where ش1 «يحتاجُ اعتمادَ المالكِ والمراجعِ معاً». Directive §2 L32–34 lists ش1–ش3 as approved with no reviewer co-approval and no statement that the owner, as final authority, superseded the reviewer half. A future reader could take §13.1 as "the §7 approvals were obtained."

### LOW

**N-6. §13.3 does not explicitly keep ADR §9 item 6.** ADR L268 says «ويُطلَقُ المجلسُ قبلَ تمكينِ أيِّ مصدرِ حداثةٍ إنتاجيّ». §9 item 3 bans production enablement before independent review. §13.2 covers «طلباتِ التنفيذ», which would include ف6 or an edit to `SUPPORTED_FRESHNESS_BACKENDS`. §13.3 L537 keeps "council rounds mentioned in this decision" only by implication. One explicit line removes the ambiguity.

**N-7. The «منفذ» gloss is an executor addition that does not fit settings.** Matrix L10 adds the gloss «(‏التزامٌ في فرعِ عمل)» to the owner's §31 key. After N-2, م9 is an applied setting, not a commit. Reword the gloss to «التزامٌ في فرعِ عمل، أو إعدادٌ مُطبَّقٌ مقيس» and mark it as an executor gloss. Optionally, use «مختبر» where CI on the current PR head is green, and «مراجع» only where a `docs/reviews/<WL>/` report on that head has no open blocking finding.

### INFO

- No debt is closed anywhere in the diff. `06-debt-register.md` is untouched. RISK-0054 = NO-GO is kept (matrix L37, ADR §13 header, PROJECT_STATUS L1). M0.06 is not registered (directive §4, matrix L25). No hardware claim is made: ش1 and م4–م6 stay «بانتظار عتاد», and §13.1 assigns NV allocation on the real TPM to the owner. No overclaim of approval was found other than N-1.
- §13 scope is correct. It keeps the evidence requirements (C1–C10 on real hardware, replay, consistency, outage), keeps §9 item 4 (the executor issues no state-changing TPM command), and keeps the §12 per-stage owner go. It does not touch `config/external-review.yaml` or Article 11.
- #693 will conflict textually with #694 and #697 in `PROJECT_STATUS.md`, `docs/HANDOFF.md`, `docs/roadmap/05-work-log.md` and `config/work-log-ids.yaml`. That is expected for stacked work-log entries. Re-run the guards after each merge.

## Required edits (precise)

1. **`docs/EXECUTION_MATRIX.md:20` (م2 + ش3 + م3):** set الحالة to «مخطط». Replace PR/branch and commit with «— (‏فرعُ `wl-688-m2-bundle` والالتزامُ `a17c3621` غيرُ موجودَين على GitHub؛ مفقود)». Set the blocker to «يُعادُ بناؤه على §10.6 بعدَ دمجِ #694 (‏بصمةُ `production-runtime.mts` = `5b6ebe24`)». Note that the §10.6 base blobs are unchanged at `c01eee32`.
2. **`docs/roadmap/05-work-log.md:5,27` and `docs/HANDOFF.md:16`:** replace «`WL-683`…`WL-688`» with «`WL-683`…`WL-687`؛ و`WL-688` (‏م2) مفقودٌ يُعاد».
3. **م9: directive L30, L46, L52–54.** Record the measured after-state: count `0`, every row in the §3 table «نعم», and the measurement time. State who applied the change, when, and under which owner text. State that only `required_approving_review_count` changed (1 ⇒ 0) and that `main` was not touched. Replace «لم يُغيَّرْ شيء» and remove the obsolete «الأثر» paragraph.
4. **Annex `WL-682-annex-owner-text-excerpts.md` (ح2, L21):** add the owner's verbatim م9 authorization to change the setting, and his statement that he created the protection. If no such quote exists, change directive L30 to measured fact only («200 بعدَ أن كانت 404 في `WL-681`»).
5. **Matrix L27 (م9):** set الحالة to «منفذ» (setting applied and measured), evidence to `gh api …/protection` ⇒ count 0, blocker to «—», and next step to «—».
6. **Work log L1, L10, L26:** remove «انحرافٌ مقيس (‏موافقةٌ مطلوبةٌ = 1)» and «لم تُعدَّل», and record the change under owner authorization. Do the same in the HANDOFF L16 title.
7. **Matrix PR/commit/CI cells:** L18: `32200c63`, 47548804983. L19: #694 · `ff4fc9b1` · 47545096936. L26: #697 · `1b975da8` · run 47571430136. L28: #695 · `852e33d6`, and note that the CI review was on `40512067`. L31: `be9418db` · 47551104838, and note that the reviews were on `fb1a0240`. L32: #696 · `f206f136` · 47552456434. Remove every «الدفعُ في الطابور» and «بعدَ فتحِ الطلب».
8. **Owner approvals:** add a note under the matrix, or a column, giving `xuuux-voox` APPROVED #692–#696, 2026-12-05 21:06–21:08Z, empty body, on the heads listed above. Add the sentence: «موافقةُ المالكِ السياديّةُ تُستوفى بها بوّابةُ GitHub؛ ليست مراجعةً تقنيّةً مستقلّة، ولا حكمَ مجلسِ المادة 11، ولا دليلَ تنفيذٍ أو عتاد، ولا إغلاقَ دين، ولا تُسقِطُ §5.4 (‏الملاحظاتُ الحاجبةُ تُعالَجُ قبلَ الدمج)».
9. **ADR 0007 §13.1 (before the table, about L519):** add «شرطُ §7 (‏موافقاتٌ مستقلّةٌ صريحةٌ على البنودِ الخمسة) **لم يُستوفَ بصيغتِه**؛ أُزيلَ اشتراطُ الموافقةِ البشريّةِ الخارجيّةِ بقرارِ المالكِ (‏الملحق ح3) وحلَّت محلَّه §13.2 في نطاقِها، وما في الجدولِ قرارُ المالكِ ش1 لا موافقاتٌ خمسٌ منفصلة». Add a matching line to directive §2 for ش1–ش3: «ما اشترطَته `WL-681` من اعتمادِ المالكِ والمراجعِ معاً تجاوزَه المالكُ بصفتِه صاحبَ القرارِ النهائيّ؛ لا يُدَّعى اعتمادُ مراجع».
10. **ADR 0007 §13.3 (Low):** add «§9 البندان 3 و6 باقيان: لا تمكينَ لمصدرِ حداثةٍ إنتاجيٍّ (‏ف6/`SUPPORTED_FRESHNESS_BACKENDS`) قبلَ جولةِ المجلسِ بالمادة 11؛ ومراجعةُ §13.2 لا تكفي له».
11. **Matrix L10 (Low):** reword the «منفذ» gloss as described in N-7.
12. **Matrix L18 (governance row):** set the review cell to «مراجعُ السيادة: تغييراتٌ مطلوبة (‏`b6630569`)؛ إعادةُ المراجعة على `32200c63`: تغييراتٌ مطلوبة (‏N-1…N-5)», then update it after the fixes. Fix the HANDOFF title truncation.

## Verdict

**REQUEST CHANGES: 0 Critical, 1 High, 4 Medium, 2 Low.**

All prior Medium findings M-1 to M-3 are closed, and M-4 is mostly closed. L-1 to L-3 are closed, and L-4 is partly closed. Fingerprints match at `c01eee32` and on the PR heads, and `halt-switch.mts` is untouched everywhere. No debt is closed, RISK-0054 stays NO-GO, M0.06 is not registered, and there is no hardware claim. ADR §13 is scoped correctly and keeps R3-A-01 with the council.

The PR still cannot merge as an accurate sovereignty record for three reasons:
- **(N-1)** it presents the lost WL-688 bundle as implemented;
- **(N-2, N-3)** its م9 protection record and PR/commit columns contradict the measured state;
- **(N-4, N-5)** it neither records the owner's GitHub approvals with their limits nor states formally that the old §7 and reviewer co-approval conditions were superseded, not met.

All required edits are documentation-only.
