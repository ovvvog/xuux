# Technical review: PR #695 (WL-685). Role: CI and gates

- **Reviewer:** /root/ci_reviewer (Perplexity Computer agent), CI and gates role. The orchestrator model is Claude Opus 5.5.
- **Independence:** I am not the implementer of WL-685 and I made no commits to the branch. This is a documented technical review, not human approval. I did not push, comment or merge, and I did not touch branch protection.
- **Scope:** `.github/workflows/ci.yml` (blob 5e6218f9 → 12981df9), `scripts/ci-needs-verdict.mjs` and its test, `scripts/check-scope-drift.mjs` with `tests/external-review/scope-drift-check.test.mjs`, `scripts/verify-bot-pr-ci.mjs`, `tests/tooling/ci-gates.test.mjs`, `tests/external-review/ops-1-adversarial.test.mjs`, the WL-682..684 gaps (`config/work-log-ids.yaml`, `docs/audit/work-log-id-map.md`), branch protection (read-only), and CI run 47547594974.
- **Commit:** head `405120678f194124a01d869a65c20c13df6ffa5e` on base `wl-532-533-integration@c01eee32`.

## Verdict
**Approve (technical). No blocking findings.** The owner's م10 conditions hold. No test or step was deleted. Nothing is skipped, and there is no `continue-on-error`. No timeout is above 60. «فحص الجودة الكامل» is still the only required context, and it fails unless both `validate` and `tpm-sim` are `success`. No protection change is needed. CI run 47547594974 passed all four jobs.

## Evidence

### 1. Steps before and after (parsed with PyYAML, all jobs)
- Base: 86 steps. Head: 93 steps.
- Two steps were removed from `validate`, and both appear byte-identical (name, run/uses, with, if, id, env) in `tpm-sim`:
  - «اختبارات محاكي TPM على swtpm (WL-374)» (`id: tpmsim`, `bash scripts/tpm-sim-ci.sh`)
  - «رفع TAP للمحاكي أثرًا دائمًا» (keeps its `if: always() && steps.tpmsim.outcome != 'skipped'` and `if-no-files-found: error`)
- `validate` gained no steps. Every other `validate` step is still present, in the same order (checked programmatically).
- New steps: `tpm-sim` has its own checkout (`fetch-depth: 0`), setup-node, `npm ci`, the LIVE-47 pidfd check (same text) and `npm run build`. `quality-gate` has a sparse checkout and the verdict step. The `gate-report` step only switched from `needs.validate.result` to `needs.quality-gate.result`.
- The script `scripts/tpm-sim-ci.sh` is unchanged and still fails on any `# SKIP` except `XUUX_CHANNEL_POC`.
- Environment parity: `validate` has job-level `DATABASE_URL` and `XUUX_LEGACY_PG_URL` plus Postgres services, and `tpm-sim` has neither. No file under `tests/sim/` reads those variables or imports the PG helpers. The only env vars they use are `XUUX_TPM_SIM`, `TPM2TOOLS_TCTI`, `XUUX_CHANNEL_POC`, `GUARD_BASE` and `WB_FAKE_MODE`. CI confirms it: the TAP counts are identical, see §5.

### 2. Job structure
| job | name | needs | if | timeout | continue-on-error | matrix |
|---|---|---|---|---|---|---|
| validate | فحص الجودة — الحزمة والحواجز | — | — | 60 | — | — |
| tpm-sim | اختبارات محاكي TPM على swtpm (WL-374 · WL-685) — وظيفة متوازية | — | — | 60 | — | — |
| quality-gate | **فحص الجودة الكامل** | [validate, tpm-sim] | always() | 10 | — | — |
| gate-report | تقرير البوابتين G0 و G1 | [quality-gate] | always() | — | — | — |

