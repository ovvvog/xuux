# Technical review: PR #692 (WL-686): quality, tests, guards, project memory

## Reviewer
- Role: independent technical reviewer (quality, tests, guards, project memory). I am not the implementer and made no commits, comments, pushes or merges. This is a technical review and does not count as human approval.
- Model: Perplexity Computer (Claude Opus 5.5), sub-agent `/root/egress_tests_reviewer`.
- Independence: I wrote none of the code. Every check below ran in a separate throwaway worktree (`/home/user/workspace/rv-692-qa`, detached at FETCH_HEAD), which was removed at the end.

## Scope and commit
- PR #692 `wl-686-inference-egress` → `wl-532-533-integration`. Head `fb1a02407a388cdcb2f30ef17ae8f8d2b61fda41`. Merge-base = `c01eee32`, which is also the current base head.
- Commits: `bcf2c858` fix(inference), `695b7459` test(inference) fixture key, `fb1a0240` docs(roadmap) regenerate the unified register.
- 22 files changed (+1161/−146).
- Covered: test meaningfulness (`tests/inference/https-egress.test.mjs`, `https-adapter.test.mjs`, `providers.test.mjs`, `tests/helpers/inference-egress.mjs`), absence of weakening, policies.yaml, the WL-686 entry, WL-682..685 gaps, LIVE-81, debt counts, protected files, and light guards.
- Not covered: the full suite (CI only). Code-correctness review of egress semantics went only as deep as test quality needed.

## Findings

### Blocking / High
None.

### Medium
None.

### Low
- **L1: Work-log names the wrong production env variable.** WL-686 §«ما تمَّ فعلاً» 1 says production is `XUUX_STATE_ENV=production`. The code reads `STATE_ENV` (`src/root-of-trust/production-boot.mts:42`, `src/persistence/db.mjs:49`). The new test and `guard-inference` I13 both use `STATE_ENV: 'production'`. The behaviour is correct and fails closed in every mode, so only the text is wrong.
  Fix: replace `XUUX_STATE_ENV` with `STATE_ENV` in the entry. This is a docs-only commit.
- **L2: The destination-mismatch check runs after authorization.** `EGRESS_HTTPS_DESTINATION_MISMATCH` (registered URI ≠ `envelope.expectedUri`) is detected inside the transport. That is after `enforcementPoint.authorize` (quota debit by `measured.bytes`) and after the ticket is consumed. The result is that a misconfigured binding spends egress quota and is logged as `egress.refused / EGRESS_TRANSPORT_FAILED` instead of being refused before authorization. No socket opens: the test asserts `server.calls.length === 0`. G6 holds either way, because the refusal is recorded. The cost is wasted quota and a less precise refusal code.
  Fix (optional, follow-up is acceptable): compare the adapter's `endpoint` with the registered `destination.uri` before `send`. For example, the gate could expose a read-only `destinationUri(id)`, or the adapter could check at build time. Add a test assertion that no `egress-bytes` debit happens on a mismatch.

### Info
- **I1: The tests are meaningful, and mutations prove it.** I applied each mutation in the worktree, then restored the file and confirmed the tree was clean:
  | Mutation | Result |
  |---|---|
  | `instanceof EgressGate` → `instanceof Object` | guard:inference exit 1; https-egress 2/5 fail |
  | `import 'node:https'` added to `src/inference/providers.mjs` | guard:inference exit 1 (I13); https-egress 1/5 fail (structural closure test) |
  | envelope header bytes removed from `bytes` in `egress-gate.mjs` | https-egress 1/5 fail |
  | `expectedUri` mismatch check disabled in `https-transport.mjs` | https-egress 1/5 fail |
  - The tests use a real `EgressGate`, a real PDP/PEP from the real policy bundle, and the real `createHttpsEgressTransport` against a local TLS server.
  - The secret appears neither in logs nor in error messages.
  - The refusal paths (unregistered destination, unapproved destination, unauthorized actor, URI mismatch) all assert that nothing is transported and that the refusal is logged.
- **I2: The test destination does not touch `config/policies.yaml`.** The helper copies `config/` to a temp dir and appends `adapter:provider-test` there. If the source line ever changes, the helper throws loudly instead of guessing. policies.yaml blob is `5ccc48a4…` at both base and head.
- **I3: Small residual gaps, not blocking.** In the mismatch case `egress.transported` is not asserted; that is fine because the helper wrapper counts the call before the transport refuses. The `providers.test` entry for real config only checks construction (`transported.length === 0`). Neither weakens anything.
- **I4: `guard:inference` needs `npm run build` first.** In a fresh worktree it fails until the build runs, because `egress-gate.mjs` imports the compiled `production-boot.mjs`. This was already true at base and is not caused by this PR.
- **I5: CI was not finished at review time.** «فحص الجودة الكامل» was IN_PROGRESS on `fb1a0240`. This review does not cover the full suite.

