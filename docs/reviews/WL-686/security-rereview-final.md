# WL-686 / PR #692: final security and egress re-review

## Reviewer identity
- Role: independent security and egress technical re-reviewer (`/root/egress_security_rereviewer_692`). Perplexity Computer sub-agent, model Claude Opus. I wrote the previous re-review at `be9418db` (`security-rereview.md`).
- Independence: I am not the implementer. I worked read-only: no push, comment, approval, merge, workflow dispatch or branch change. This is a technical review by an agent. It is not a human approval.

## Scope and commit
- Repo `ovvvog/xuux`, PR #692, branch `wl-686-inference-egress`, head **`f063c361`**. It contains three commits after `be9418db`:
  - `2965dec7`: the R-1 to R-4 and R-6 to R-8 fixes plus debt rows.
  - `db2dbd27`: `globalThis.AbortSignal`.
  - `f063c361`: the doc-count pin goes 68→71 and C goes 15→18.
- Reviewed diff: `src/egress/egress-gate.mjs`, `src/egress/index.mjs`, `src/inference/adapters/https.mjs`, `scripts/guard-inference.mjs` (I13 additions, new I14), `tests/egress/egress-gate-hardening.test.mjs`, `tests/tooling/guard-inference-i13.test.mjs`, `docs/INFERENCE.md`, `docs/reviews/WL-686/response.md`, `docs/roadmap/06-debt-register.md`.
- Artifacts are in this folder:
  - `final-probe.test.mjs`: P1 to P18 from the previous round, plus P19 and P20.
  - `final-mutate.mjs`: 37 guard mutations.
  - `final-mutations.json`: raw guard results.

## Commands and results (fresh clone at f063c361, every node/npm run under `flock /tmp/xuux-test.lock`)
| Command | Result |
|---|---|
| `npm ci` / `npm run -s build` | exit 0 / exit 0 |
| `node --test tests/inference/*.test.mjs tests/egress/*.test.mjs tests/tooling/guard-inference-i13.test.mjs tests/tooling/guard-doc-counts.test.mjs` | **186 tests, 186 pass, 0 fail** |
| `node scripts/guard-inference.mjs` | exit 0 |
| `npx eslint src/egress src/inference scripts/guard-inference.mjs tests/egress tests/tooling/guard-inference-i13.test.mjs` | exit 0 |
| Probe file (P1 to P20, real local TLS servers) | 25/25 ran (P1b probe fixed for private dependencies). Results below. |
| Mutation runner (temp copy, `--root`) | Results below |
| CI on `f063c361` | **No run exists.** `gh run list --commit f063c361` is empty, and the PR `statusCheckRollup` is empty. The PR is `CONFLICTING`, and GitHub does not trigger `pull_request` workflows for a PR with merge conflicts. The last CI run was `be9418db`, which was green. |