- Only one job in `ci.yml` carries the name «فحص الجودة الكامل». No job uses a matrix, so no `(…)` suffix can change the context name.
- In the other workflows the name appears only in comments. None of them creates a check or status with that name.
- `if: always()` is the right choice. With `!cancelled()` or `success()`, a cancelled or failed run would skip the gate, and protection reads a skipped required check as passing. With `always()` the gate runs and reports failure.

### 3. Trying to break the verdict script (`scripts/ci-needs-verdict.mjs`, `EXPECTED_JOBS="validate tpm-sim"`)
| NEEDS_JSON / EXPECTED_JOBS | exit |
|---|---|
| both success (with `outputs`) | 0 |
| tpm-sim skipped / cancelled / failure | 1 / 1 / 1 |
| tpm-sim missing; `{}` with no result; `"Success"`; `"success "`; `["success"]` | 1 each |
| extra job `x` in needs | 1 |
| `{}` | 1 |
| EXPECTED_JOBS empty | 2 |
| EXPECTED_JOBS=`validate` only (needs has tpm-sim) | 1 |
| `[]`, `null`, empty string, `{bad` | 2 each |
| `__proto__` key in needs; `__proto__` or `constructor` in EXPECTED_JOBS | 1 each |
| duplicate expected `validate validate tpm-sim` | 0 (harmless) |
| duplicate JSON key `tpm-sim` failure then success | 0 (see I-1) |

I could not make it pass when any required job was not literally `success`.

### 4. Protection (read-only `gh api …/protection/required_status_checks`)
- `main` and `wl-532-533-integration` both have `contexts: ["فحص الجودة الكامل"]`, `checks: [{context: "فحص الجودة الكامل", app_id: 15368}]`, `strict: false`.
- Check runs on head 40512067: exactly one «فحص الجودة الكامل» (app 15368, success), plus the other three jobs. Their names differ, so they are not required.
- So the same name is satisfied by the same app, and **no protection change is needed**.

### 5. CI run 47547594974 (pull_request, head 40512067): completed / success
| job | result | started → completed (UTC) | duration |
|---|---|---|---|
| فحص الجودة — الحزمة والحواجز (validate) | success | 17:23:47 → 17:55:31 | 31m44s |
| اختبارات محاكي TPM … (tpm-sim) | success | 17:23:48 → 17:29:01 | 5m13s (TPM step 4m43s) |
| فحص الجودة الكامل (quality-gate) | success | 17:55:32 → 17:55:36 | 4s |
| تقرير البوابتين G0 و G1 | success | 17:55:38 → 17:55:42 | 4s |

- Verdict log: `✓ validate: success`, `✓ tpm-sim: success`, `CI_NEEDS_ALL_SUCCESS`.
- The `tpm-sim-tap` artifact was uploaded (24,223 B). It shows tests 393, pass 391, fail 0, skipped 2. Both skips are the allowed `XUUX_CHANNEL_POC` ones.
- The base run 47522906097 (c01eee32) had the same TAP: 393/391/0/2. So no sim test was lost when the step moved.
- For comparison, the base single job «فحص الجودة الكامل» took 53m22s (13:03:26 → 13:56:48). The TPM step took 4m22s to 5m34s across the last five integration runs. Runner speed varies a lot, so 31m44s here should not be read as the expected margin. The real gain is removing about 4.5 to 5.5 minutes from the critical path.

### 6. `check-scope-drift.mjs` (LIVE-16 classifier)
This classifier only decides whether an auto-measurement runs. It is not a merge gate. Behaviour:
- A `tpm-sim` failure or cancellation is foreign, so the run is not eligible. Same as before, when the TPM step failing inside `validate` was also foreign.
- A failed verdict step in `quality-gate` is ignored as a dependent failure. Any other failed step in `quality-gate` (for example checkout) is foreign. A lone verdict failure is `NO_SELF_FAILURE`, so not eligible.
- Legacy-shape runs (the old `validate` named «فحص الجودة الكامل») are still classified the same way (test م١١).
- The step-name exception is tied to the job name `requiredGate` **and** the exact verdict-step name.
- No weakening found. Jobs with conclusion `skipped` are ignored, as they were before.

