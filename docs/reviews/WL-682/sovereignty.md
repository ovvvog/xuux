# WL-682 / PR #693 — Independent technical review: owner sovereignty & accurate representation of decisions

- **Reviewer identity:** Perplexity Computer sub-agent `/root/sovereignty_reviewer`
- **Role:** owner sovereignty, accurate representation of decisions (م1–م10, ش1–ش3), status discipline, ADR 0007 §13 governance amendment
- **Model:** Claude Opus 5.5 (same model family as the implementer, so this is a different agent instance, not a different provider. It does not meet the GOVERNANCE_RULE Article 11 multi-provider council standard and is not claimed to.)
- **Independence:** I did not write or edit any part of PR #693. The review is read-only: `gh pr diff 693`, a detached temporary worktree at `origin/wl-682-governance-execution-matrix`, and read-only `gh api` GETs. No push, comment, approval or merge. No test suite run.
- **This is an automated technical review. It is not a human approval** and must not be presented as one, and it is not a GitHub approving review.
- **Scope:** `docs/decisions/WL-682-owner-sovereign-directive.md`, `docs/EXECUTION_MATRIX.md`, ADR 0007 status line + §13, `PROJECT_STATUS.md`, `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, the WL-682 work-log entry; related policies in `GOVERNANCE_RULE.md`, `AGENTS.md`, `docs/`, `config/`.
- **Reviewed commit:** head `b6630569fa92e987a3ad98ca7e0d8d8075fb00c3` (2 commits: `decd2357`, `b6630569`). Base `wl-532-533-integration` = `c01eee32` (merge-base identical). `main` = `a5af34f5` (measured, unchanged).
- **Reference texts:** WL-681 decision package (owner attachment `XUUX-OWNER-REVIEWER-DECISION-PACKAGE.md`) and `/home/user/workspace/BRIEF.md`. **Limitation:** the owner's directive of 2026-12-05 17:37 (التوجيه السيادي الشامل) is not available to me verbatim. I could check the chosen options only against the BRIEF summary, the package option labels, and the one quoted owner sentence in §5.

## Verified correct (evidence)

1. **No debt is shown as closed.** The work log says "لا دينَ أُغلِق" and the debt register is untouched. No row in the matrix has the status مغلق or مدمج. PROJECT_STATUS/HANDOFF say "🟨 جزئي … لا دينَ أُغلِق".
2. **RISK-0054 = NO-GO** appears in the directive header, in ADR §13, in PROJECT_STATUS and as its own matrix row (**NO-GO**). ش1 says "`RISK-0054` لا يُرفَع".
3. **M0.06 is not presented as registered.** Directive §4 and matrix م7 say "بانتظار المالك (إقرارٌ مباشر)". EXT-1/DOC-19 stay open, and the reason (the step counter is forbidden to the executor) is stated.
4. **"Approval is not execution"** is stated explicitly ("اعتمادُ المالكِ قرارٌ لا دليلُ تنفيذ"), there is a "ما لا يعنيه" column, and the key says "«معتمد» لا يعني «منفذ»".
5. **Fingerprints and prohibitions kept:** م1 `e35095ea…b072` → `5b6ebe24…` with no change to `halt-switch.mts`, and a stop if any fingerprint mismatches. م2 uses the §10.6 map (7 files + `config/royal-console.yaml`). ش3 = أ. م10 = أ with the change to `main` protection stated as not authorised. Under ش1, simulation is not evidence, Roughtime alone is rejected, and no simulator name goes into `SUPPORTED_FRESHNESS_BACKENDS`. Option labels م1 س1, م2 ن1, م4 ك2, م5 ب1, ش1 ح1, ش2 ت3 and ش3 أ match the package's §4/§5/§6.3/§12/§14 labels and its recommendations.
6. **Integration-protection discrepancy is accurate.** `gh api repos/ovvvog/xuux/branches/wl-532-533-integration/protection` (measured now) returns `required_approving_review_count: 1`, contexts `["فحص الجودة الكامل"]`, `strict: false`, `enforce_admins: true`, `allow_force_pushes: false`, `allow_deletions: false`. This matches directive §3 cell for cell. Option أ in package §5.9 says "طلبٌ مطلوبٌ بلا موافقة", so the "1 vs 0" mismatch is correctly flagged and was not changed. The collaborators `soaav-svg` and `xuuux-voox` are real (measured with `gh api …/collaborators`).
7. **`main` protection claims are accurate** (1 approval, the required check, `enforce_admins`, `required_conversation_resolution: true`, no force-push or delete). `main` = `a5af34f5`, not touched. The repo is `public`, as directive §4 says.
8. **ADR 0007 §13 keeps the evidence requirements:** C1–C10 on real hardware, replay, consistency, outage and recovery. CI and simulation are not hardware evidence. §9 item 4 is kept (the executor issues no state-changing TPM command), and NV allocation on the real TPM is done by the owner. 13.2 states that automated review is not human approval. Article 11 and ق4 are excluded.
9. **No invented secret, host or contact:** contacts stay as placeholders (`contact:audit-desk`, `contact:sovereign-desk`), and all secrets, TLS material, tokens, hosts and VMs are listed as missing owner inputs (§6).
10. **Related policies:** I searched with `rg` for "موافقة بشرية / مراجعة بشرية / human / approv / external review" in AGENTS.md, GOVERNANCE_RULE.md, docs/ and config/. Nothing directly contradicts §13:
    - The judicial or ethical "مراجعة بشرية" in `docs/roadmap/03-roadmap-to-100.md` M8.04, `docs/FUTURE_SCIENCE_REGISTRY.md` and `config/royal-reports.yaml` (`type: human`) are product-domain features, not governance gates. They are correctly left alone.
    - `docs/POLICY_GOVERNANCE.md:11` ("لا يحل هذا محل مراجعة بشرية") is about the policy engine, not this gate.
    - GOVERNANCE_RULE Article 11 and §11.1 already equate model review with human review for M11.04–06 and are excluded from this change.
    - `RISK-0054` §9 ق-6 ("مراجعةٍ مستقلّةٍ للأداة") is now satisfied by the §13.2/§5 review policy. That is consistent with it.

## Findings

### MEDIUM-1 — Matrix uses a status outside its own key, and combines statuses
**Evidence:** `docs/EXECUTION_MATRIX.md`. The key (directive §31) lists معتمد · مخطط · منفذ · مختبر · مراجع · مدمج · مغلق · بانتظار المالك · بانتظار عتاد · NO-GO. Six rows instead use **«قيد التنفيذ»**, which is not in the key: م1, م2+ش3+م3, م8, م10, ف4, ف5. Other rows combine two values or add free text: «معتمد · بانتظار عتاد» (م4, م5, م6), «معتمد · بانتظار عتاد/المالك» (ش1), «معتمد (معالجةٌ مؤقّتة)» (ش2), «بانتظار المالك (توليدُ السرّ) بعدَ الوصل» (م3). Only PR #692 (WL-686) exists today. WL-683/684/685/687/688 have no PR, so none of these rows is «منفذ» yet.
**Fix:** Replace «قيد التنفيذ» with a key value: «مخطط» where no commit or PR exists yet, and «منفذ» plus PR/branch where one does (ف4 → `#692`). Split the decision state from the execution state, for example with a separate column «القرار: معتمد». The الحالة column would then hold exactly one key value (for example م4: الحالة = بانتظار عتاد, القرار = معتمد). Alternatively, define «قيد التنفيذ» in the key, but that adds to the owner's list, so it is not preferred.

