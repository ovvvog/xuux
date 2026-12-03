# WL-667 — شطرُ المنفِّذ في صفوفِ المجلس (‏D): أدلّةُ اختبارٍ مقيسةٌ على رأسٍ واحد

> **ليس إغلاقاً ولا حكماً.** كلُّ صفٍّ هنا يبقى «مفتوح — لم يُحكَم». الإغلاقُ حكمُ المجلسِ أو المراجعِ
> المستقلِّ ولا يُفوَّض (‏`docs/roadmap/UNIFIED_DEBT_REGISTER.md`). وهذه الوثيقةُ تجمعُ ما على المنفِّذِ وحدَه:
> أيُّ اختبارٍ يشهدُ لكلِّ صفّ، وما نتيجتُه على رأسٍ مسمّى. **لا مراجعةَ مستقلّة**؛ التشغيلُ ذاتيٌّ وقابلٌ للإعادة.

## 1. ما قِيس وكيف

- **الرأس:** `wl-666-audits@c78e90ca` (‏`c78e90ca`)، وفيه `WL-662`…`WL-666` كلُّها. دُمِجَت `WL-663`/`WL-664`/`WL-665`
  في فرعِ التكاملِ (‏`#674`/`#675`/`#676`)، و`WL-666` في الطلبِ `#677`.
- **البيئة:** PostgreSQL 18 (‏`DATABASE_URL`) و15 (‏`XUUX_LEGACY_PG_URL`)، و`swtpm` حيّ (‏`XUUX_TPM_SIM=1`). كلُّ ملفٍّ
  وحدَه بـ`node --test --test-concurrency=1 --test-timeout=120000`، إلّا `backup-restore` فبأمرِ المشروعِ نفسِه
  (‏`npm run test:backup-restore`، ‏240 ثانية).
- **الربط:** 49 صفّاً من صنفِ D، وكلُّ صفٍّ مربوطٌ بملفّاتِ الاختبارِ التي تذكرُه أو تقيسُ إصلاحَه، وعددُها 69 ملفّاً
  فريداً (‏`docs/external-review/evidence/wl667-council-2026-12-02/row-test-map.json`). الربطُ نفسُه عملُ المنفِّذ، وهو
  أوّلُ ما يُراجَع.
- **الخامّ:** `docs/external-review/evidence/wl667-council-2026-12-02/summary.txt` (‏سطرٌ لكلِّ ملفٍّ بالعدّادات).

## 2. النتيجة

- **69 ملفّاً:** 1151 اختباراً، 1131 نجاح، **0 فشل**، 20 تخطٍّ.
- **49 صفّاً من 49:** كلُّ ملفّاتِها ناجحة.
- **التخطّياتُ العشرون كلُّها بيئيّةٌ** وتعملُ في خطواتِ CI المخصّصة (‏تدقيقُ `WL-666` §2):

  | الملف | العدد | السبب |
  |---|---|---|
  | `tests/sim/tpm-ceremony-wl416.test.mjs` | 10 | `pwsh` غيرُ مثبَّت |
  | `tests/sim/tpm-ceremony-guard.test.mjs` | 4 | `pwsh` غيرُ مثبَّت |
  | `tests/persistence/db-real-pg-tls.test.mjs` | 5 | يحتاجُ خادمَ PostgreSQL حقيقيّاً بـTLS (‏`XUUX_REAL_PG_TLS=1`) |
  | `tests/fence/db-fence.test.mjs` | 1 | `XUUX_FENCE_FAKETIME_FILE` غيرُ مضبوط (‏libfaketime) |

- **تصحيحان في طريقةِ القياسِ لا في الاختبارات:**
  1. أوّلُ تشغيلٍ لـ`db-fence` على `0adc84ad` رسبَ في 21 اختباراً، والسببُ قاعدةٌ متروكةٌ من تشغيلٍ مقتول
     (‏`state_test_ledgercommit_318714d4`) فأعطت `XF415 worker_database_reach`. أُسقِطَت القواعدُ المتروكةُ قبلَ كلِّ
     تشغيل، فنجحَ الملفُّ 72/73 بتخطٍّ بيئيٍّ واحد.
  2. شغّلَ المُشغِّلُ `backup-restore` أوّلاً بمهلةِ 120 ثانيةٍ للملفّ، فأُلغيَ بالمهلةِ (‏79 نجاح، 0 فشل، 1 ملغى). أمرُ
     المشروعِ يمنحُه 240 ثانية، فأُعيدَ به فنجحَ 88/88. لم تُرفَعْ أيُّ مهلةٍ في المستودع.

## 3. الجدول — صفّاً صفّاً

