# WL-686 / PR #692 — Security & egress technical review

## Reviewer identity
- Role: independent technical reviewer, security and egress (`/root/egress_security_reviewer`).
- Model: Claude Opus (Perplexity Computer sub-agent).
- Independence: I am not the implementer of WL-686. I did not write or change any PR file, and I did not push, comment or merge. This is a documented technical review. It is not a human approval.

## Scope and commit
- Repo `ovvvog/xuux`, PR #692, base `wl-532-533-integration`, head **`fb1a02407a388cdcb2f30ef17ae8f8d2b61fda41`** (branch `wl-686-inference-egress`).
- Files reviewed: `src/inference/adapters/https.mjs`, `src/egress/https-transport.mjs`, `src/egress/egress-gate.mjs`, `src/egress/index.mjs`, `src/inference/adapters/contract.mjs`, `src/inference/providers.mjs`, `scripts/guard-inference.mjs` (I6/I13). I also read `src/transport/tls.mjs` (`secureClientOptions`) and `tests/helpers/inference-egress.mjs` for context.
- Method: I read the code and ran runtime probes against real local TLS servers in a temporary worktree (`/home/user/workspace/rv-692-sec`, since removed). I also ran 9 guard mutations: 2 controls that should be caught (C1, C2) and 7 bypass attempts (M1–M6 plus M2b).

## What holds (verified)
| Property | Evidence |
|---|---|
| Fail-closed with no gate, in production and outside it | `https.mjs:417` refuses unless `binding.gate instanceof EgressGate`. The guard runs this check for `STATE_ENV=production` and `{}` (EGRESS_GATE_REQUIRED). |
| The registered destination wins over the caller | `https-transport.mjs:88` targets `destination.uri` from the gate registry. The `expectedUri` from `https.mjs:345` is compared by `href`, and a mismatch raises `EGRESS_HTTPS_DESTINATION_MISMATCH` before any socket opens. Insecure schemes and userinfo are refused (`:96`, `:103`). |
| TLS settings | `secureClientOptions` hard-codes `rejectUnauthorized: true` and `minVersion: 'TLSv1.2'` (`tls.mjs:155-156`). The transport spreads these options first, and nothing after them overrides either value. Probe P2: an untrusted cert gives `TRANSPORT_FAILED` ("unable to verify the first certificate"). |
| Redirects not followed | Probe P5: a 302 gives `PROVIDER_REFUSED`, and the server saw exactly 1 request. |
| Response cap | Probe P8: a 2.5 MiB body gives `RESPONSE_TOO_LARGE`. The cap is `min(envelope, hardCap)` and cannot be raised (`https-transport.mjs:136`). |
| Timeouts through the adapter | Probe P7: when the server stalls mid-body, `executorFor` aborts with `TIMED_OUT` at about 502 ms (timeoutMs 500). |
| CRLF / header injection | Probe P3: an API key containing `\r\nX-Evil: 1` is refused before connecting (0 requests reached the server). Node's own `ERR_INVALID_HTTP_TOKEN`/`ERR_INVALID_CHAR` checks back up the `[\r\n:]` filter at `https-transport.mjs:128`. |
| API key never leaks | Probes P2, P3 and P9: the key did not appear in the adapter error message, its `detail`, its stack, or the gate's in-memory ledger. This held even when the provider echoed `Authorization` back in a 401 body (redacted via `redact`, `https.mjs:101`). The envelope (and its headers) is not written to the ledger. `egress.sent`/`egress.refused` contain only destination, uri, bytes and classification. |
| Header bytes are metered | `egress-gate.mjs` `envelopeSizeOf` adds header bytes to `bytes` before the size cap, the quota and the ledger entry. |
| Static guard controls | C1 (`import 'node:https'`) and C2 (`fetch(...)`) inserted in `https.mjs` both make `guard:inference` exit 1 with I13. |

## Findings

### Blocking
None.

### Important (conditions)