### MEDIUM-2 — م6 (= س1) is represented without its "mandatory fence in production" element
**Evidence:** Package §5.4 defines **«س1 — مُشرِفٌ بـUID مخصّص وsystemd، وسياجٌ إلزاميٌّ في الإنتاج»**, with the residual «superuser خارجَ السياج … لا يُغلَق». Directive §2 م6 and matrix م6 both read «مُشرِفٌ بـUID مخصّص عبرَ systemd، وحسابٌ ثابتٌ لكلِّ عامل، وVM…». `rg 'سياج'` finds nothing in either file. Leaving out the mandatory-fence part weakens the chosen option, because the fence stays "optional" (the current state, which is option س3).
**Fix:** Add «وسياجٌ إلزاميٌّ في الإنتاج» to the م6 text in both files. Also add the declared residual «superuser/root خارجَ السياجِ بالتعريف — لا يُغلَق» to the «ما لا يعنيه» column.

### MEDIUM-3 — ADR 0007 §13.2 and the new status line are broad enough to reach the R3-A-01 council verdict
**Evidence:** §13.2 says «شرطُ «المراجعةِ المستقلّة» في هذا القرارِ وملحقاتِه … يُستوفى بمراجعةٍ تقنيّةٍ مستقلّةٍ موثَّقةٍ يشكّلُها المنفِّذُ». The ADR elsewhere makes the closure of R3-A-01 «حكمُ مجلسٍ مستقلٍّ في جولةٍ لاحقةٍ» (line 5, also lines 172 and 187) and refers to «الجولةُ الرابعةُ» (line 227). The new status line says the required review «صارَت مراجعةً تقنيّةً مستقلّةً … لا موافقةً بشريّةً خارجيّة», with no exception. §13.3 excludes ق4 and Article 11 but does not name R3-A-01 or the ADR's council rounds. Read literally, the text lets a single-agent review stand in for the council verdict on R3-A-01, which would loosen it.
**Fix:** Limit 13.2 to the reviews it is meant to replace: tool and adapter reviews (ق-6, ر1), and implementation reviews of PRs under this ADR. In 13.3, add explicitly: «حكمُ إغلاقِ `R3-A-01` وجولاتُ مجلسِ ADR 0007 (‏الجولةُ الرابعة) تبقى لمجلسِ النماذجِ بالمادة 11، ولا تُستوفى بهذا القسم». Mirror that short exception in the status line.

