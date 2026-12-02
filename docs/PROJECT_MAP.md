# الخريطةُ التقنيّةُ للمشروع (‏`WL-648`)

> **ما هذه الوثيقة:** خريطةُ ملاحةٍ لوكيلٍ جديد — أين يقعُ كلُّ شيءٍ وكيف يجري — **لا مصدرَ حالة**. الحالةُ من
> Git وCI ثمّ [`HANDOFF.md`](HANDOFF.md) ثمّ [`roadmap/06-debt-register.md`](roadmap/06-debt-register.md) بترتيبِ
> [§0 من فهرسِ الوثائق](README.md)، والمعماريّةُ المقيسةُ في [`CURRENT_STATE.md`](CURRENT_STATE.md). كُتِبَت على
> `wl-532-533-integration@22b05f8d` (‏2026-12-01)؛ وكلُّ رقمٍ هنا لقطةٌ بذلك الكوميت.

## 1 — الطبقاتُ في سطرٍ لكلٍّ

| الموضع | المسؤوليّة | الشرحُ الحاكم |
| --- | --- | --- |
| `src/root-of-trust/*.mts` | النواة: التاجُ والأمرُ الملكيُّ، مفتاحُ الإيقاف (‏`halt-switch.mts`)، السجلُّ المختومُ وحاجزُ الالتزام، بيانُ الحالةِ ومنعُ الرجوع، مزوِّدو المفاتيح (‏محلّيٌّ/بعيدٌ/PKCS#11). تُبنى إلى `.mjs` بـ`npm run build` (‏`tsconfig.build.json`) | [`ROOT_OF_TRUST.md`](ROOT_OF_TRUST.md) · ADR [`0006`](adr/0006-state-manifest-seal-and-anti-rollback-limit.md) |
| `src/production/` | `entrypoint.mjs` (‏الإقلاعُ الإنتاجيُّ يرفضُ مغلقاً بلا مصدرِ حداثة) و`sovereign-console.mjs` | [`CURRENT_STATE.md`](CURRENT_STATE.md) §3 |
| `src/persistence/` | المُهاجِر (‏`migrator.mjs`)، مستودعا الذاكرةِ وPostgreSQL، وحدةُ العمل، الاحتفاظ، حفظُ البيانات، الانعكاس | [`PERSISTENCE.md`](PERSISTENCE.md) · ADR [`0001`](adr/0001-postgresql.md) |
| `src/fence/` | عميلُ سياجِ القاعدة (‏`db-fence.mjs`: السياديّ/الجذر/العامل)، إيقافُ الآثارِ خارجَ القاعدة (‏`effects.mjs`: cgroup وخروجٌ وOutbox)، سلامةُ الإيقافِ الصارمة D-14 (‏`halt-integrity.mjs`) | [`THREAT_MODEL.md`](THREAT_MODEL.md) §9 · §3 أدناه |
| `src/execution/` · `src/scheduling/` | طابورُ المهامِّ الدائمُ والعاملُ والميزانيّة؛ المجدولُ ودفترُ الإطلاقات | [`EXECUTION_RUNTIME.md`](EXECUTION_RUNTIME.md) · [`SCHEDULING.md`](SCHEDULING.md) |
| `src/policy/` · `src/governance/` · `src/authn/` · `src/identity/` · `src/owner-identity/` | السياسةُ وحوكمتُها، الحجرُ ونظامُ القانون، المصادقةُ والهويّات | [`POLICY_MODEL.md`](POLICY_MODEL.md) · [`KING_AUTHENTICATION.md`](KING_AUTHENTICATION.md) · [`OWNER_IDENTITY.md`](OWNER_IDENTITY.md) |
| `src/constitution/` `legislation/` `judiciary/` `institutions/` `federation/` `reports/` `royal-decision/` | نموذجُ الدولةِ الحاكم: الدستور، التشريع، القضاء، المؤسّساتُ وولاياتُها، التفويضُ الترابيّ، التقاريرُ الملكيّة، حزمةُ القرار | وثيقةُ كلِّ وحدةٍ في `docs/` (‏[§2 من الفهرس](README.md)) |
| `src/api/` `transport/` `console/` `audit-viewer/` `notifications/` `egress/` `inference/` `models/` `knowledge/` `events/` `data/` | الواجهةُ والنقل، الديوانُ وعارضُ التدقيق، القنواتُ وبوّابةُ الخروج، مُوائمُ الاستدلال، المعرفة، الأحداث، البيانات | [`API_LAYER.md`](API_LAYER.md) · [`TRANSPORT.md`](TRANSPORT.md) · [`EVENTS.md`](EVENTS.md) |
| `src/operations/` `crisis/` `incident-response/` `observability/` `telemetry/` `service-levels/` `cost-capacity/` `environment/` `deployment/` `regions/` `recovery/` `chaos/` `emergency/` `readiness/` `time/` | التشغيلُ والقياسُ والنشرُ والتعافي والفوضى والطوارئ والجاهزيّةُ والوقتُ المُبرهَن | وثيقةُ كلٍّ في `docs/` |
| `scripts/` (‏145 ملفّاً متتبَّعاً) | نقاطُ الدخولِ والأدواتُ والحواجز (‏§2)، و`scripts/lib/` منطقُها المشترك (‏`project-state.mjs` محلِّلُ الذاكرة، `pg-tools.mjs`، `psql-session.mjs`) | `package.json` `scripts` |
| `config/` | العقود: `*.yaml` لكلِّ وحدةٍ يحرسُها `guard:*`، و`project-state.yaml` (‏عقدُ الذاكرة)، و`db-connection-map.yaml` و`fence-effects.yaml` (‏السياج)، و`external-review.yaml` (‏للمجلس) | [`README.md`](README.md) §1–§2 |
| `migrations/` | 38 هجرةً `up`/`down` (‏§3) | [`PERSISTENCE.md`](PERSISTENCE.md) |
| `seed/` | مصدرُ حقيقةِ بنيةِ الدولة (‏`validate:seed`، `check:registries`) | [`STATE_TREE_CATALOG.md`](STATE_TREE_CATALOG.md) |
| `sim/` | محاكياتُ تطوير: `tpm` و`tpm-host` و`tpm-ceremony` و`freshness-nv` و`channel` — **دليلُ محاكاةٍ لا عتاد** | `sim/tpm/README.md` · ADR [`0007`](adr/0007-tpm-nv-counter-freshness-anchor-design.md) |
| `web/` · `clients/state-reader/` | واجهةُ عرضٍ ساكنة وقارئُ حالةٍ خارجيّ | [`EXTERNAL_CONSUMER.md`](EXTERNAL_CONSUMER.md) |
| `engines/` `interfaces/` `contracts/` `operations/` `data-platform/` `infrastructure/` `federation/` | **عناوينُ مجلّداتٍ بلا كودٍ تنفيذيّ** (‏`README.md` من أربعةِ أسطر) | [`README.md`](README.md) §6 |
| `civilization/` `institutions/001-…` `federation/regions/001/…` | عيّنةٌ قالبيّةٌ مرجعيّةٌ (‏109 ملفّات بقرارِ المالك 2026-08-23، ومرجعٌ دائمٌ بقرارِ `WL-657`) محروسةٌ بـ`guard:templates` — `DOC-21` مُغلَق | [`audit/template-allowlist.txt`](audit/template-allowlist.txt) |

## 2 — نقاطُ الدخولِ ومساراتُ التنفيذ

| الأمر | الملفّ | المسار |
| --- | --- | --- |
| الإقلاعُ الإنتاجيّ | `scripts/production-entry.mjs` ⇐ `src/production/entrypoint.mjs` ⇐ `production-boot.mts` | يرفضُ مغلقاً: `SUPPORTED_FRESHNESS_BACKENDS` فارغة (‏`RISK-0054 = NO-GO`، [حزمةُ القرار](decisions/RISK-0054-freshness-source-decision.md)) |
| `npm run serve` | `scripts/serve-state.mjs` | بابُ الدولةِ **للتطويرِ وحدَه** (‏`D-1`) |
| `npm run worker` | `scripts/worker.mjs` | عاملُ التنفيذ؛ مع السياجِ هو الكاتبُ المُسيَّجُ الوحيد (‏`FENCED_WRITER`) |
| `node scripts/scheduler.mjs` · `task-runner.mjs` · `isolated-task-runner.mjs` | المجدولُ والمُشغِّلُ والمُشغِّلُ المعزول (‏userns) | `DEFAULT_DENY` تحتَ السياج |
| `npm run halt` · `royal-command.mjs` · `rotate:king-key` · `anchor:log` | مفتاحُ الإيقاف، الأمرُ الملكيّ، تدويرُ المفتاح، المرساة | [`ROOT_OF_TRUST.md`](ROOT_OF_TRUST.md) |
| `npm run migrate -- up/down/status` · `verify:migrations` | `scripts/migrate.mjs` ⇐ `src/persistence/migrator.mjs` | السياجُ (‏0024+) يتطلّبُ superuser |
| `npm run backup` · `npm run restore` | `scripts/backup.mjs` · `scripts/restore.mjs` | §5 |
| `npm run fence:audit` · `fence-lab.mjs` · `fence-sovereign-reaper.mjs` | مدقّقُ قدراتِ العامل، المختبرُ على عنقودٍ مؤقّت، حاصدُ السياديّ | [`THREAT_MODEL.md`](THREAT_MODEL.md) §9 |
| `hsm:*` · `pkcs11-*.mjs` · `tpm-sim-ci.sh` · `hsm-softhsm-ci.sh` | أدواتُ HSM وTPM — **SoftHSM وswtpm لا عتاد** | [`HSM_KEYS.md`](HSM_KEYS.md) |
| `*:drill` (‏`recovery` `region` `chaos` `emergency`) | تمارينُ مؤتمتة | [`RECOVERY.md`](RECOVERY.md) · [`CHAOS.md`](CHAOS.md) · [`EMERGENCY_DRILL.md`](EMERGENCY_DRILL.md) |
| `readiness:report` · `handoff:report` · `royal:packet` | مولِّداتُ الوثائقِ المحروسةِ بايتاً ببايت | [`README.md`](README.md) §3 |

## 3 — قاعدةُ البياناتِ والهجرات

PostgreSQL (‏CI: `postgres:18.6-alpine`؛ السياجُ يشترطُ ≥ 16). مخطّطُ الدولةِ `state`، ودفترُ الهجراتِ
`public.schema_migrations`، والسياجُ في مخطّطِ `fence`. كلُّ هجرةٍ تُبرهَنُ بـ«تقديم ثمّ تراجع ثمّ تقديم» في CI (‏M3.03)
وبـ`verify:migrations` على قاعدةٍ معزولة. **الغرضُ أدناه سطرُ رأسِ ملفِّ `up` مختصَراً**:

| الهجرة | الغرض |
| --- | --- |
| `0001` | المخطّطُ الأوّلُ لطبقةِ الاستمراريّة (‏M3.02) |
| `0002` | توفيقُ المخطّطِ مع سجلّاتِ الميدان (‏M3.05) |
| `0003` | حوكمةُ إصداراتِ السياسةِ ومحاكي الأثر (‏M4.06/M4.08) |
| `0004` | طابورُ المهامِّ الدائمُ ودفترُ انتقالاتِها (‏M5) |
| `0005` | دفترُ اعتماداتِ إعادةِ التصنيف (‏M7.01) |
| `0006` | مادّةُ الذاكرةِ لا تُخزَّنُ نصّاً (‏M7.03) |
| `0007` | دفترُ نسبِ البيانات (‏M7.04) |
| `0008` | انتهاءُ ذاكرةِ الوكلاءِ قيداً في القاعدة (‏M7.05) |
| `0009` | دفترُ شواهدِ المحوِ وفهرسُ عقدِ الذاكرة (‏M7.06) |
| `0010` | قنواتُ الأحداث: التدفّقاتُ ومواضعُ القراءة (‏M7.07) |
| `0011` | ربطُ القانونِ بسندِه وأداةِ إنفاذِه (‏M8.02) |
| `0012` · `0013` | مسارُ القضيّة؛ فصلُ المصالحِ والمراجعةُ البشريّة (‏M8.03/M8.04) |
| `0014` · `0015` | تشغيلُ المؤسّسات؛ الاختصاصُ والصلاحيّاتُ والمساءلة (‏M8.05/M8.06) |
| `0016` · `0017` | التفويضُ الترابيّ؛ سجلُّ التفويضاتِ النافذة (‏M8.07/M8.08) |
| `0018` | التقاريرُ الملكيّةُ الدوريّة (‏M8.09) |
| `0019` · `0020` | ظرفُ توقيعِ السياسة (‏GPT-F02)؛ سجلُّ سحبِ الشهادات (‏Grok-F03) |
| `0021` | دفترُ الإطلاقاتِ المجدولة (‏`D-4`) |
| `0022` · `0023` | `claim_id` للحجز؛ تفرّدُ اسمِ العاملِ الحيّ (‏`LIVE-45`) |
| **`0024`** | **السياج** (‏`WL-532`): زنادُ `fence.guard_write()` على كلِّ جدولٍ خارجَ النظام، ومُطلِقاتُ أحداثٍ تمنعُ DDL في RUNNING، و`fence.check_fenced()`، وأوامرُ سياديّةٌ بـEd25519 تُتحقَّقُ داخلَ القاعدة |
| `0025` | حاصدُ انقضاءِ الإيجار (‏`WL-542`) |
| `0026` | قراءةُ العاملِ خارجَ `state` ومشتقّاتُ `fence` (‏`WL-544`) |
| `0027` | موعدُ الانقضاءِ التالي في نتيجةِ الحاصد (‏`WL-545`) |
| `0028` | عضويّةُ `xf_owner` تمنعُ RESUME (‏`WL-551`) |
| `0029` | جلسةٌ حيّةٌ لاعتمادٍ ملغىً تُبقي الحاصدَ `ok=false` (‏`WL-552`) |
| `0030` | حاصدٌ بدورِ `xf_reaper` وبابٍ واحدٍ `fence.reaper_tick` وصحّةٌ من القاعدة (‏`WL-558`) |
| `0031` · `0032` | كاتبُ `fence.control` ثمّ جداولِ `fence` الأخرى يُقرَّرُ بـ`session_user` (‏`WL-560`/`WL-561`) |
| `0033` | عضويّةُ `xf_owner` الصاعدة تمنعُ RESUME (‏`WL-563`) |
| `0034` | الامتيازاتُ المنجرفةُ في `fence` تمنعُ RESUME (‏`WL-564`) |
| `0035` | لا عضويّةَ بينَ `xf_root` و`xf_sovereign` و`xf_owner` (‏`WL-570`) |
| `0036` | سياسةُ `xf_read` تفحصُ الساعةَ لكلِّ صفّ (‏`LIVE-75/RLS-INITPLAN`، `WL-619`) |
| `0037` | لا تخطّيَ صامتاً عبرَ انقضاءِ الإيجار — العبارةُ تسقطُ كلُّها (‏`RLS-SILENT-SKIP`، `WL-622`) |
| `0038` | `xf_guard_end`: ثغرتانِ بعدَ 0037 (‏المؤشّراتُ والبوّابات) (‏`WL-628`) |

### نموذجُ السياجِ وRLS باختصار

- **الثابت (‏رأسُ 0024):** لا أثرَ دائماً لعاملٍ في جداولِ الدولةِ إلا وحالةُ النظامِ RUNNING، وهويّتُه (‏`session_user`)
  اعتمادٌ صادرٌ لهذا الإقلاعِ نشِط، وعهدُه الجاري، وإيجارُه لم ينقضِ، وقائمةُ العمّالِ التي صدرَ بها هي المعتمدة.
- **الحالات:** RUNNING · HALTED · RECOVERY_REQUIRED (‏الابتدائيّة؛ `fence.bootstrap` ثمّ RESUME موقَّع).
- **الأدوار:** `xf_sovereign` (‏يوقّعُ RESUME/RECOVER/ROSTER_SET…) · `xf_root` (‏الجذر: يُصدِرُ الاعتمادَ ويوقِفُ ويقيسُ) ·
  العاملُ بدورِ إقلاعٍ مختومِ الجلسات (‏`fence.seal_sessions`) · `xf_reaper` (‏0030) · `xf_owner` (‏ملكيّةُ الكائنات؛
  العضويّةُ فيه تمنعُ RESUME). **superuser خارجَ السياجِ بالتعريف** (‏كسرُ الزجاج، `T-OWN-04`).
- **RLS:** سياسةُ `xf_read` على العلاقاتِ المحميّة (‏`fence.protected_relations()`) — نافذةٌ لكلِّ صفّ (‏0036)، ورفضُ
  العبارةِ كلِّها عندَ عبورِ الانقضاء (‏0037 `window_breach`)، وحارسُ النهاية (‏0038). التغطيةُ تُقرأُ من
  `fence.coverage_problems()` وتُفحَصُ في CI بعدَ `up`.
- **مسارُ كلِّ اتّصال:** [`config/db-connection-map.yaml`](../config/db-connection-map.yaml) يصنّفُه `FENCED_WRITER` أو
  `DEFAULT_DENY` (‏كتابتُه XF006) أو `BREAK_GLASS`، ويحرسُه `tests/fence/connection-map.test.mjs`. والقدراتُ في
  [`config/fence-effects.yaml`](../config/fence-effects.yaml) (‏`npm run fence:audit`).
- **البقايا المقيسة** (‏superuser، الإلزامُ اختياريٌّ `XUUX_DB_FENCE=required`، لا مُشرِفَ إنتاجيّ، مفاتيحُ ملفّات):
  صفُّ `LIVE-75` في السجلّ. والضماناتُ وحدودُها: [`THREAT_MODEL.md`](THREAT_MODEL.md) §9.

## 4 — الحدودُ والتبعيّات

- **التبعيّاتُ:** `pg` · `yaml` · `ajv` · `pkcs11js` في `dependencies` (‏و`commonmark` لمحلِّلِ الذاكرةِ في `devDependencies`؛ Node 20) (‏`OPS-1/M6`) —
  حضورُ الربطِ ليس دليلَ HSM. وأدواتُ النظام: `pg_dump`/`pg_restore`/`psql` 18 (‏`scripts/lib/pg-tools.mjs` يرفضُ
  عميلاً أقدمَ من الخادم)، وswtpm وSoftHSM وuserns في CI.
- **واجهاتٌ مع الخارج:** GitHub (‏CI وحمايةُ الفرع — `EXT-1`)، مزوِّدو الاستدلال (‏`config/inference-providers.yaml`
  عبرَ بوّابةِ الخروج)، SMTP (‏`LIVE-53`)، Roughtime للوقت (‏`src/time/`) — **وليس مرجعَ حداثةِ حالة**.
- **ما ليس موجوداً:** مرجعُ حداثةٍ إنتاجيّ (‏`EXT-6`/`R3-A-01`)، مُشرِفٌ إنتاجيٌّ للعمّال، نشرٌ إنتاجيّ.

## 5 — النسخُ الاحتياطيُّ والاستعادة

| المسار | ما يجري | المرجع |
| --- | --- | --- |
| `npm run backup -- create <ملف>` | `pg_dump` لمخطّطِ `state` ودفترِ الهجرات (‏جدولٌ مرحليٌّ `__backup_schema_migrations_*`) + بيانٌ مجاورٌ بالبصمةِ وعدِّ الصفوفِ والنسخة | رأسُ `scripts/backup.mjs` |
| `npm run backup -- verify <ملف>` | يتحقّقُ من البيانِ قبلَ الاعتماد | المرجعُ نفسُه |
| `npm run restore -- <ملف> --database <قاعدة> [--force]` | إلى قاعدةٍ نظيفةٍ فقط؛ `--force` يمحو `state` والدفترَ وحدَهما، و**كلُّ الاستعادةِ معاملةٌ واحدةٌ في جلسةِ `psql` و`COMMIT` الانتقالُ الوحيد** (‏`WL-624`)، ويرفضُ كلَّ هدفٍ مُسيَّج (‏`RESTORE_TARGET_FENCED`، `WL-597`) | رأسُ `scripts/restore.mjs` · [`RECOVERY.md`](RECOVERY.md) §13 |
| التمرينُ في CI | `create` ⇐ `verify` ⇐ `restore --force` إلى `state_restore_drill` | `ci.yml` «النسخ الاحتياطي والاستعادة (‏M3.07)» |
| `npm run recovery:drill` | استعادةٌ كاملةٌ إلى بيئةٍ نظيفةٍ بزمنٍ معلَن (‏M10.08) | [`RECOVERY.md`](RECOVERY.md) · [`BACKUP.md`](BACKUP.md) |

**حدودٌ معلَنة:** لا تشفيرَ ولا نقلَ خارجَ الجهازِ ولا WAL/PITR (‏رأسُ `backup.mjs`)؛ والتحقّقُ أعدادٌ لا محتوى
(‏`LIVE-78/CONTENT-INTEGRITY`)، والبصمةُ لا تغطّي البنيةَ والصلاحيّاتِ والبيانُ غيرُ موقَّع (‏`LIVE-78/DIGEST-COVERAGE`)؛
وفجوةُ الضخِّ مع خادمٍ لا يردُّ قرارٌ قائم ([`WL-640-restore-pump-unresponsive-server.md`](decisions/WL-640-restore-pump-unresponsive-server.md)).
والنسخُ تحتَ السياجِ يتطلّبُ HALTED (‏`LIVE-75` البند 8).

## 6 — الاختباراتُ وCI

- **التشغيل:** `npm test` = `test:suite` (‏كلُّ `tests/**` عدا ملفٍّ واحدٍ، `--test-concurrency=1`، مهلةُ 120 ث) ثمّ
  `test:backup-restore` (‏240 ث). و`pretest` يبني النواة. **العددُ في `docs/ROOT_OF_TRUST.md`** يحرسُه `guard:doc-counts` (‏R2).
- **ما يحتاجُ قاعدة:** ما يقرأُ `DATABASE_URL` ويتخطّى بدونِها (‏`skipWithoutDatabase` في `tests/helpers/pg.mjs`) — مقيساً
  بالبحثِ عن `DATABASE_URL`: 49 ملفّاً، أكثرُها في `tests/persistence/` (‏15) و`tests/fence/` (‏11) و`tests/execution/` (‏10)،
  وقليلٌ في `external-review/` `tooling/` `environment/` `root-of-trust/` `scheduling/`. **و`tests/fence` ثقيلٌ** (‏عنقودٌ
  وعمليّاتٌ ونوافذُ زمنيّة).
- **ما لا يحتاجُها:** أكثرُ `tests/tooling/` (‏الحواجزُ والمولِّدات)، و`tests/docs/`، و`tests/core/`، ووحداتُ الدولة؛ ويُشغَّلُ
  ملفٌّ واحدٌ بـ`node --test <الملف>`.
- **المساعدات:** `tests/helpers/` (‏`fence-harness.mjs`، `pg-fault-proxy.mjs`، `live78-restore.mjs`، `tmp-roots.mjs`…)،
  والعيّناتُ في `tests/fixtures/`. وكلُّ جذرٍ مؤقّتٍ يُمحى (‏`guard:test-tmp-hygiene`).
- **CI (‏[`ci.yml`](../.github/workflows/ci.yml)):** وظيفةٌ واحدةٌ «فحص الجودة الكامل» على `ubuntu-latest` مع خدمةِ
  PostgreSQL ومهلةِ 60 دقيقة، على كلِّ طلبٍ وكلِّ دفعٍ إلى `main` و`wl-532-533-integration`. ترتيبُها: حواجزُ الذاكرةِ
  (‏`version` `status-freshness` `project-state` `work-log-ids` `progress`) ⇐ lint/prettier/typecheck/build ⇐ الأسرارُ
  والمفاتيح ⇐ الهجراتُ ذهاباً وإياباً مع فحوصِ 0030–0038 ⇐ تمرينُ النسخِ والاستعادة ⇐ قياساتُ TLS و`LIVE-39` وswtpm
  وSoftHSM وuserns ⇐ `npm test` بمقايسةِ `/tmp` ⇐ الحواجزُ الوحدويّة ⇐ SBOM وسلسلةُ التوريد. وما يقيسُه وما لا يقيسُه:
  [`CURRENT_STATE.md`](CURRENT_STATE.md) §6.
- **مساراتٌ أخرى:** `measure-skip-baseline.yml` ⇐ `publish-skip-baseline.yml` (‏خطُّ أساسِ التخطّي، `OPS-1`)،
  و`auto-measure-skip-baseline.yml`، و`delete-merged-branch.yml`.
- **محلّيّاً:** خطّافُ `pre-push` (‏`scripts/hooks/pre-push`، يُثبَّتُ بـ`npm ci`) يُشغِّلُ الحواجزَ والاختبارات؛ وCI هو الحاكم.

## 7 — الوثائقُ والقرارات

- **الفهرسُ وتصنيفُه:** [`README.md`](README.md) (‏حاليٌّ/مولَّدٌ/تاريخيّ). **نقطةُ الدخول:** [`../AGENTS.md`](../AGENTS.md).
- **ADR:** [`adr/`](adr/) — `0001`…`0008`؛ و`0007` (‏مرساةُ NV في TPM) تصميمٌ بلا تنفيذٍ ينتظرُ المالك، وملاحقُه أ–ز.
- **حزمُ القرار:** [`decisions/`](decisions/) — `RISK-0054`، `LIVE-39` (‏وأدلّتُه)، `LIVE-75-L75-W1`، `WL-509`/`WL-510`/`WL-514`،
  `WL-640` (‏الضخّ).
- **تقاريرُ التشغيلِ المؤرَّخة:** [`ops/`](ops/) — قياساتُ `LIVE-75`/`LIVE-78`/`DOC-26` و`wl640`/`wl642`.
- **المراجعةُ المستقلّة:** [`EXTERNAL_REVIEW_PACK.md`](EXTERNAL_REVIEW_PACK.md) و[`external-review/`](external-review/)
  (‏تقاريرُ خامّةٌ لا تُعدَّل، وأدلّةُ الجولات)، والحكمُ في `config/external-review.yaml` للمجلس.
- **التخطيط:** [`roadmap/`](roadmap/) `01`…`06` و[`../PRODUCT_BUILD_PLAN.md`](../PRODUCT_BUILD_PLAN.md) و[`REMAINING_WORK.md`](REMAINING_WORK.md).

## 8 — المخاطرُ والديونُ ومسارُ الطلب

- **الديون:** الحكمُ في [`roadmap/06-debt-register.md`](roadmap/06-debt-register.md) (‏§4 و§6، ومصفوفةُ §8)، والعرضُ الموحَّدُ
  بالمالكِ الفعليِّ بعدَ التفويض في [`roadmap/UNIFIED_DEBT_REGISTER.md`](roadmap/UNIFIED_DEBT_REGISTER.md) (‏مولَّد).
- **أعلى المخاطرِ المسمّاة:** `RISK-0054 = NO-GO` (‏لا مصدرَ حداثةٍ إنتاجيّ)، وبقايا `LIVE-75` (‏السياج)، و`LIVE-78`
  وفروعُه (‏الاستعادة)، و`LIVE-67`…`LIVE-74` (‏تاريخُ الإيقاف)، و`LIVE-39` (‏الدوامُ أمامَ فقدِ الطاقة).
- **مسارُ الطلب:** فرعٌ من `wl-532-533-integration` ⇐ العملُ ⇐ مُدخلةُ `WL-NNN` وسطرُ «آخر تحديث» و«الملفات المتأثرة» ⇐
  `readiness:report` و`handoff:report` ⇐ `guard:project-state` ⇐ طلبٌ إلى فرعِ التكامل ⇐ CI ⇐ مراجعةٌ ودمج؛ وفرعُ
  التكاملِ لا يبلغُ `main` إلا بقرارِ المالك. التفصيلُ الملزِم: [`../AGENTS.md`](../AGENTS.md) §2–§3.
