# WL-688 / PR #698: independent security review

- Reviewer: independent security reviewer (not the implementer). This is not a human approval. I worked read-only: no push, no PR comment, no approval, no merge.
- Repo: `ovvvog/xuux`, PR #698, branch `wl-688-entry-bundle`.
- Head: `f457d49257315600daa39092a29dad75c218c3bf`. Commits on top of `ff4fc9b1`: `ac39f0da`, `f457d492`.
- Base: `wl-532-533-integration` (`4d5ced8a`).
- Clone: `/tmp/rev698`, which is separate from `/tmp/wt*`. The worktree was clean at the end; every mutation was reverted and `git status` is empty.
- Environment: Node v20.20.2. `npm ci` exited 0 and `npm run build` exited 0. The build is required because tests import `src/root-of-trust/index.mjs`, which only exists after `tsc`.

## Verdict

APPROVE WITH CONDITIONS. The conditions are listed at the end.

The security core is sound:
- I found no fail-open path.
- No secret is read from anywhere other than the credential dir.
- `attachGateway` has exactly one production call site and refuses a second attachment.
- `problem.mjs` does not leak error text.

The bar is not fully met, for two reasons:
1. CI on the head is red. A process guard fails: PS4, an unrecorded file.
2. The LIVE-80 wiring in `production-entry.mjs` has no test. Three mutations of it survive. Each survivor still fails closed at authentication.

## 1. Blob verification against WL-681 §10.6

I ran `git hash-object` on each file at `f457d492`.

| File | Measured | §10.6 / §10.2 | Guard map `WL688_OWNER_AUTHORIZED` |
| --- | --- | --- | --- |
| `scripts/production-entry.mjs` | `361912d0b1ae…` | match | match |
| `src/door/production-door.mjs` | `ffce9482e387…` | match | match |
| `src/persistence/db.mjs` | `8e543cb45b85…` | match (unchanged) | match |
| `src/authn/factor-secrets-credential-dir.mjs` | `a3d215714457…` | match (unchanged) | match |
| `src/console/royal-console.mjs` | `8317b4a213e9…` | match | match |
| `src/transport/problem.mjs` | `0ec199998e1d…` | match | match |
| `src/root-of-trust/production-runtime.mts` | `5b6ebe245bae…` | match (M1 / WL-684) | match |
| `config/royal-console.yaml` | `d4a189ec6c9a…` | match (§10.2; not in the guard closure, as §10.6 notes) | n/a |
| `tests/door/production-door.test.mjs` | `14c2e6d20855…` | match (§10.2) | n/a |

I also tested the guard's binding by blob, not by path:
- I removed `WL688_OWNER_AUTHORIZED.get(f) ??` (temporarily) from `tests/sim/tpm-ceremony-guard.test.mjs`. The WL-412/429 guard then fails and names six files: entry, credential-dir, royal-console, door, db, problem. `production-runtime.mts` is already covered by the WL-684 map. This is consistent with §10.6, which counted seven files on `28615b5b` before WL-684 was applied.
- I appended one comment line to `production-door.mjs`. The guard fails and names `src/door/production-door.mjs`. A post-approval edit therefore makes the file protected again.
- `GUARD_BASE` defaults to the frozen commit `8b9fca7a`, and the guard fails closed if that commit is missing.

There is one wording difference. The owner sentence in §10.6 names the map `WL681_OWNER_AUTHORIZED`, but the code uses `WL688_OWNER_AUTHORIZED`. The content is identical. I cannot verify the owner directive dated 2026-12-05 myself; it is only cited in comments.

## 2. Commands and results

