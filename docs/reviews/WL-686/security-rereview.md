# WL-686 / PR #692: security and egress re-review

## Reviewer identity
- Role: independent security and egress technical re-reviewer (`/root/egress_security_rereviewer_692`). Perplexity Computer sub-agent, model Claude Opus.
- Independence: I am not the implementer, and I did not write the previous review. I did not push, comment, approve, merge or change any branch. This is a technical review by an agent. It is not a human approval.

## Scope and commit
- Repo `ovvvog/xuux`, PR #692, branch `wl-686-inference-egress`, head **`be9418db`**, base `wl-532-533-integration` @ `c01eee32`.
- Prior review: `docs/reviews/WL-686/security.md`, done at head `fb1a0240` (S-1 to S-7). Claimed fixes: `098a7f51` and `af1d1146`. Response: `docs/reviews/WL-686/response.md`.
- Files read: `src/egress/egress-gate.mjs`, `src/egress/https-transport.mjs`, `src/egress/index.mjs`, `src/inference/adapters/https.mjs`, `src/inference/adapters/contract.mjs`, `src/inference/providers.mjs`, `scripts/guard-inference.mjs` (I6/I13), `src/transport/tls.mjs` (`secureClientOptions`), `tests/helpers/inference-egress.mjs`, `tests/tooling/guard-inference-i13.test.mjs`, and the `docs/INFERENCE.md` §4 text.
- Workspace: a fresh clone at `/home/user/rv692`, removed at the end. The probe file and mutation runner are kept for reproduction next to this report: `rereview-probe.test.mjs`, `rereview-mutate.mjs`, and raw results in `rereview-probes.json`.