### MEDIUM-4 — The owner's directive is paraphrased, not recorded. Cited sections (§30, §31) cannot be checked in the repo
**Evidence:** The directive record cites «توجيهُ المالكِ المكتوبُ في 2026-12-05 17:37 +03», but only one owner sentence is quoted (§5). The matrix key cites «التوجيه §31», and the work log cites «التوجيه §30». No file in the repo contains those sections. Several claims rely on owner wording that cannot be verified here: «W-A غيرُ معتمَدٍ احتياطاً», «أنشأها المالكُ من الواجهة» (م9), «المالكُ نصَّ على أنّه لم يفوّضِ التسجيلَ نيابةً عنه» (م7), and the quote «لا توجد موافقات مراجعة مطلوبة». For a sovereignty record, the decisive wording must be auditable. A future reader cannot tell the owner's text from the executor's interpretation.
**Fix:** Commit the owner's directive verbatim as an annex, for example `docs/decisions/WL-682-owner-directive-verbatim.md`, with secrets or personal data redacted if there are any. At minimum, include the exact text of each decision line, the review-policy line, and §30/§31. Cite the annex at each claim above. If a claim is not in the owner's text (for example "created from the UI"), restate it as measured fact only: «قيسَت 200 بعدَ أن كانت 404 في `WL-681`».

### LOW-1 — EXT-6 shown as «منفذ» in the governance row
**Evidence:** Matrix row «حوكمة (§17–§18) | `EXT-6` (شقُّ الموافقات) | … | منفذ». The ش1 row lists EXT-6 as waiting for hardware. A reader may take this as partial progress on the debt's closure criterion.
**Fix:** Put «—» in the الدين column, or add «`EXT-6` يبقى مفتوحاً؛ هذا تعديلٌ حوكميٌّ لا تقدّمٌ في معيارِ إغلاقِه».

### LOW-2 — Ambiguous labels: "م1–م8" and "م8" for LIVE-81 inputs, and "T2" for LIVE-73
**Evidence:** Matrix ف5 says «ناقص: مناوبون (م8)», and the LIVE-81 row says «بانتظار المالك (م1–م8)». These are LIVE-81 inputs, but they read like owner decisions م1–م8. Directive §6 prefixes them correctly with «`LIVE-81` م8». Directive ش2 says «T2 بعدَ عقدِ المقبس», which refers to LIVE-73 T2-a/b/c, while T2 is also `WL-673/T2` (ف5, incident drill).
**Fix:** Write «مدخلُ `LIVE-81` م8» or «`LIVE-81` م1–م8», and «`LIVE-73` T2-a/b/c».

### LOW-3 — Hardware-changing stages: explicit per-stage owner go not restated
**Evidence:** ADR §12 ends with «كلُّ مرحلةٍ تُغيِّرُ حالةَ العتادِ تنتظرُ إذناً جديداً صريحاً ومحدّداً من المالك». §13.1 marks NV allocation «معتمَدٌ تصميماً» and assigns execution to the owner, but it does not say whether the owner's blanket «أوافق على أي عمل تقني يتطلبه أي قرار» replaces that per-stage go for S1/S3–S5 and W-P1 (ق-6). This is not a loosening today, because the owner runs the steps himself, but it is unclear.
**Fix:** Add one line to 13.3: «§12 (إذنٌ محدّدٌ لكلِّ مرحلةٍ مُغيِّرةٍ للعتاد) وق-6 (W-P1 بعدَ مراجعةِ الأداة) باقيان».

### LOW-4 — The new review policy's own reporting path is not used by this PR
**Evidence:** Directive §5.3 requires a report for each review in `docs/reviews/<WL>/`. That directory does not exist on the head. Under §5.4, blocking findings must be handled before merge.
**Fix:** Before merge, commit this review and the other WL-682 reviews to `docs/reviews/WL-682/`, then refresh the matrix's المراجعة, PR and CI columns for the governance row (#693, `b6630569`, CI run).

### INFO
- م3: the BRIEF says LoadCredentialEncrypted is "preferred". The record lists `LoadCredential`/`LoadCredentialEncrypted` without that preference. Add it if the owner's text says so.
- م10: package §5.10 makes adding the new CI check to required checks an owner configuration condition. If «فحص الجودة الكامل» depends on the new job, it is covered transitively. State that explicitly in the matrix so it is not read as a pending owner action.
- The HANDOFF row title is cut off at «وانحر». It looks like generator truncation and is cosmetic.

## Verdict
**REQUEST CHANGES (non-blocking for safety, blocking for accurate representation): 0 Critical, 0 High, 4 Medium, 4 Low.**
The PR does not close any debt, keeps RISK-0054 = NO-GO, does not register M0.06, does not touch `main` or protection settings, invents nothing, and reports the integration-protection discrepancy accurately. ADR §13 removes the external-human-approval gate while keeping the evidence and real-hardware requirements, and it does not equate automated review with human approval.
Before merge, fix M-1 (status vocabulary), M-2 (the full م6 = س1 text), M-3 (narrow §13.2 so it cannot reach the R3-A-01 council verdict) and M-4 (an auditable verbatim owner text). The Low items are recommended.