| Command | Result |
| --- | --- |
| `npm ci` | exit 0 |
| `npm run build` | exit 0 |
| `node --test --test-concurrency=1 tests/door/*.test.mjs tests/console/*.test.mjs tests/transport/*.test.mjs tests/authn/factor-secrets-credential-dir.test.mjs tests/production/wl-673-reader-floor-publish.test.mjs` | 89 tests: 89 pass, 0 fail, 0 skipped. This meets the "≥ 86/86" bar. |
| `node --test tests/production/live-80-credential-dir-criterion.test.mjs` | 3/3 pass |
| `node --test tests/authn/*.test.mjs tests/tooling/unmounted-libraries.test.mjs` | 31/31 pass |
| `node --test tests/sim/tpm-ceremony-guard.test.mjs` | 8 tests: 4 pass, 4 skipped, 0 fail. The 4 skips are `pwsh unavailable` (environmental, pre-existing). The static WL-412/429 scope guard (test 8) passed and was not skipped. |
| `npm run guard:console` | exit 0 (18 refusal codes in both directions, including `CONSOLE_GATEWAY_ATTACHED`) |
| `npm run guard:transport` | exit 0 (43 refusal codes) |
| `npm run guard:api` | exit 0 |
| `gh pr view 698` / `gh run view 47579439919 --log-failed` | CI FAILURE on the head. The step is "حاجز ذاكرة المشروع (WL-329)" (`guard:project-state`): `PS4/UNRECORDED-FILE: config/unmounted-libraries.yaml تغيَّرَ ولا تُسمّيه «الملفات المتأثرة» في WL-688`. The "G0/G1 gates" job also fails as a consequence. |

I ran the entry process with `env -i`, `STATE_ENV=production` and no freshness backend:

| Scenario | Result |
| --- | --- |
| `XUUX_FACTOR_SECRETS=env` | exit 1, "not supported" (before the freshness check) |
| `XUUX_FACTOR_SECRETS=credential-dir` without `CREDENTIALS_DIRECTORY` | exit 1, `FACTOR_CREDENTIALS_DIR_MISSING` |
| `CREDENTIALS_DIRECTORY=relative` | exit 1, `FACTOR_CREDENTIALS_DIR_UNSAFE` |
| `credential-dir` with cwd ≠ repo | exit 1, "وثيقةُ مصادقةِ الملكِ غائبة" (item a) |
| `CREDENTIALS_DIRECTORY=/nonexistent/xyz` | boot continues and stops at "XUUX_FRESHNESS_BACKEND not set" (finding L-2) |

## 3. Mutations

I applied each mutation alone, ran the 92 targeted tests plus the three guards, then reverted. The harness is `/tmp/rev698-mut/run.mjs` and the output is `/tmp/rev698-mut/out.txt`.

| # | Mutation | Result | Killed by |
| --- | --- | --- | --- |
| M1 | `attachGateway`: drop the double-attach refusal | KILLED (3 fail) | console-attach-gateway "no replacing an attached gateway", "console built with a gateway refuses attach", door ⑦ |
| M2 | `attachGateway`: drop the `live` flag | KILLED | console-attach-gateway "old detach does not detach a newer attach of the same gateway" |
| M3 | `attachGateway`: drop the `call` shape check | KILLED | door ⑦ب, console-attach-gateway |
| M4 | door: no `detachConsole()` on close | KILLED | door ⑦ (views return `CONSOLE_GATEWAY_REQUIRED` after close) |
| M5 | door: skip `attachGateway` | KILLED | door ⑦ |
| M6 | door: no detach on the failure path | KILLED | door ③ |
| M8 | `problem.mjs`: `GATEWAY_ATTACHED` → 200 | KILLED | `guard:transport` (exit 1) |
| M7 | door: `CONSOLE_UNATTACHABLE` check removed | survived (near-equivalent) | none |
| M9 | entry: unknown `XUUX_FACTOR_SECRETS` no longer exits | SURVIVED | none |
| M10 | entry: `factorSecrets` not passed to `createProductionSystem` | SURVIVED | none |
| M11 | entry: credential-dir construction error no longer exits | SURVIVED | none |
| M12 | `attachGateway`: drop the identity check (item b) | survived (equivalent) | none |