## Status of previous findings (be9418db round)
| ID | Status | Evidence at f063c361 |
|---|---|---|
| **R-1** mutable gate dependencies (High) | **Closed** | All dependencies and state are private (`egress-gate.mjs:196-210`), and `Reflect.ownKeys(gate)` is `[]`. P1e: `gate.enforcementPoint`, `log`, `attempts`, `transport`, `classifier` and `lattice` are all `undefined`. Every mutation attempt throws `TypeError`. The next call was authorized, debited (1→2) and ledgered (3 new events). P1f: `attempts.clear()` throws, and the rate limit holds (30 ok, 5 limited, limit 30). |
| **R-2** brand ≠ real dependencies (Medium) | **Closed as recorded; static residual Low** | An I13 rule refuses `new EgressGate`, `createEgressGate(`, `Reflect.construct` and simple aliases in the inference closure (`guard-inference.mjs:711,788-806`). The docs now say the runtime guarantee is "a genuine gate as composed at the root, LIVE-81 open" (`docs/INFERENCE.md` §4 item 4, `response.md` correction 4c). P1d still works by design: a gate built with a stub enforcement point is accepted, so the composition root is the trust anchor. The guard misses G1 to G3 (see N-1). |
| **R-3** time-of-check/time-of-use on payload and envelope (Medium) | **Closed** | `snapshotOutgoing` (`egress-gate.mjs:133-187`) reads each request field once. The payload must be a `string` or `Uint8Array` and is copied to a `Buffer`. The envelope becomes a frozen null-prototype copy of known own data fields. Headers must be own string data values, and getters, symbols and unknown fields are refused. P10 (`toString` object) → `EGRESS_REQUEST_INVALID`, 0 debits, `egress.refused`. P11 (getter headers) → refused, 0 server requests, 0 debits. P19: a Proxy-wrapped `Uint8Array` is copied once (4 bytes metered, 4 sent), Proxy headers are copied once (metered 5 = sent), an unknown envelope field and a symbol header are refused, and a request getter is read once. |
| **R-4** I13 escape routes | **Closed for the listed items; aliasing residual recorded as best-effort** | N1, N3, N5, N6, N8, N9 and N10 now give exit 1. N2 (`g = globalThis; g[…]`) and N4 (`getOwnPropertyDescriptor(globalThis, …)`) still give 0. The previous round accepted these as beyond a regex, and they are documented as best-effort. New aliasing variants B1 to B3 (`Reflect.get(process, …)`, `p = process; p[…]`, descriptor on the process prototype) give 0, in the same class. |
| **R-5** bytes that leave and then fail are ledgered `egress.refused` | **Open, recorded** as debt row `EGRESS-R5` (C) | P7, P15 and P17 are unchanged. |
| **R-6** prototype-pollution trust root | **Closed** | Destinations are null-prototype (`egress-gate.mjs:268-272`). P12: with `Object.prototype.caFile` polluted, the call is refused before authorization (`EGRESS_DESTINATION_MISMATCH`), with 0 requests. It fails closed. |
| **R-7** `authHeader` not validated | **Closed** | RFC 9110 token check plus the forbidden list for `authHeader` and `authScheme` (`https.mjs:323-344`). P4: `authHeader: 'host'` / `'proxy-authorization'` → `DECLARATION_INVALID` at build, 0 debits, no ledger. |
| **R-8** exported transport usable without a gate (Medium) | **Mitigated statically; remainder open, recorded** as `EGRESS-R8` (C) | The re-export was removed from `src/egress/index.mjs`. The new I14 guard (`guard-inference.mjs:842-880`, allow-list empty) catches static imports from `src/` and `scripts/` (I14-0, I14-4 → exit 1). At runtime, P13 still works for any code that obtains the function. The debt row says I14 is static and is not a runtime capability, and does not fold it into LIVE-81. Static gaps: see N-2. |
| **R-9** no write-ahead record | **Open, recorded** as `EGRESS-R9` (C) | P16 is unchanged. |
| S-1 to S-7 (first round) | Unchanged from the previous re-review: S-3, S-4, S-6 and S-7 closed. S-5 is closed, with its R-6 residual now closed too. S-1 is now **closed** (R-1). S-2 is closed apart from the documented aliasing residual. | P1 to P9 re-run: P1, P1b and P1c refused; P2 TLS failure; P3 `KEY_INVALID`; P4 refused at declaration; P5 one request, no redirect; P6 timeout at 403 ms; P7 `TIMED_OUT`; P8 `RESPONSE_TOO_LARGE`; P9 key absent from message and ledger. |

## New observations (non-blocking)
**N-1 (Low): the R-2 gate-construction rule misses namespace and destructured forms.**
- These give exit 0: `import * as eg …; new eg.EgressGate(d)` (G1), `const { EgressGate: G } = eg` (G2) and `const G = [EgressGate][0]` (G3). G4 (`eg.createEgressGate(`) is caught.
- Where: `guard-inference.mjs:711` (`\bnew\s+EgressGate\b` needs the bare name).
- Impact: a gate built inside inference with a stub enforcement point still needs a network-capable transport. I13 blocks importing the transport from the closure, including the query-string and template-literal forms. So exploiting this also needs a second I13 aliasing bypass (N2/N4/B1-B3).
- Fix: also match `\.\s*EgressGate\b` after `new`, and refuse `EgressGate` used as a value other than in `EgressGate.isGenuine(`, `EgressGate.prototype` or `EgressGate.sizeOf`/`envelopeSizeOf`. Alternatively, add G1 to G3 to the `EGRESS-R8`/R-2 best-effort note.

**N-2 (Low): I14 misses non-literal and decorated specifiers.**
- These give exit 0 for a file in `src/door/`, and each loads the transport at runtime (verified):
  - ``import(`../egress/https-transport.mjs`)`` (I14-1).
  - `import('../egress/https-transport' + '.mjs')` (I14-2).
  - `import … from '../egress/https-transport.mjs?v=1'` (I14-3).