## Checklist
| Check | Result | Evidence |
|---|---|---|
| No test deleted, weakened, newly skipped or `.only` | ✅ | Removed test lines: two call sites only, replaced with egress-bound calls. assert count: https-adapter 40→43, providers 28→29, https-egress 0→28. `test()` count: 14→14, 14→14, 0→5. Diff grep for `skip`/`todo`/`only`/`timeout` finds only a new `timeoutMs: 5_000` adapter option in the new test (not a test timeout). |
| No timeout raised | ✅ | `package.json` unchanged (`--test-timeout=120000/240000` intact) |
| `config/policies.yaml` unchanged | ✅ | not in diff; blob `5ccc48a4…` at both base and head |
| Protected files untouched | ✅ | none of production-entry, production-door, db.mjs, factor-secrets-credential-dir, royal-console.mjs, royal-console.yaml, problem.mjs, production-runtime, halt-switch, version.json appear in `git diff --name-only c01eee32 HEAD` |
| WL-686 entry: top of the log, Article 6 template | ✅ | first entry; it has the fields المنفِّذ / المسار / الحالة / ما تمّ / الدليل / ما لم يتمّ / الديون / الـcommit / الأثر / الملفات |
| «الملفات المتأثرة» = diff | ✅ exact | `diff` of the sorted list against `git diff --name-only` is empty (22/22) |
| Entry evidence claims | ✅ (except L1) | `node --test tests/inference/*.test.mjs tests/egress/*.test.mjs tests/notifications` → 133 tests / 131 pass / 0 fail / 2 skipped, exactly as claimed. https-egress 5/5 as claimed. The mutation claims for I13 and instanceof reproduced. |
| WL-682..685 gaps | ✅ | 4 `allowed_gaps` entries with reason «محجوز… (سابقةُ WL-529)… يُحذَفُ عندَ دمجِه», mirrored in `docs/audit/work-log-id-map.md` as «محجوزٌ مؤقّت», same form as the WL-609/610 precedent. guard:work-log-ids passes (max WL-686, 26 declared gaps). |
| LIVE-81 not closed | ✅ | rows in §4.6 and §8 only gain a dated WL-686 note; no `~~`/🟢 marker. The unified register still shows «بلا علامةِ إغلاق · صنف C». |
| Debt counts unchanged | ✅ | UNIFIED_DEBT_REGISTER: 68 rows + RISK-0054 at both base and head; A=0 B=2 C=15 D=49 E=2 at both. `gen-unified-register --check` passes. |
| PROJECT_STATUS first line / HANDOFF / READINESS regenerated | ✅ | new first «آخر تحديث» WL-686 line; HANDOFF window rolled (WL-674 dropped as generated); READINESS G6/M6.05 cite WL-686 |

## Commands and results
```
git fetch origin wl-686-inference-egress; git worktree add rv-692-qa FETCH_HEAD   # fb1a0240
npm ci                                   → 0
npm run build                            → 0
npm run guard:inference                  → 0 (exit 1 before build, see I4)
npm run guard:work-log-ids               → 0
npm run guard:project-state              → 0 (all six consistency guards pass)
npm run guard:doc-counts                 → 0 (51 guards, 313 test files)
npm run guard:skip-baseline              → 0
npm run typecheck                        → 0
npx eslint <changed .mjs>                → 0
npx prettier --check <changed .mjs/.yaml> → 0
node scripts/gen-unified-register.mjs --check → 0
node --test tests/inference/https-egress.test.mjs tests/inference/https-adapter.test.mjs tests/inference/providers.test.mjs
                                         → 33 tests, 33 pass, 0 fail, 0 skip
node --test --test-concurrency=1 --test-timeout=120000 tests/inference/*.test.mjs tests/egress/egress-gate.test.mjs \
  tests/fence/effects.test.mjs tests/notifications/external-delivery.test.mjs tests/notifications/r5-b-04-email-egress.test.mjs \
  tests/policy/quota.test.mjs tests/production/wl-309-quarantine-reporters-sealed.test.mjs tests/tooling/guard-authorization.test.mjs
                                         → 156 tests, 149 pass, 0 fail, 7 skipped
node --test tests/inference/*.test.mjs tests/egress/*.test.mjs tests/notifications → 133 / 131 pass / 0 fail / 2 skipped
```
- The 7 skips are all pre-existing environment conditions: DATABASE_URL ×5, XUUX_CGROUP_PARENT ×1, live Telegram/SMTP credentials ×2 (the last two are counted in the second run).
- I ran no full suite, so the push lock was not needed.

## Verdict
**Approve technically (non-blocking).**
- No blocking or medium findings.
- The tests are real and mutation-sensitive, nothing was weakened, policies and protected files are untouched, and project memory is accurate and consistent.
- L1 is a one-word docs fix, recommended before merge.
- L2 is an optional hardening item that can go to a follow-up.
- Merge should still wait for the CI «فحص الجودة الكامل» result on `fb1a0240`.