| الصفّ | ملفّاتُ الاختبارِ المرتبطة | النتيجةُ على `c78e90ca` | حكمُ المجلس |
|---|---|---|---|
| `UF-01` | `root-of-trust/production-runtime.test.mjs` 45/45<br>`root-of-trust/replay-limit.test.mjs` 10/10<br>`root-of-trust/round-2-remediation.test.mjs` 28/28<br>`root-of-trust/round-3-remediation.test.mjs` 12/12 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `UF-03` | `root-of-trust/production-runtime.test.mjs` 45/45<br>`root-of-trust/replay-limit.test.mjs` 10/10<br>`root-of-trust/round-2-remediation.test.mjs` 28/28<br>`root-of-trust/round-3-remediation.test.mjs` 12/12 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `UF-07` | `root-of-trust/command-ledger.test.mjs` 31/31<br>`root-of-trust/production-runtime.test.mjs` 45/45<br>`root-of-trust/replay-limit.test.mjs` 10/10<br>`root-of-trust/round-2-remediation.test.mjs` 28/28<br>`root-of-trust/round-3-remediation.test.mjs` 12/12 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `M11.04-F05` | `root-of-trust/production-runtime.test.mjs` 45/45<br>`tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `M11.04-F07` | `root-of-trust/round-4-halt-log-witness.test.mjs` 6/6<br>`tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R5-A-06` | `external-review/ops-1-adversarial.test.mjs` 81/81<br>`external-review/scope-drift-check.test.mjs` 24/24<br>`external-review/skip-baseline.test.mjs` 19/19<br>`root-of-trust/wl-326-commit-barrier.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R5-B-05` | `egress/egress-gate.test.mjs` 18/18<br>`root-of-trust/r5-b-07-halt-royal-command.test.mjs` 7/7 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R5-B-10` | `policy/enforcement-point.test.mjs` 20/20 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R4-K3-01` | `root-of-trust/replay-limit.test.mjs` 10/10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-A-05` | `constitution/amendment-path-restore.test.mjs` 15/15<br>`core/r6-a-08-kernel-safe-mode-bypass.test.mjs` 17/17<br>`governance/quarantine-snapshot-restore.test.mjs` 3/3<br>`identity/agent-quarantine-restart.test.mjs` 6/6<br>`identity/capability-grant-restart.test.mjs` 10/10<br>`inference/budget-snapshot-restore.test.mjs` 8/8<br>`production/wl-305-quarantine-restart.test.mjs` 7/7<br>`production/wl-361-grants-store-restart.test.mjs` 9/9<br>`root-of-trust/wl-363-grants-sealed-state.test.mjs` 18/18 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-A-07` | `core/authorization-point.test.mjs` 6/6<br>`data/legal-hold-sovereign.test.mjs` 11/11<br>`policy/r6-a-07-sovereign-deferral.test.mjs` 5/5<br>`policy/simulator.test.mjs` 2/2<br>`policy/sovereign-threshold.test.mjs` 8/8<br>`production/wl-303-sovereign-authorization.test.mjs` 18/18<br>`sim/tpm-ceremony-guard.test.mjs` 4/8 تخطٍّ 4 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-A-08` | `core/r6-a-08-kernel-safe-mode-bypass.test.mjs` 17/17<br>`sim/tpm-ceremony-guard.test.mjs` 4/8 تخطٍّ 4 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-A-09` | `data/legal-hold-sovereign.test.mjs` 11/11 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-A-10` | `docs/external-review-pack.test.mjs` 15/15<br>`external-review/ops-1-adversarial.test.mjs` 81/81 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `R6-B-03` | `persistence/db-real-pg-tls.test.mjs` 0/5 تخطٍّ 5<br>`persistence/db-tls-handshake.test.mjs` 5/5 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `CO55-M11.05-R3-01` | `docs/wl-510-council-retest-package.test.mjs` 3/3<br>`notifications/r5-b-04-email-egress.test.mjs` 9/9<br>`sim/tpm-ceremony-guard.test.mjs` 4/8 تخطٍّ 4 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `CO55-M11.05-R3-02` | `authn/king-auth.test.mjs` 19/19 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `CO55-M11.05-R3-03` | `external-review/contract-rounds-consistency.test.mjs` 4/4 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-25` | `core/kernel-halt-after-seal.test.mjs` 2/2<br>`production/wl-303-sovereign-authorization.test.mjs` 18/18<br>`production/wl-304-sealed-execution-path.test.mjs` 6/6 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-27` | `production/wl-306-quarantine-report-sealed.test.mjs` 3/3<br>`production/wl-309-quarantine-reporters-sealed.test.mjs` 7/7 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-30` | `root-of-trust/sealed-audit-ordering.test.mjs` 5/5 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-31` | `core/kernel-halt-after-seal.test.mjs` 2/2 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-32` | `root-of-trust/sealed-event-sink-pending.test.mjs` 3/3 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-34` | `tooling/production-cli-hsm.test.mjs` 7/7 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-35` | `root-of-trust/wl-326-commit-barrier.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-36` | `root-of-trust/wl-326-commit-barrier.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-37` | `root-of-trust/wl-331-clock-state.test.mjs` 5/5<br>`tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-40` | `fence/halt-integrity.test.mjs` 22/22<br>`root-of-trust/live-40-intent-box-limits.test.mjs` 4/4<br>`tooling/halt-switch-cli.test.mjs` 8/8<br>`tooling/production-cli-hsm.test.mjs` 7/7 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-25` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-27` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-28` | `tooling/guard-doc-counts.test.mjs` 69/69 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-41` | `root-of-trust/live-41-intent-ordering.test.mjs` 5/5 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-29` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-30` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-31` | `tooling/gen-unified-register.test.mjs` 2/2<br>`tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-32` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `DOC-33` | `tooling/guard-project-state.test.mjs` 66/66 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-48` | `sim/tpm-ceremony-wl416.test.mjs` 20/30 تخطٍّ 10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-49` | `sim/tpm-ceremony-wl416.test.mjs` 20/30 تخطٍّ 10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-50` | `sim/tpm-ceremony-wl416.test.mjs` 20/30 تخطٍّ 10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-51` | `sim/tpm-ceremony-wl416.test.mjs` 20/30 تخطٍّ 10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-52` | `sim/tpm-ceremony-wl416.test.mjs` 20/30 تخطٍّ 10 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-53` | `notifications/email-crlf.test.mjs` 5/5 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-55` | `notifications/r5-b-04-email-egress.test.mjs` 9/9 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-56` | `notifications/r5-b-04-email-egress.test.mjs` 9/9 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-75/RLS-INITPLAN` | `fence/db-fence.test.mjs` 72/73 تخطٍّ 1<br>`fence/lease-expiry.test.mjs` 13/13<br>`fence/rls-halted-readers.test.mjs` 3/3<br>`fence/rls-initplan-midstatement.test.mjs` 5/5<br>`persistence/migrator.test.mjs` 47/47 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-75/RLS-SILENT-SKIP` | `fence/end-guard.test.mjs` 7/7<br>`fence/lease-expiry-silent-skip.test.mjs` 11/11<br>`fence/silent-skip-matrix-delete.test.mjs` 15/15<br>`fence/silent-skip-matrix-update.test.mjs` 15/15<br>`persistence/migrator.test.mjs` 47/47 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-78` | `persistence/atomicity.test.mjs` 13/13<br>`persistence/backup-restore.test.mjs` 88/88<br>`persistence/restore-admin-partition.test.mjs` 5/5<br>`persistence/restore-atomicity.test.mjs` 9/9<br>`persistence/restore-session-timeouts.test.mjs` 10/10<br>`persistence/restore-stall.test.mjs` 5/5<br>`persistence/restore-target-ownership.test.mjs` 5/5 | كلُّها ناجحة | مفتوح — لم يُحكَم |
| `LIVE-78/CONTENT-INTEGRITY` | `persistence/atomicity.test.mjs` 13/13<br>`persistence/backup-restore.test.mjs` 88/88 | كلُّها ناجحة | مفتوح — لم يُحكَم |

## 4. ما يبقى على المجلس

- لكلِّ صفّ: جولةُ تحقّقٍ مستقلّةٌ على الرأسِ المدموجِ بتقريرٍ خامّ، ثمّ حكمٌ في `config/external-review.yaml`. لم
  يُمَسَّ هذا الملفّ.
- مراجعةُ الربطِ نفسِه (‏`row-test-map.json`): هل يقيسُ الملفُّ المربوطُ ادّعاءَ الصفّ؟ هذا حكمٌ لا يُقاسُ بالعدّادات.
- `RISK-0054 = NO-GO` حتى ق1–ق5. نجاحُ هذه الاختباراتِ ليسَ منها.

## 5. ملحقٌ مؤرَّخ — `WL-673` (‏2026-12-03): قسمةُ `backup-restore` في `WL-672`

**لا يُغلِقُ صفّاً ولا يُعدِّلُ ما سبق.** الجدولُ في §3 شهادةٌ على `c78e90ca` ويبقى كما هو. قسمَ `WL-672`
`tests/persistence/backup-restore.test.mjs` (‏88 اختباراً) خمسةَ ملفّاتٍ بأسماءِ الاختباراتِ نفسِها، فصارَ صفّا
`LIVE-78` و`LIVE-78/CONTENT-INTEGRITY` مربوطَين بالخمسةِ مكانَ الواحد
(‏`docs/external-review/evidence/wl673-council-split-2026-12-03/row-test-map-delta.json`).

| الملف | النتيجة (‏PostgreSQL 18، ‏`wl-672-live-82-split@8bb5494f`) |
|---|---|
| `persistence/backup-restore.test.mjs` | 26/26 (‏240 ث، استثناءُ `WL-601`؛ ‏41 ث) |
| `persistence/backup-staging.test.mjs` | 22/22 (‏120 ث؛ ‏35 ث) |
| `persistence/restore-fence-guard.test.mjs` | 10/10 (‏120 ث؛ ‏13 ث) |
| `persistence/backup-content-digest.test.mjs` | 18/18 (‏120 ث؛ ‏25 ث) |
| `persistence/backup-digest-coverage.test.mjs` | 12/12 (‏120 ث؛ ‏26 ث) |
| **المجموع** | **88/88، 0 فشل، 0 تخطٍّ** — كما في §3 قبلَ القسمة |

الخامّ: `docs/external-review/evidence/wl673-council-split-2026-12-03/summary.txt`. والصفّانِ **مفتوحانِ — لم يُحكَما**.