- Where: `guard-inference.mjs:849-866` (quoted literals only, exact normalized path).
- Impact: the same modules can already `import 'node:https'` directly (I14-5 → exit 0, outside I14's scope; the gate header admits this). So the extra risk is small, and it falls inside the `EGRESS-R8` remainder ("static, best-effort").
- Fix: strip `?…`/`#…` before comparing, and refuse non-literal `import(` in `src/` files that mention `https-transport`. Or add I14-1 to I14-3 to the `EGRESS-R8` text.

## Egress path table at f063c361
| # | Path | Bytes leave? | Gate | Ledger | Quota | Evidence |
|---|---|---|---|---|---|---|
| 1 | Adapter → composed gate → transport, 2xx / non-2xx / over cap | yes | yes | `egress.sent` | yes | P5, P8, baseline |
| 2 | TLS failure | handshake only | yes | `egress.refused` | yes | P2 |
| 3 | Timeout / reset / abort after body written | **yes** | yes | `egress.refused` (mislabelled) | yes | P7, P15, P17: **`EGRESS-R5` open** |
| 4 | Ledger append fails after send | **yes** | yes | none for egress (decision and debit only) | yes | P16: **`EGRESS-R9` open** |
| 5 | Unregistered / not-approved destination or actor | no | refused | `egress.refused` | no | P18 |
| 6 | URI / CA mismatch, polluted `caFile` | no | not called | none | no | P12, L2/S-5 tests |
| 7 | Bad key, forbidden static header or `authHeader` | no | not called | none | no | P3, P4 |
| 8 | Direct `gate.send` with transport-side refusal | no | yes | `egress.refused` | yes (by design) | P14 |
| 9 | Look-alike / subclass / Proxy gate | no (refused at build) | n/a | n/a | n/a | P1, P1b, P1c |
| 10 | Genuine gate, dependencies mutated after construction | yes | **yes** | **yes** | **yes** | P1e: closed |
| 11 | Rate-limit reset | n/a | yes | yes | yes, limit holds | P1f: closed |
| 12 | `toString` / getter / Proxy time-of-check/time-of-use | no (refused) or exactly the metered bytes | yes | yes, correct bytes | yes, correct | P10, P11, P19: closed |
| 13 | Gate built with a stub enforcement point (construction time) | yes | no | no | no | P1d: composition-root trust, LIVE-81; static rule in I13 (N-1 residual) |
| 14 | Transport called directly by code that obtained it | yes | no | no | no | P13: **`EGRESS-R8` open**; static I14 (N-2 residual) |
| 15 | I13 aliasing evasions from inference (N2, N4, B1 to B3) | yes (by construction) | no | no | no | best-effort, documented |
| 16 | Any non-inference `src/` module importing `node:https` | yes | no | no | no | outside this PR's scope; gate header admits it; the runtime answer is process network policy / LIVE-81 |

## What remains open, and whether it is honestly recorded
| Item | Recorded? |
|---|---|
| `EGRESS-R5`, `EGRESS-R8` (remainder), `EGRESS-R9` | **Yes.** They are separate C rows in `06-debt-register.md` and the unified register, each with acceptance criteria, and each states it is not folded into LIVE-81. The doc-count pin was updated to 71 / C = 18 by row entry, not by loosening the guard. |
| Composition-root trust (P1d), mounting | Yes: LIVE-81 open, and the docs' runtime-guarantee claim was corrected. LIVE-81 is treated as not mounted and not as a closure. |
| I13 / I14 are static best-effort | Yes, stated in the guard messages, `docs/INFERENCE.md` §4 and `EGRESS-R8`. The specific residuals N-1 (G1 to G3) and N-2 (I14-1 to I14-3) are not listed by name. |

## Verdict: **APPROVE WITH CONDITIONS**
Every High and Medium runtime finding from the previous round is closed and measured: R-1, R-3, R-6 and R-7 by probes P1e, P1f, P10, P11, P12, P19 and P4, plus new tests. R-2 and R-4 are closed as conditioned, with the static residual honestly labelled. R-5, R-8 (remainder) and R-9 are recorded as separate debt rows, not folded into LIVE-81. I found no path in which a correctly composed gate held by inference code lets bytes leave without authorization, ticket, quota debit and a ledger entry. The only exceptions are the recorded R-5 and R-9 ledger-accuracy cases, where quota is still debited.

Merge conditions:
1. **CI must be green on the actual merge head.** No CI has run on `f063c361` because the PR is conflicting. After integration is merged into the branch, the full CI run on the resulting head must pass. The conflict resolution must not change `src/egress/**`, `src/inference/adapters/https.mjs` or `scripts/guard-inference.mjs` beyond mechanical merges. If it does, re-run `guard-inference`, `tests/egress/*`, `tests/inference/*` and `tests/tooling/guard-inference-i13.test.mjs`.
2. **Record N-1 and N-2 honestly.** Either add G1 (`new ns.EgressGate`) and I14-1 to I14-3 (template-literal, concatenated and query-string specifiers) to the guards and their mutation tests, or name them in the `EGRESS-R8` row and in the best-effort note in `docs/INFERENCE.md` §4. Either option is acceptable, and this can be a follow-up commit before merge.

No further security re-review is needed if the conflict resolution is mechanical for the files in condition 1.