The five mutations in §10.2 (console gateway, M1–M6/M8) all fall. The criterion is met.

Notes on the survivors:
- M7: without the check, the door calls `undefined(...)` and throws a TypeError. That still fails closed (detach no-op, repositories closed, error rethrown). Only the named code is not asserted.
- M9, M10, M11: these are LIVE-80 entry wiring. See M-1.
- M12: see item (b).

## 4. Targeted checks

- Fail-open: none found.
  - Door: every configuration check runs before repositories or `listen`. A failure after attach detaches and closes repositories. An enrollment write failure closes the port before rethrowing.
  - Entry: a door failure calls `system.close()`, then exits 1.
  - The gateway is built with `requirePoP: true`. Console views go through the gateway with session, rate limit and authorization. Door ⑦ shows that a view without a session gets `CONSOLE_VIEW_REFUSED` from the gateway.
  - A missing or failing secret provider gives `AUTHN_SECRET_MISSING` (king-auth.mjs:697-718). It never skips the second factor.
- Secret outside the credential dir: none.
  - The only path is `KingAuthenticator#readSecret` → `factorSecrets.read(factorRef)`.
  - The provider is built only from `CREDENTIALS_DIRECTORY`. It requires an absolute path, `NAME_PATTERN`, and `allowedNames`. The dir is re-checked on every read with lstat, is-dir, and no g/o write. Files are opened with `O_NOFOLLOW` and must be a regular file, mode 0400, owned by the process uid, and 32–4096 bytes.
  - Nothing reads secrets from env or config. Nothing fabricates a secret. The entry reads no material at boot.
- Double attachment: none.
  - `attachGateway` has one production call site (`src/door/production-door.mjs:342`).
  - A second attach is refused with `CONSOLE_GATEWAY_ATTACHED`, even for the same object. A console constructed with a gateway also refuses.
  - A stale detach has no effect.
  - A gateway forged before the door opens makes the door fail closed (tested in ⑦).
  - `sovereign-console.mjs` still constructs with `gateway: null`, and the HTTP server only receives the console reference.
- Error leakage in `problem.mjs`: none.
  - `problemFor` returns only `{code, message}` from the fixed `MESSAGE_BY_CODE` table, never exception text.
  - `GATEWAY_ATTACHED` → 500 is the right choice: it is an internal composition fault, not a caller error.
  - Credential-dir error messages contain the name, errno code, mode and uid, but no material. Criterion test ③ checks this.
- F3 ("ف3"): closed at component level, with evidence.
  - Door ⑦ uses the real production system from `withSystem` and the real `openProductionDoor`, over two rounds. Views are `GATEWAY_REQUIRED` before the door, reach the gateway while it is open, and are `GATEWAY_REQUIRED` again after close.
  - ⑦ب covers the shape check and the stale-detach behavior.
  - M4 and M5 confirm that these tests detect regressions.
  - End-to-end closure through the real process cannot be shown yet. `SUPPORTED_FRESHNESS_BACKENDS` is empty, so `production-entry.mjs` always exits before `createProductionSystem` (F6 / R3-A-01). This is a known dependency, not a defect of this PR.

## 5. Findings