### 7. `verify-bot-pr-ci.mjs`
Only the doc comment changed. `REQUIRED_CONTEXT` is still `'فحص الجودة الكامل'`, and the logic is unchanged.

### 8. Tests and assertions changed
- Removed assertion lines: `ci.jobs.validate.name === 'فحص الجودة الكامل'`, in two places. Each was replaced by stronger checks: the name is on `quality-gate`, and exactly one job has that name.
- `gate-report.needs` now equals `['quality-gate']`.
- Two JSDoc/import lines were reworded.
- No test case was removed.

## Findings
- **Blocking / High / Medium:** none.
- **L-1 (low, documentation): the WL-682..684 gap reasons omit the PR number.** The brief's template is «محجوز لطلب مفتوح #N (WL-529 precedent)». The entries say «محجوز لطلب مفتوح (WL-529 precedent)» with no `#N`. Measured mapping: WL-682 → #693 (`wl-682-governance-execution-matrix`), WL-684 → #694 (`wl-684-live68-reader-floor`). WL-683 (version.json M8, root) has **no open PR** at review time, so calling it «لطلب مفتوح» is not yet accurate. Fix: add `#693` and `#694`, and give WL-683 the reason «محجوز لحزمة الجذر (م8) بلا طلبٍ مفتوحٍ بعد». Whichever of #693, #694 or #695 merges second must remove the now-satisfied gap (merge-order note).
- **I-1 (info): duplicate JSON keys.** `JSON.parse` keeps the last duplicate key, so crafted input with a failing then succeeding `tpm-sim` passes. This is not reachable: `NEEDS_JSON` comes only from `${{ toJSON(needs) }}`, which GitHub serialises from a map. No change required.
- **I-2 (info): same-trust model.** `quality-gate` runs the PR's own copy of `ci-needs-verdict.mjs`. A PR could change it, but that PR could just as well change `ci.yml`, and review covers both. No new trust boundary.
- **I-3 (info): side effect of `npm ci`.** Running `npm ci` in the review worktree runs `scripts/install-hooks.mjs`, which sets `core.hooksPath=scripts/hooks` in the shared `/home/user/workspace/xuux/.git/config`. It was a relative path that was already expected. I left it unchanged.

## Commands run
```
git -C /home/user/workspace/xuux fetch origin pull/695/head && git -C … worktree add /home/user/workspace/rv-695 FETCH_HEAD
git diff c01eee32 HEAD -- .github/workflows/ci.yml scripts/ tests/ config/work-log-ids.yaml docs/audit/work-log-id-map.md
python3 (PyYAML) step-by-step comparison of base and head across all jobs
rg for env usage in tests/sim, tests/helpers, and the context name in .github/
npm ci
node --test tests/tooling/ci-needs-verdict.test.mjs                → 21/21 pass
node --test tests/external-review/scope-drift-check.test.mjs       → 27/27 pass
node --test tests/tooling/ci-gates.test.mjs                        → 21/21 pass
node --test tests/external-review/ops-1-adversarial.test.mjs       → 81/81 pass
node --test tests/sim/tpm-ceremony-guard.test.mjs                  → 8 tests: 4 pass, 4 skip locally (no XUUX_TPM_SIM; CI runs them)
NEEDS_JSON=… EXPECTED_JOBS=… node scripts/ci-needs-verdict.mjs     (25 crafted cases, §3)
gh api repos/ovvvog/xuux/branches/{main,wl-532-533-integration}/protection/required_status_checks   (read-only)
gh run view 47547594974 --json jobs ; gh run download 47547594974 -n tpm-sim-tap ; gh run download 47522906097 -n tpm-sim-tap
gh api repos/ovvvog/xuux/commits/40512067…/check-runs
gh pr list --state open
git worktree remove /home/user/workspace/rv-695
```