## Commands and results (all at be9418db, every node/npm run under `flock /tmp/xuux-test.lock`)
| Command | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run -s build` | exit 0 |
| `node --test tests/inference/*.test.mjs tests/tooling/guard-inference-i13.test.mjs` | **92 tests, 92 pass, 0 fail** |
| `node scripts/guard-inference.mjs` (unmodified) | exit 0 |
| Mutation runner (`rereview-mutate.mjs`, a temp copy with `--root`): control plus C1, C2, M1 to M6, M2b, and 10 new evasions N1 to N10 | See the S-2 table |
| Runtime probes (`tests/zz-review/probe.test.mjs`, untracked, real local TLS servers) P1 to P18 | 23/23 probe tests ran. Results are below. |

No full suite was run.

## Status of prior findings
| ID | Status | Evidence |
|---|---|---|
| **S-1** look-alike / subclass gate, mutable internals | **Partially closed** | **Closed:** forging and re-pointing a gate. P1: `Object.create(EgressGate.prototype)` → assigning `send` throws `TypeError` (frozen prototype). With `defineProperty`, the adapter returns `EGRESS_GATE_REQUIRED`. P1b: subclass `Sneaky` is `isGenuine === true` but is refused because of the prototype check (`https.mjs:456-458`). P1c: a `Proxy` around a genuine gate is refused. `defineProperty(send)`, `setPrototypeOf`, `gate.transport = …`, `EgressGate.prototype.send = …` and `EgressGate.isGenuine = …` all throw `TypeError`. `#destinations` is private and its records are frozen copies. **Open:** the freeze is shallow. `enforcementPoint`, `log`, `attempts`, `classifier`, `lattice` and `quarantine` stay public and are mutable objects (`egress-gate.mjs:160-169,175`). P1e shows the impact (new finding **R-1**). The brand also says nothing about the gate's dependencies (P1d, **R-2**). |
| **S-2** I13 bypassable | **Partially closed** | All original mutations now fail the guard with I13: C1, C2, M1, M2, M2b, M3 (both files), M4, M5 and M6 give exit 1. The new self-test also covers M7 to M10. I13 is now honestly described as "best-effort static" in the guard message, `docs/INFERENCE.md` §4 item 4 and `response.md`. **Open:** 9 of 10 new one-line evasions still pass (exit 0), including `process.getBuiltinModule('node:https')`. That is a direct builtin loader of the same kind as `createRequire`, and it works on the pinned Node 20.20.2. Details are under **R-4**. |
| **S-3** Host header changes the TLS identity | **Closed** | The transport refuses `host`, the hop-by-hop headers and `proxy-*` (`https-transport.mjs:60-70,187-194`). It sets `servername` from the registered host (`:250`), binds `checkServerIdentity` to the registered host (`:215,251`), and forces `host` (`:254`). The adapter refuses the same names as static headers (`https.mjs:277-284`). P4: a static `Host` header gives `DECLARATION_INVALID`. Residual: `authHeader` is not checked (minor **R-7**). The transport still refuses it, so it is not an identity bypass. |
| **S-4** no transport timeout | **Closed** | P6: transport with no signal and a silent server → `EGRESS_HTTPS_TIMEOUT` at 403 ms (`timeoutMs: 400`). Default 30 s (`https-transport.mjs:43,289-298`). |
| **S-5** caller chooses the CA | **Closed for the envelope; residual Low** | The CA comes from the destination record (`https-transport.mjs:207-210`). A differing `envelope.caFile` → `TRUST_MISMATCH` (`:197-203`). The adapter pre-checks before authorization (`https.mjs:513-523`). Residual: the destination record is a plain object, so a polluted `Object.prototype.caFile` becomes the trust root (P12, **R-6**). |
| **S-6** unredacted transport error in ledger | **Closed** | Raw socket errors are wrapped and header values redacted (`https-transport.mjs:89-99,227-244`). P2, P4 and P9: the key is absent from the adapter error and from every ledger event, including `egress.refused`. |
| **S-7** key character validation | **Closed** | `^[\x21-\x7e]+$` gives `KEY_INVALID` (`https.mjs:343-349`). P3: a CRLF key → `KEY_INVALID`, 0 requests at the server, 0 debits. |

## Re-run of the original probes P1 to P9
| Probe | Result at be9418db |
|---|---|
| P1 `Object.create` look-alike | Refused (`EGRESS_GATE_REQUIRED`). Assigning `send` throws. |
| P1b subclass | Refused (`EGRESS_GATE_REQUIRED`) even though `isGenuine` is true |
| P2 untrusted certificate | `TRANSPORT_FAILED` ("unable to verify the first certificate"). Ledger `egress.refused`, 1 debit, key absent. |
| P3 CRLF key | `KEY_INVALID`, 0 requests, 0 debits |
| P4 static `Host` | `DECLARATION_INVALID` |
| P5 302 redirect | `PROVIDER_REFUSED`, server saw 1 request, ledger `egress.sent` |
| P6 transport with no signal | `EGRESS_HTTPS_TIMEOUT` at 403 ms |
| P7 adapter timeout | `TIMED_OUT` at about 700 ms (timeout 500). Ledger `egress.refused`, 1 debit (see R-5). |
| P8 2.5 MiB response | `RESPONSE_TOO_LARGE`, ledger `egress.sent` |
| P9 provider echoes `Authorization` | `PROVIDER_REFUSED`, key absent from the message and the ledger |

## New findings

### Important (merge conditions)

**R-1. Anyone holding a genuine, correctly composed gate can turn off authorization, quota and ledger after construction.** Severity: **High** (the same impact as S-1).
- Where: `src/egress/egress-gate.mjs:160-169` (public `enforcementPoint`, `log`, `classifier`, `lattice`, `quarantine`), `:175` (public `attempts` Map) and `:177` (`Object.freeze(this)` is shallow). `send` calls `this.enforcementPoint.authorize`/`verify` (`:356,381`) and `this.log.append` (`:253,410`) through these references.
- P1e: I took the gate built by the repo's own helper (real `EnforcementPoint`, recording quota ledger, real https transport). I made one baseline call, then ran `gate.enforcementPoint.authorize = async () => ({decision:{allowed:true,…}})`, `gate.enforcementPoint.verify = () => {}`, `gate.log.append = () => {}` and `gate.attempts.clear()`. All four assignments succeeded. The next `adapter.invoke` **reached the provider (server requests 1 → 2), with 0 new debits and 0 new ledger events** (no `policy.decision`, no `policy.quota.debited`, no `egress.sent`).
- P1f: calling `gate.attempts.clear()` between calls let 35 of 35 calls through with `callsPerWindow = 30`.
- Also, `gate.enforcementPoint` is the state's shared enforcement point, so this mutation weakens authorization for every caller, not only egress.
- Fix: make every dependency private (`#enforcementPoint`, `#log`, `#transport`, `#attempts`, `#classifier`, `#lattice`, `#quarantine`, `#now`, plus the numeric limits), and expose only `send`, `destinationUri` and `destinationCaFile`. Add a test that `gate.enforcementPoint`, `gate.log` and `gate.attempts` are `undefined`, and that P1e and P1f fail.

**R-2. The genuine-gate brand proves where the gate was built, not what it was built with.** Severity: **Medium**. Not recorded.
- Where: `https.mjs:453-465` and `egress-gate.mjs:143-148`. Any code can call `new EgressGate({ enforcementPoint: stubThatAllows, log: { append() {} }, transport: createHttpsEgressTransport(), … })`. The guard itself does this (`scripts/guard-inference.mjs:136-147`, `enforcementPoint: {}`).
- P1d: a gate with a stub that allows everything and a no-op log passed `isGenuine`, the adapter accepted it, and the call reached the provider with no real authorization, quota or ledger.
- `response.md` and `docs/INFERENCE.md` §4 say "the runtime guarantee is the genuine-gate check (S-1)". That overstates it. The real guarantee is the composition root, which is not in this PR (LIVE-81).
- Fix (either is acceptable): (a) add an I13 rule that refuses `new EgressGate(` and `createEgressGate(` inside the `src/inference` closure, and change the doc text to "the guarantee is the genuine gate **as composed at the root**, open under LIVE-81"; or (b) mint gates only through a root-of-trust factory that holds a module-private capability, and check that capability.

**R-3. Time-of-check/time-of-use on payload and envelope lets a gate caller bypass the size cap, the quota and the ledger byte count.** Severity: **Medium**. The adapter path is not affected.
- Where: `egress-gate.mjs:316` measures `request.payload` and `request.envelope.headers`, then `:396-401` passes the **original** objects to the transport. The transport re-reads them (`https-transport.mjs:178` `envelope.headers`, `:205` `Buffer.from(String(payload))`). `sizeOf` falls back to `String(payload)` for objects (`egress-gate.mjs:209`).
- P10: a payload object whose `toString()` returns `'x'` on the first call and 3 MiB on later calls was **measured, debited and ledgered as 1 byte**. The server received 3,145,728 bytes, while `maxPayloadBytes` = 1,048,576.
- P11: `envelope.headers` as a getter (`{}` first, then a 12,000-byte header) was ledgered and debited as 1 byte. The server received the 12,000-byte header.
- The inference adapter passes a fresh `Buffer` and a fresh envelope object, so it is not exploitable through `createHttpsAdapter`. Any other holder of a genuine gate can do it.
- Fix: in `send`, snapshot once. Refuse any payload that is not a `string` or `Uint8Array`. Copy it to a `Buffer`, and copy `envelope.headers` into a frozen null-prototype object of own string values (plus `expectedUri`, `caFile`, `signal`, `maxResponseBytes`). Measure that snapshot and pass it to the transport. Add tests for P10 and P11.

**R-4. I13 still misses one-line escape routes, including a direct builtin loader.** Severity: **Medium** for N1 (same class as M2), **Low** for the rest (honestly labelled best-effort).
- Where: `scripts/guard-inference.mjs:673-692` (`NETWORK_SPECIFIER` / `ESCAPE_HATCHES`) and `:722` (non-relative specifiers that are not network builtins are skipped).
- Results: each line was appended to `src/inference/providers.mjs` in a temp copy, then the guard ran with `--root`.

  | # | Mutation | Guard exit | Works at runtime (Node 20.20.2) |
  |---|---|---|---|
  | N1 | `process.getBuiltinModule('node:https').request` | **0 (missed)** | yes (`function`) |
  | N2 | `const g = globalThis; g['fe'+'tch'](u)` | **0** | yes |
  | N3 | `Function('return glo'+'balThis')()['fe'+'tch']` | **0** | yes |
  | N4 | `Object.getOwnPropertyDescriptor(globalThis,'fe'+'tch').value` | **0** | yes |
  | N5 | `globalThis.fe\u0074ch(u)` (escaped identifier) | **0** | yes |
  | N6 | `import { createHttpsEgressTransport } from 'file:///…/src/egress/https-transport.mjs'` | **0** | yes |
  | N7 | `import … from '../egress/index.mjs'` (re-exports the transport) | 1 (caught) | n/a |
  | N8 | `eval('fe'+'tch')` | **0** | yes |
  | N9 | `process['getBuilt'+'inModule']('https')` | **0** | yes |
  | N10 | `const { getBuiltinModule: gb } = process; gb('https')` | **0** | yes |
- Fix (condition): refuse `getBuiltinModule`, `\beval\b`, `\bFunction\s*\(` / `new Function`, and `\\u` escapes in code. Refuse every import specifier that is neither relative nor an allow-listed bare package (this catches `file:`, absolute paths and `#` imports). Add N1, N6 and N8 to `MUTATIONS` in `tests/tooling/guard-inference-i13.test.mjs`. Accept that aliasing (N2, N4) is out of reach for a regex, and keep the "best-effort static" label.

**R-8. The exported transport is a capability that works without any gate.** Severity: **Medium**. Not recorded.
- Where: `src/egress/https-transport.mjs:121` is exported and re-exported from `src/egress/index.mjs:2`. I13 restricts only the `src/inference` closure, and no repo-wide guard limits who may import `https-transport.mjs`, `node:https` or `fetch` elsewhere in `src/`.
- P13: `createHttpsEgressTransport()({ destination: { id: 'anything', uri: 'https://127.0.0.1:<port>/exfil', caFile }, payload: 'secret-data' })` delivered `secret-data` with status 200. There was no authorization, no ticket, no quota debit and no ledger entry.
- This is consistent with the gate header ("the gate does not stop a module that calls `fetch` itself"), but this PR adds a new ready-made egress function.
- Fix (either): (a) an import allow-list guard for `src/egress/https-transport.mjs` (only the composition root and tests); or (b) make the transport refuse unless called with a gate-private capability. Record the residual in the debt register.

### Minor
- **R-5. Bytes that leave and then fail are ledgered as `egress.refused`.** In P7 (timeout mid-body), P15 (server destroys the socket after reading the body) and P17 (caller abort after send), the provider **did receive the request**, but the only egress ledger entry is `egress.refused` with `EGRESS_TRANSPORT_FAILED` (`egress-gate.mjs:402-408`). Quota is debited correctly. An audit that counts `egress.sent` will under-count data that actually left. Fix: have the transport mark when the request body was written, and ledger `egress.sent` with `outcome: 'failed-after-send'` (or add an `egress.attempted` entry before `transport`).
- **R-6. Prototype pollution can supply the trust root.** P12: with `Object.prototype.caFile = <attacker CA>` and a destination with no own `caFile`, the adapter call **succeeded against a server using the attacker's certificate**. The cause is `{ ...destination }` (plain prototype) read as `destination.caFile` at `https-transport.mjs:197,208` and `egress-gate.mjs:198`. This needs a pollution primitive elsewhere. Fix: store destinations as `Object.assign(Object.create(null), …)`, or read with `Object.hasOwn`. Do the same for envelope fields.
- **R-7. `authHeader` is not validated.** With `authHeader: 'host'` or `'proxy-authorization'`, the adapter is built (`https.mjs:320,376`). The transport refuses (`HEADER_FORBIDDEN`), so nothing is sent and the key is not leaked. But this happens **after** authorization: P4 shows 2 debits and 2 `egress.refused` entries for 0 requests. Fix: check `authHeader` against the same forbidden list and a token regex at declaration time.
- **R-9. No write-ahead egress record.** P16: if `log.append('egress.sent')` throws after a successful transport, the data has left and there is no egress ledger entry. `policy.decision` and `policy.quota.debited` from the enforcement point still exist. This is acceptable if the log is durable, but it should be stated. An `egress.attempted` entry before transport (R-5) also covers it.
- **Accepted as designed:** for direct `gate.send` callers, transport-side refusals (`TRUST_MISMATCH`, `HEADER_FORBIDDEN`, `INSECURE`, `DESTINATION_MISMATCH`, `ENVELOPE_INVALID`) happen after authorization. That consumes the ticket and debits quota, with no bytes sent and `egress.refused` ledgered (P14: `policy.quota.debited`, `policy.decision`, `egress.refused`, 0 server requests). `response.md` records this honestly. The adapter pre-checks URI and CA before authorization (L2/S-5).

## Egress path table
"Gate" means authorization plus ticket through a real enforcement point.

| # | Path | Bytes leave? | Gate | Ledger | Quota | Evidence |
|---|---|---|---|---|---|---|
| 1 | Adapter → genuine, correctly composed gate → https transport, 2xx | yes | yes | `egress.sent` | yes (exact bytes incl. headers) | tests and P5/P8 baseline |
| 2 | Same, non-2xx / 302 (no redirect follow) | yes (1 request) | yes | `egress.sent` | yes | P5 |
| 3 | Same, response over the cap | yes | yes | `egress.sent` | yes | P8 |
| 4 | Same, TLS failure (untrusted cert) | handshake only, no body | yes | `egress.refused` | yes (debited) | P2 |
| 5 | Same, timeout / abort / socket reset after body written | **yes** | yes | `egress.refused` (**mislabelled**, R-5) | yes | P7, P15, P17 |
| 6 | Same, ledger append fails after send | **yes** | yes | **none for egress** (decision and debit only) | yes | P16 (R-9) |
| 7 | Unregistered destination | no | refused before authorization | `egress.refused` | no | P18 |
| 8 | Registered but policy-not-approved destination / actor | no | refused | `egress.refused` | no | P18 |
| 9 | URI or CA mismatch (adapter pre-check) | no | not called | none | no | existing tests (L2/S-5) |
| 10 | Bad key (CRLF, non-ASCII) | no | not called | none | no | P3 |
| 11 | Forbidden header via `authHeader` | no | yes | `egress.refused` | **yes, debited for nothing** | P4 (R-7) |
| 12 | Direct `gate.send` with transport-side refusal (`TRUST_MISMATCH` …) | no | yes | `egress.refused` | yes (by design) | P14 |
| 13 | Look-alike / subclass / Proxy gate | no (refused at build) | n/a | n/a | n/a | P1, P1b, P1c |
| 14 | **Genuine gate, dependencies mutated after construction** | **yes** | **no** | **no** | **no** | **P1e (R-1)** |
| 15 | **Genuine gate, rate-limit Map cleared** | yes | yes | yes | yes, but **rate limit bypassed** | **P1f (R-1)** |
| 16 | **Genuine gate built with stub enforcement point / log** | **yes** | **no** | **no** | **no** | **P1d (R-2)** |
| 17 | **Direct `gate.send`, `toString` / getter time-of-check/time-of-use** | yes, over the cap | yes | yes, **wrong byte count** | **under-debited** | **P10, P11 (R-3)** |
| 18 | **Exported transport called directly** | **yes** | **no** | **no** | **no** | **P13 (R-8)** |
| 19 | **I13 evasions from `src/inference` (N1 …)** | yes (by construction) | **no** | **no** | **no** | **R-4** |
| 20 | `Object.prototype.caFile` pollution | yes, to an attacker-certified server | yes | yes | yes, but **trust root substituted** | P12 (R-6) |

## What remains open, and whether it is honestly recorded
| Item | Recorded? |
|---|---|
| I13 is static and best-effort | Yes: guard message, `docs/INFERENCE.md` §4 item 4, `response.md`. But the specific gap N1 (`getBuiltinModule`) is not acknowledged and is cheap to close. |
| `TRUST_MISMATCH` after authorization for non-adapter callers | Yes (`response.md`), accepted as designed. |
| Inference and egress not mounted, no real provider, key or destination | Yes (LIVE-81 open, owner inputs m1/m2/m7). **Moving to LIVE-81 is not closure.** It only says the code is unmounted. It records none of the gaps below. |
| R-1 mutable dependencies on a frozen gate | **No.** `docs/INFERENCE.md` says "the gate and its prototype are frozen", which suggests immutability that does not hold. |
| R-2 brand ≠ real dependencies; "runtime guarantee is the genuine-gate check" | **No** (the claim overstates). |
| R-3 time-of-check/time-of-use metering bypass | **No.** |
| R-8 exported transport usable without a gate | **No** (only the general gate-header caveat about `fetch`). |
| R-5, R-6, R-7, R-9 | **No.** |

## Verdict: **REQUEST CHANGES**
The fixes for S-3 to S-7 are real and measured. S-1 forgery and S-2's original mutations are closed. But the core S-1 property, "no egress from a genuine gate without authorization, quota and ledger", still fails at runtime (P1e). Code holding the gate can disable all three with four plain assignments. The previous review's condition 1 asked for immutable gate internals, so that condition is not met.

Exact merge conditions (new commits, with tests that fail on be9418db):
1. **R-1:** make all `EgressGate` dependencies and state private (`#enforcementPoint`, `#log`, `#transport`, `#attempts`, `#classifier`, `#lattice`, `#quarantine`, `#now`, limits). Add tests asserting that P1e (no egress without a debit and a ledger entry after the mutation attempts) and P1f (the rate limit holds) are impossible.
2. **R-3:** in `send`, snapshot the payload (only `string`/`Uint8Array`, copied to a `Buffer`) and the envelope (null-prototype copy of own string headers and the known fields) once, then measure and transport that snapshot. Add tests for P10 and P11.
3. **R-4:** add `getBuiltinModule`, `eval`, `Function(` / `new Function`, `\u` identifier escapes, and non-relative non-allow-listed specifiers (`file:`, absolute, `#`) to I13. Add N1, N6 and N8 to the mutation self-test.
4. **R-2 and R-8, honest recording, at minimum:** (a) an I13 rule refusing `new EgressGate(`/`createEgressGate(` in the `src/inference` closure; (b) an import allow-list guard (or a capability check) for `src/egress/https-transport.mjs`; (c) correct `docs/INFERENCE.md` and `response.md` so the runtime guarantee is "a genuine gate as composed at the root (open, LIVE-81)" and not the brand alone. If (b) is deferred, record it as a debt-register row with an owner. It must not be folded into LIVE-81.

Should, or track as debt rows: R-5 (`egress.sent` / `attempted` for bytes that left and then failed), R-6 (null-prototype destination and envelope reads), R-7 (validate `authHeader` at declaration), R-9 (write-ahead record).

Once conditions 1 to 4 are met with passing tests, I expect an approve-with-conditions outcome, with R-5 to R-9 as debt.