| ID | Severity | Finding | Recommendation |
| --- | --- | --- | --- |
| P-1 | Blocking for merge (process, not security) | CI is red on `f457d492`. `guard:project-state` reports PS4/UNRECORDED-FILE: `config/unmounted-libraries.yaml` is changed in `f457d492` but is not listed under "الملفات المتأثرة" in the WL-688 entry (`docs/roadmap/05-work-log.md:26-40`). | Add the file to the WL-688 entry. This is a docs-only change with no protected blob. Then rerun CI until it is green. |
| M-1 | Medium (assurance gap; not exploitable) | The LIVE-80 entry wiring has no test. M9, M10 and M11 survive. The criterion test builds the provider "as the entry builds it" but never runs `production-entry.mjs`. Every survivor still fails closed at authentication, but a regression would silently disable LIVE-80 or hide an operator misconfiguration. | Add process tests in `tests/door/production-entry-process.test.mjs` (test-only, no protected blob). (1) `XUUX_FACTOR_SECRETS=env` must exit 1 with "not supported" and not "FRESHNESS". (2) `credential-dir` without `CREDENTIALS_DIRECTORY` must exit 1 with `FACTOR_CREDENTIALS_DIR_MISSING`. These kill M9 and M11. M10 cannot be tested in a process until F6 is resolved; a static assertion that `factorSecrets` is passed is a possible stopgap. Otherwise, record it as debt. |
| L-1 | Low (item a) | `loadKingAuthPolicy({ dir: 'config' })` resolves relative to cwd. The authenticator in the system uses `loadKingAuthPolicy()`, which resolves relative to the module (`DEFAULT_KING_AUTH_CONFIG_DIR`). If cwd is not the repo, boot exits 1 (tested). If cwd contains another `config/king-authentication.yaml`, `allowedNames` is built from it. That is not fail-open: the schema still falls back to the default, and the authenticator only requests its own `factorRef`s, so a mismatch gives `NAME_REFUSED` → `AUTHN_SECRET_MISSING`. The risks are availability and consistency. `XUUX_STATE_ROOT` has the same default behavior. | In the next owner-approved diff of the entry, use `loadKingAuthPolicy()` with no `dir`, or a path resolved from `import.meta.url`, so both sides read the same policy. This changes blob `361912d0` and needs new owner approval, so record it as debt now. |
| L-2 | Low | The entry comment says "دليلٌ غائبٌ خروجٌ مغلقٌ قبلَ النظام" (an absent dir means a closed exit before the system starts). An absolute `CREDENTIALS_DIRECTORY` that does not exist passes boot (tested). Every authentication then fails `AUTHN_SECRET_MISSING`. | Correct the comment, or add an existence and permission check at boot in the next approved diff. |
| I-1 | Info (item b) | The "drop identity check" mutation (M12) is genuinely equivalent. `#gateway` is set from null only by `attachGateway`, which refuses when it is non-null. So once `G` is attached, only `G`'s own detach can change it, and the `live` flag makes that detach one-shot. M2, which drops `live`, is killed. The identity check is defense in depth. Accepting M12 as equivalent is sound. | none |
| I-2 | Info | M7 is near-equivalent: without the check, a TypeError still fails closed. The code `PRODUCTION_DOOR_CONSOLE_UNATTACHABLE` is never asserted. | Optional: add a test with `royalConsole = {}` that expects the named code. |
| I-3 | Info | The map name in the code (`WL688_…`) differs from the owner text (`WL681_OWNER_AUTHORIZED`). The content matches exactly. | Mention it in the PR so the owner approves knowingly. |

## 6. M2 acceptance criteria

| Criterion | Status |
| --- | --- |
| §10.6 blobs | Met. All 7 match, and so do `royal-console.yaml` and the door test. |
| ≥ 86/86 targeted tests | Met: 89/89, plus 3/3 for the LIVE-80 criterion. |
| Five mutations fall | Met for §10.2. There are additional survivors in the LIVE-80 wiring (M-1). |
| `guard:console`, `guard:transport`, `guard:api`, `tpm-ceremony-guard` | Met. The 4 pwsh skips are environmental. |
| F3 closed with evidence | Met at component level; end-to-end depends on F6. |
| CI green | Not met (P-1) |

## 7. Conditions for approval

1. Fix P-1 (docs only) and get CI green on the final head. If the head changes, re-check that the seven protected blobs did not change.
2. Either add the two process tests in M-1 (test-only), or record the M-1 gap, including M10, as an explicit item in the debt register.
3. Record L-1 and L-2 as debt for the next owner-approved diff of `production-entry.mjs`. Do not change the approved blob in this PR.