**S-1. A look-alike gate passes the `instanceof EgressGate` check and fully bypasses egress.**
- Evidence: `src/inference/adapters/https.mjs:417`. Probe P1: `const fake = Object.create(EgressGate.prototype); fake.send = async () => ({ result: { status: 200, text: '{"output":"bypass"}' } })`. The adapter was built, and `invoke` returned `{"output":"bypass"}`, with no authorization, no ticket and no ledger entry. Probe P1b: a subclass `class Sneaky extends EgressGate { async send() {…} }` was also accepted.
- Impact: this contradicts the PR's own claim. The guard I6 text says "كائنٌ مُحاكٍ بـ`send` يَعبُرُ" is prevented, and the JSDoc at `https.mjs:405-409` says the same. In practice, `instanceof` only checks the prototype chain. Also, the gate's `transport`, `destinations` and `enforcementPoint` are public, mutable fields (`egress-gate.mjs:146,153`), so a genuine gate can be re-pointed after it is built.
- Suggested fix:
  1. Add a private brand to `EgressGate` (`#genuine = true;` plus `static isGenuine(x) { return typeof x === 'object' && x !== null && #genuine in x; }`). `Object.create` cannot forge this.
  2. In `assertEgressBinding`, also require `Object.getPrototypeOf(gate) === EgressGate.prototype` and `!Object.hasOwn(gate, 'send')`, or seal subclassing.
  3. Make `transport`/`destinations`/`enforcementPoint` private (`#transport` …) or `Object.freeze(this)` at the end of the constructor.
  4. Add tests for P1 and P1b, and switch the guard needle from `instanceof EgressGate` to `EgressGate.isGenuine(`.

**S-2. The I13 network-import closure check is bypassable: all 7 bypass mutations pass the guard (exit 0). M1 and M2 are caught only when placed in `https.mjs`, through the unrelated I6 substring check for `node:https`.**
- Evidence: `scripts/guard-inference.mjs:662` (`NETWORK_SPECIFIER`), `:663` (`IMPORT_SPECIFIER`), `:712` (call regex). Results for mutations inserted into a `src/inference` module, then `node scripts/guard-inference.mjs`:

  | # | Mutation | File | Guard exit |
  |---|---|---|---|
  | M1 | ``const _h = () => import(`node:https`);`` (template-literal dynamic import) | `src/inference/providers.mjs` | **0 (missed)** |
  | M2 | `createRequire(import.meta.url)('node:https')` | `src/inference/providers.mjs` | **0 (missed)** |
  | M2b | `createRequire(import.meta.url)('https')` | `src/inference/adapters/https.mjs` | **0 (missed)** |
  | M3 | `import dns from 'node:dns'` (DNS egress / exfil) | both files | **0 (missed)** |
  | M4 | `const _f = globalThis['fe'+'tch']; _f.call(null, u)` | `https.mjs` | **0 (missed)** |
  | M5 | `const _m = 'node:'+'https'; import(_m)` | `https.mjs` | **0 (missed)** |
  | M6 | `import { execFile } from 'node:child_process'` (curl) | `https.mjs` | **0 (missed)** |
  | M1/M2 | same as M1 and M2 | `https.mjs` | 1, but only via the I6 substring needle `node:https`, not via I13 |
- Suggested fix:
  1. Extend `NETWORK_SPECIFIER` to `dns`, `child_process`, `worker_threads`, `cluster`, `module`, `vm`, `inspector`, `wasi`. Also refuse `process.binding`/`process.dlopen`.
  2. Refuse any `import(` whose argument is not a single plain string literal, and any `require(`/`createRequire` in the closure.
  3. Match `\bfetch\b`, `\bWebSocket\b` and `globalThis[` as identifiers, not only as calls.
  4. Add a guard self-test with these mutation fixtures, so the guard is measured against them and not just asserted.

  Note that a static guard cannot be a complete sandbox. The PR text should say I13 is "best-effort static", and runtime enforcement should rest on S-1's genuine-gate check plus process-level network policy.

**S-3. A declared static `Host` header changes the TLS identity (SNI and cert verification) away from the registered destination.**
- Evidence: `https.mjs:243-265` validates static headers (type, secret-likeness, `authorization`) but not `host`. `https-transport.mjs:126-135,152` forwards them as-is. Node derives `servername` and the cert hostname check from the `Host` header. Probe P4 with `headers: { host: 'other-tenant.example' }`: the TCP connection went to the registered `127.0.0.1`, but TLS was verified against `other-tenant.example` ("Hostname/IP does not match certificate's altnames: Host: other-tenant.example"). Static headers can come from `config/inference-providers.yaml` (`providers.mjs:197,278`).
- Impact: against a shared CDN or front, a registered `provider.example` could be used to reach and authenticate `attacker-tenant.example` (domain fronting). The gate authorizes and ledgers the registered URI, while traffic and identity go elsewhere. Smaller risks come from `content-length`/`transfer-encoding`/`connection` overrides.
- Suggested fix: in the transport (not only the adapter), refuse hop-by-hop and identity headers: `host`, `content-length`, `transfer-encoding`, `connection`, `upgrade`, `te`, `proxy-*`. Set `servername: target.hostname` explicitly in the request options. Add a test for P4. Also reject the same names in `providers.mjs` declaration validation.

### Minor

**S-4. The transport has no timeout of its own.** The transport applies a timeout only when the caller passes `envelope.signal` (`https-transport.mjs:153`). Probe P6: with no signal and a silent server, the call was still pending after 3 s and would hang indefinitely. The adapter always passes a signal (P7 OK), but the transport is exported from `src/egress/index.mjs` for any future caller. Fix: a default `timeout` (for example the 30 s adapter default) with `call.setTimeout(ms, () => call.destroy(new EgressError('EGRESS_HTTPS_TIMEOUT', …)))`, combined with `AbortSignal.any` when a signal is given.

**S-5. The caller chooses the CA trust root.** `envelope.caFile` comes from the caller (`https-transport.mjs:140`). A caller can therefore supply its own CA for a registered destination, which allows MITM-by-configuration. Fix: bind `caFile` (or a pin) to the `EgressDestination` record in the gate registry, and ignore or refuse it in the envelope (or require that the two match).

**S-6. The gate writes unredacted transport error text to the ledger.** `egress-gate.mjs:363` puts `error.message` from the transport into `egress.refused.reason` without redaction. No leak was observed: Node socket and TLS errors do not carry header values (P2, P3), and the transport's own refusals include only header names. Still, as defense in depth, the transport should guarantee it never echoes header values, and a test should assert that the secret is absent from the `egress.refused` ledger entries (the current tests check the adapter message).

**S-7. A key reaches the wire only as validated by Node.** `secret = key.trim()` (`https.mjs` invoke) allows inner spaces and tabs and other printable characters in the Authorization value. That is harmless, but a stricter `^[\x21-\x7e]+$` check on the key would give a named `KEY_INVALID` refusal instead of a generic `TRANSPORT_FAILED`.

## Commands run (all at head fb1a0240)
| Command | Result |
|---|---|
| `git worktree add /home/user/workspace/rv-692-sec fb1a0240…` | OK (removed at the end with `git worktree remove --force` + `prune`; the implementer's `wt-egress` was untouched) |
| `npm run -s build` (tsc, `nice`) | exit 0 |
| `node --test tests/inference/https-egress.test.mjs tests/inference/https-adapter.test.mjs tests/inference/providers.test.mjs` | **33 tests, 33 pass, 0 fail** |
| `node scripts/guard-inference.mjs` (unmodified) | exit 0, "18 وحدةً في إغلاقِ استيراداتِه" |
| Guard mutations C1, C2 (controls) | exit 1 (I13), caught |
| Guard mutations M1–M6 (+ M2b) | see the S-2 table: 7 evasions of I13 |
| Scratch probe `tests/zz-review/probe.test.mjs` (P1–P9, real local HTTPS servers via `tests/helpers/tls-material.mjs`; deleted afterwards, copy at `/tmp/rv692-probe.test.mjs`) | 10/10 ran. P1 and P1b showed the bypass (S-1), P4 showed the Host/SNI redirection (S-3), P6 showed the hang with no signal (S-4). P2, P3, P5, P7, P8 and P9 confirmed the properties in "What holds". |

No full test suite was run, so no `flock` was needed. Nothing was pushed, commented or merged.

## Verdict
**Approve technically, with conditions.** The core change is sound: the adapter has no transport of its own, every provider call goes through `EgressGate.send` (authorization, ticket, size and quota metering including headers, ledger), TLS is strict, there are no redirects, the response size is capped, and the key does not leak. These conditions should be met before merge, as new commits:
1. **S-1**: genuine-gate brand check (and immutable gate internals) plus tests for P1 and P1b.
2. **S-3**: forbid `host` and hop-by-hop headers in the transport, set `servername` explicitly, and add a test.
3. **S-2**: harden the I13 specifier and dynamic-import rules with mutation fixtures (M1–M6), and describe I13 honestly as a static best-effort check.

S-4 to S-7 can be tracked as debt-register rows if they are not fixed in this PR.
