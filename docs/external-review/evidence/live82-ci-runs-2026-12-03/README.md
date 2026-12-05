# سجلُّ تشغيلاتِ `LIVE-82` على `wl-532-533-integration` (‏2026-12-03/04)

**المعيارُ الأصليّ (‏§4.6، `WL-671`):** عشرُ تشغيلاتٍ خضراءَ **متتاليةٍ** على CI بعدَ الدمج، وفي كلٍّ منها: (‏١) `backup-restore` بهامشٍ ≥ 25% تحتَ مهلتِه دونَ رفعِها؛ (‏٢) ضابطُ SUP-06 يصنعُ نافذتَه بشرطٍ مقيس. بدأَ العدُّ بعدَ دمجِ #683 و#684 و#685 بتفويضِ المالك (‏2026-12-03 22:40 +03).

**طريقةُ القياس (‏`record-run.mjs`):** النتيجةُ والرأسُ من GitHub؛ زمنُ `backup-restore.test.mjs` من ملخّصِ استدعائِه المستقلّ (‏`test:backup-restore`، `--test-timeout=240000`، 26 اختباراً)؛ والملفّاتُ الأربعةُ المقسومةُ (‏في `test:suite`) بمجموعِ أزمنةِ اختباراتِها مطابَقةً بعناوينِها من المصدرِ على الرأس (‏القوالبُ المولَّدةُ في حلقاتٍ تُطابَقُ نمطاً)، ويُشترَطُ 62/62 ومجموعُ كلِّ ملفٍّ ≤ 90 ث (‏25% تحتَ 120)؛ وSUP-06 باختبارَيه في `tests/fence/l75-worker-send.test.mjs` اللذَين يؤكّدانِ `reparented=true reaped=true connected=true`. **حدٌّ معلَن:** مجموعُ أزمنةِ الاختباراتِ لا يشملُ تحميلَ الملفّ. التشغيلاتُ تتابعيّةٌ (‏مجموعةُ التزامن `ci-${ref}` تُلغي المتداخل)، والإطلاقُ بـ`gh workflow run ci.yml --ref wl-532-533-integration` بعدَ اكتمالِ السابق.

## السلسلةُ الأولى — انقطعَت عندَ 5

| # | التشغيل | الحدث | الرأس | النتيجة | `backup-restore.test.mjs` | الأربعةُ المقسومة (‏اختبارات/مجموعُ الزمن) | العائلة | SUP-06 | الحكم |
|---|---|---|---|---|---|---|---|---|---|
| 1 | [47198222606](https://github.com/ovvvog/xuux/actions/runs/47198222606) | push | `ccf5e0f9` | success | 56.6 ث / 240 (‏هامش 76.4%) | backup-staging 22/44.2 ث · restore-fence-guard 10/19 ث · backup-content-digest 18/26.8 ث · backup-digest-coverage 12/30.5 ث | 62/62 | ✓✓ | أخضر |
| 2 | [47205602470](https://github.com/ovvvog/xuux/actions/runs/47205602470) | workflow_dispatch | `ccf5e0f9` | success | 81 ث / 240 (‏هامش 66.3%) | backup-staging 22/68 ث · restore-fence-guard 10/27 ث · backup-content-digest 18/41.4 ث · backup-digest-coverage 12/48.3 ث | 62/62 | ✓✓ | أخضر |
| 3 | [47215649501](https://github.com/ovvvog/xuux/actions/runs/47215649501) | workflow_dispatch | `ccf5e0f9` | success | 66.7 ث / 240 (‏هامش 72.2%) | backup-staging 22/55.1 ث · restore-fence-guard 10/21.6 ث · backup-content-digest 18/33.6 ث · backup-digest-coverage 12/39.4 ث | 62/62 | ✓✓ | أخضر |
| 4 | [47225021792](https://github.com/ovvvog/xuux/actions/runs/47225021792) | workflow_dispatch | `ccf5e0f9` | success | 64.6 ث / 240 (‏هامش 73.1%) | backup-staging 22/52.6 ث · restore-fence-guard 10/21.9 ث · backup-content-digest 18/32.8 ث · backup-digest-coverage 12/38.3 ث | 62/62 | ✓✓ | أخضر |
| 5 | [47232145549](https://github.com/ovvvog/xuux/actions/runs/47232145549) | workflow_dispatch | `ccf5e0f9` | failure | 1.1 ث / 240 (‏هامش 99.5%) | backup-staging 0/0 ث · restore-fence-guard 0/0 ث · backup-content-digest 0/0 ث · backup-digest-coverage 0/0 ث | 0/62 | ✗ | أحمر |

- التشغيلُ 1 هو دفعُ دمجِ #685 (‏`ccf5e0f9`)؛ و2–5 إطلاقٌ يدويٌّ على الرأسِ نفسِه.
- **التشغيلُ 5 أحمر** في خطوةِ محاكي TPM قبلَ الاختباراتِ الرئيسة (‏فقياساتُ `backup-restore` في صفِّه لم تقع، والرقمُ 1.1 ث ملخّصُ خطوةٍ أخرى — لا يُعتدُّ به): `SIM_NO_FREE_PORTS` في `swtpm-nv-pinned-binding` B3. **السببُ مقيسٌ ومعادُ الإنتاجِ على النواة** في `WL-676`؛ لم يُعَدْ تشغيلُه لاستكمالِ العدّ. **العدُّ يبدأُ من الصفر.**
- تشغيلانِ قبلَ #685 لا يُعدّان: 47187840970 (‏`7d17968e`، أُلغيَ بالتزامن) و47188699691 (‏`b5a10c4c`، أخضر).

## السلسلةُ الثانية — انقطعَت عندَ 1 (‏إلغاءٌ بالمهلة، ليس أخضر)

| # | التشغيل | الحدث | الرأس | النتيجة | الحكم |
|---|---|---|---|---|---|
| 1 | [47234648673](https://github.com/ovvvog/xuux/actions/runs/47234648673) | workflow_dispatch | `ccf5e0f9` | cancelled — «The job has exceeded the maximum execution time of 1h0m0s» | **ليس أخضر** |

- السجلُّ في `streak-2/run-1-47234648673.json` (‏`green=false`). رقمُ `backup-restore` فيه (‏0.9 ث) ملخّصُ خطوةٍ أخرى، لأنّ الاستدعاءَ المستقلَّ لم يقع — لا يُعتدُّ به.
- **ما قيسَ:**
  - (‏أ) خطوةُ الاختباراتِ بدأَت 00:22:44 وبلغَت `ok 2967 - M18` في `tests/tooling/guard-retention.test.mjs` عندَ 00:59:44، أي بعدَ 37 د. في التشغيلِ 4 من السلسلةِ الأولى بلغَتها بعدَ 36 د، وبقيَ للخطوةِ كلِّها دقيقتان. فالوتيرةُ عادية (‏وسيطُ نسبةِ أزمنةِ الاختباراتِ المشتركةِ 1.02).
  - (‏ب) بعدَها لا سطرَ في السجلّ حتّى نهايةِ الوظيفةِ عندَ 01:20:09، أي بعدَ 65 د من بدئِها و5 د بعدَ سقفِ الستّين.
  - (‏ج) لم يُطبَع سطرُ الإلغاء، وواجهةُ الخطواتِ تُظهرُ خطوةَ «الاختبارات» بلا `completed_at`، وكلَّ خطواتِ ما بعدَها — ومنها `Post` و`Stop containers` و`Complete job` — بلا نتيجة. هذا خلافُ التشغيلاتِ المكتملة، التي تُنهي هذه الخطواتِ كلَّها.
- **فرضيّةُ التعلّقِ في الاختبارِ مدحوضةٌ بالقياس:** M19 متزامنٌ ويستدعي `execFileSync` بلا `timeout`، فبدا أوّلاً أنّه قد يحجبُ المهلة. لكنّ `probe-file-timeout.sh` يُثبتُ أنّ `--test-timeout` تُطبِّقُها العمليةُ الأمُّ على الملفِّ كلِّه، فيُقتَلُ ملفٌّ معلَّقٌ بهذا الشكلِ بعدَ مهلتِه برسوبٍ مُسمًّى (‏`testTimeoutFailure`، 2 ث من 2 ث). فلو تعلّقَ M19 لظهرَ رسوبٌ مُسمًّى خلالَ 120 ث لا صمتٌ عشرين دقيقة. وتكرارُ الملفِّ محلّياً 15 مرّةً أعطى 15 نجاحاً (‏7–8 ث لكلٍّ) بلا تعلّق.
- **الاستنتاج (‏استدلالٌ لا إعادةُ إنتاج):** توقّفَ المُشغِّلُ نفسُه عن الاستجابة، فلم يُبلِّغ ولم يُنفِّذ الإلغاءَ ولا خطواتِ التنظيف حتّى أُسقِطَت الوظيفة. لا عيبَ في الكودِ يُصلَح، فلم يُغيَّر كودٌ ولا مهلة. **ومع ذلك لا يُعدُّ التشغيلُ أخضر ولا يُستثنى من العدّ** — المعيارُ «عشرٌ خضراءُ متتالية»، وتصنيفُ أسبابِ الإلغاءِ لاستثنائِها قرارٌ للمالك لا للمنفِّذ.
- **ملاحظة:** التعديلُ الذي جرّبتُه (‏سقفٌ على `execFileSync` في ملفِّ الاختبار) سُحِبَ قبلَ الإيداع، لأنّ مسوِّغَه — «المهلةُ لا تنطلق» — ثبتَ خطؤه بالمِسبار.

### تصحيحُ `WL-679` لتشخيصِ `WL-677` (‏التشغيل 47234648673)

**ما كانَ مكتوباً في (‏ج) أعلاه خطأٌ في القياس، ويُصحَّحُ هنا بنصِّ الواجهةِ كما تُقرأُ في 2026-12-04:**

- **الخطوات** — المصدر: `streak-2-diagnosis/run-47234648673-jobs-2026-12-04.json`:
  - خطوةُ «الاختبارات» **اكتملَت بنجاح**: 00:22:44 → 01:01:47 (‏39.1 د).
  - ثمّ اكتملَت كلُّ خطواتِ الحراسِ وخطواتُ `Post` و`Stop containers` بنجاحٍ حتّى 01:02:15.
  - **خطوةٌ واحدةٌ فقط بقيَت `in_progress`:** `Complete job` (‏#175)، من 01:02:15 حتّى أنهى GitHub الوظيفةَ عندَ 01:20:09 بإشعارِ «exceeded the maximum execution time of 1h0m0s».
  - فعملُ الوظيفةِ كلُّه انتهى عندَ 01:02:15، بعدَ 47.1 د من بدئِها، أي **قبلَ** السقفِ بنحوِ 13 د.
- **الأثر:**
  - القطعُ الأثريّةُ رُفِعَت عندَ 01:01:49–50.
  - ملخّصُ `ci-tests-tap`: ‏4066 اختباراً، منها 3867 ناجحاً، **0 راسباً**، و0 ملغى، و199 تخطّياً. والمصدرُ `streak-2-diagnosis/run-47234648673-ci-tests-tap-summary.txt`.
  - ومجموعةُ عناوينِ التخطّي (‏202) مطابقةٌ لمجموعتِها في التشغيلِ الأخضر 47294893968 (‏البصمةُ نفسُها، `streak-2-diagnosis/skip-set-comparison.txt`).
  - `backup-restore` ‏26/26 في 68.6 ث. فقولُ `WL-677` «الاستدعاءُ المستقلُّ لم يقع» خطأٌ أيضاً: وقعَ ونجح. ورقمُ 0.9 ث في `streak-2/run-1-47234648673.json` قرأَه `record-run.mjs` من السجلِّ المبتور، فلا يُعتدُّ به، ولم يُعدَّل الملفُّ حفظاً للسجلِّ كما سُجِّل.
- **السجلّ:** ينقطعُ عندَ 00:59:44 حتّى في السجلِّ الكاملِ عبرَ الواجهة (‏23431 سطراً). فالمقطعُ الأخيرُ لم يُرفَع، وهذا ما أوهمَ في `WL-677` بأنّ الاختباراتِ توقّفَت.
- **خطُّ الأساس (‏إلغاءٌ عاديٌّ بالسقف):** المصدرُ `streak-2-diagnosis/baseline-timeout-cancellations.json`. في أربعِ محاولاتٍ أُلغيَت بسقفِ 45 د القديم (‏46124342230 م1؛ 46143818328 م1–م3):
  - انتهَت الوظيفةُ عندَ السقفِ + نحوِ 20 ث؛
  - وخطوةُ الاختباراتِ `cancelled` ولها `completed_at`؛
  - و`Complete job` ‏`success`.
  - أمّا هنا فلم يكنْ شيءٌ يُلغى؛ الذي علِقَ هو إنهاءُ المُشغِّلِ المستضاف.
- **التكرار:** من 110 محاولاتِ وظيفةٍ على المستودع (‏2026-12-01 → 2026-12-04T11:00Z، `streak-2-diagnosis/complete-job-frequency.txt`) لم تعلقْ `Complete job` إلّا في هذه.
  - و46652582248 حالةٌ أخرى: إلغاءُ تزامنٍ قبلَ البدء.
- **الحكمُ المصحَّح:**
  - العيبُ في مرحلةِ إنهاءِ الوظيفةِ لدى مُشغِّلِ GitHub المستضاف، لا في كودِ المستودعِ ولا في اختبار.
  - لا يُعادُ إنتاجُه من المستودع، ولا يُصلَحُ منه، فلا `WL` إصلاح.
  - **سقفُ 60 د لا يُرفَع:** رفعُه ما كانَ لينفع، إذ الوظيفةُ علِقَت 18 د بعدَ انتهاءِ عملِها، ولا سببَ مثبَتاً لرفعِه.
- **العدّ لا يتغيّر:** التشغيلُ **ليس أخضرَ ولا يُستثنى** بقرارِ المالكِ (‏2026-12-04): «عدمُ استثناءِ إلغاءاتِ المشغّلِ من معيارِ العدّ».
- **ما يبقى صحيحاً من `WL-677`:**
  - مِسبارُ `probe-file-timeout.sh`: ‏`--test-timeout` تقتلُ ملفّاً معلَّقاً في 2 ث.
  - ودحضُ فرضيّةِ تعلّقِ M19.
  - وسحبُ تعديلِ `execFileSync`.

## السلسلةُ الثالثة — **عشرٌ خضراءُ متتالية** (‏اكتملَ المعيارُ العدديّ)

| # | التشغيل | الحدث | الرأس | النتيجة | `backup-restore.test.mjs` | الأربعةُ المقسومة (‏اختبارات/مجموعُ الزمن) | العائلة | SUP-06 | الحكم |
|---|---|---|---|---|---|---|---|---|---|
| 1 | [47244254230](https://github.com/ovvvog/xuux/actions/runs/47244254230) | workflow_dispatch | `ccf5e0f9` | success | 73.7 ث / 240 (‏هامش 69.3%) | backup-staging 22/53.1 ث · restore-fence-guard 10/22.4 ث · backup-content-digest 18/33.4 ث · backup-digest-coverage 12/38.7 ث | 62/62 | ✓✓ | أخضر |
| 2 | [47250827085](https://github.com/ovvvog/xuux/actions/runs/47250827085) | workflow_dispatch | `ccf5e0f9` | success | 82.5 ث / 240 (‏هامش 65.6%) | backup-staging 22/68.4 ث · restore-fence-guard 10/27.9 ث · backup-content-digest 18/41.3 ث · backup-digest-coverage 12/48.7 ث | 62/62 | ✓✓ | أخضر |
| 3 | [47257949339](https://github.com/ovvvog/xuux/actions/runs/47257949339) | workflow_dispatch | `ccf5e0f9` | success | 62.3 ث / 240 (‏هامش 74%) | backup-staging 22/45.3 ث · restore-fence-guard 10/18.3 ث · backup-content-digest 18/27.4 ث · backup-digest-coverage 12/32 ث | 62/62 | ✓✓ | أخضر |
| 4 | [47262910936](https://github.com/ovvvog/xuux/actions/runs/47262910936) | workflow_dispatch | `ccf5e0f9` | success | 66.8 ث / 240 (‏هامش 72.2%) | backup-staging 22/54.8 ث · restore-fence-guard 10/25.4 ث · backup-content-digest 18/32.5 ث · backup-digest-coverage 12/39.7 ث | 62/62 | ✓✓ | أخضر |
| 5 | [47268785306](https://github.com/ovvvog/xuux/actions/runs/47268785306) | workflow_dispatch | `ccf5e0f9` | success | 73 ث / 240 (‏هامش 69.6%) | backup-staging 22/52.5 ث · restore-fence-guard 10/23.3 ث · backup-content-digest 18/32.5 ث · backup-digest-coverage 12/39.3 ث | 62/62 | ✓✓ | أخضر |
| 6 | [47274578801](https://github.com/ovvvog/xuux/actions/runs/47274578801) | workflow_dispatch | `ccf5e0f9` | success | 41.8 ث / 240 (‏هامش 82.6%) | backup-staging 22/34.5 ث · restore-fence-guard 10/13.7 ث · backup-content-digest 18/21.8 ث · backup-digest-coverage 12/25.2 ث | 62/62 | ✓✓ | أخضر |
| 7 | [47279136369](https://github.com/ovvvog/xuux/actions/runs/47279136369) | workflow_dispatch | `ccf5e0f9` | success | 55.1 ث / 240 (‏هامش 77%) | backup-staging 22/44.5 ث · restore-fence-guard 10/18.7 ث · backup-content-digest 18/28 ث · backup-digest-coverage 12/32.4 ث | 62/62 | ✓✓ | أخضر |
| 8 | [47284317106](https://github.com/ovvvog/xuux/actions/runs/47284317106) | workflow_dispatch | `ccf5e0f9` | success | 60.3 ث / 240 (‏هامش 74.9%) | backup-staging 22/49 ث · restore-fence-guard 10/19.1 ث · backup-content-digest 18/29.4 ث · backup-digest-coverage 12/34 ث | 62/62 | ✓✓ | أخضر |
| 9 | [47289864967](https://github.com/ovvvog/xuux/actions/runs/47289864967) | workflow_dispatch | `ccf5e0f9` | success | 41.5 ث / 240 (‏هامش 82.7%) | backup-staging 22/34 ث · restore-fence-guard 10/13.4 ث · backup-content-digest 18/21.9 ث · backup-digest-coverage 12/24.9 ث | 62/62 | ✓✓ | أخضر |
| 10 | [47294893968](https://github.com/ovvvog/xuux/actions/runs/47294893968) | workflow_dispatch | `ccf5e0f9` | success | 80.9 ث / 240 (‏هامش 66.3%) | backup-staging 22/66.5 ث · restore-fence-guard 10/26.8 ث · backup-content-digest 18/40.4 ث · backup-digest-coverage 12/47.5 ث | 62/62 | ✓✓ | أخضر |



- العشرُ كلُّها `workflow_dispatch` على `ccf5e0f9`، وهو رأسُ فرعِ التكاملِ طوالَ العدّ. لم يقعْ على الفرعِ تشغيلٌ آخرُ بينَ 01:31 و09:03 (‏UTC، 2026-12-04)، ولم يُعَدْ أيُّ تشغيل. الحدودُ (‏120/240 ث، وسقفُ الوظيفةِ 60 د) والاختباراتُ والتخطّياتُ كما هي.
- **المعيار (‏١):** أبطأُ `backup-restore` بلغَ 82.5 ث من 240، أي بهامشٍ أدناهُ 65.6% (‏الشرطُ ≥ 25%). وأكبرُ مجموعٍ في الملفّاتِ الأربعةِ المقسومة 68.4 ث من 90، والعائلةُ 62/62 في كلِّ تشغيل.
- **المعيار (‏٢):** اختبارا SUP-06 ‏`ok` بلا تخطٍّ في العشرِ كلِّها.
- **زمنُ الوظيفة (‏ملاحظةُ خطر):** 36.4–55.8 د، والوسيطُ 44.2 د. التشغيلُ 2 بلغَ 55.8 د من سقفِ 60، فهامشُ السقفِ في أبطأِ مُشغِّلٍ نحوُ 7%. هذا خارجَ معيارِ `LIVE-82`، لكنّه خطرُ إلغاءٍ قائمٌ مُعلَن.
- **حدٌّ مُعلَن:** الرأسُ المقيسُ `ccf5e0f9` لا يحوي إصلاحَي #686 (‏`WL-675`) و#687 (‏`WL-676`)، فالعشرُ تقيسُ الشجرةَ المدموجةَ كما هي لا تلك الإصلاحات.

## السلسلةُ الرابعة — عشرٌ خضراءُ متتاليةٌ على الرأسِ النهائيّ `8fd7a000` (‏`WL-680`، دليلٌ إضافيٌّ لا بديل)

| # | التشغيل | الحدث | الرأس | النتيجة | `backup-restore.test.mjs` | الأربعةُ المقسومة (‏اختبارات/مجموعُ الزمن) | العائلة | SUP-06 | الحكم |
|---|---|---|---|---|---|---|---|---|---|
| 1 | [47334867236](https://github.com/ovvvog/xuux/actions/runs/47334867236) | push | `8fd7a000` | success | 54.2 ث / 240 (‏هامش 77.4%) | backup-staging 22/44.9 ث · restore-fence-guard 10/19.5 ث · backup-content-digest 18/27.3 ث · backup-digest-coverage 12/33 ث | 62/62 | ✓✓ | أخضر |
| 2 | [47341340931](https://github.com/ovvvog/xuux/actions/runs/47341340931) | workflow_dispatch | `8fd7a000` | success | 79.5 ث / 240 (‏هامش 66.9%) | backup-staging 22/65.2 ث · restore-fence-guard 10/26.8 ث · backup-content-digest 18/39.7 ث · backup-digest-coverage 12/46.7 ث | 62/62 | ✓✓ | أخضر |
| 3 | [47350372849](https://github.com/ovvvog/xuux/actions/runs/47350372849) | workflow_dispatch | `8fd7a000` | success | 82.6 ث / 240 (‏هامش 65.6%) | backup-staging 22/66.6 ث · restore-fence-guard 10/27.7 ث · backup-content-digest 18/40.4 ث · backup-digest-coverage 12/47.5 ث | 62/62 | ✓✓ | أخضر |
| 4 | [47360211976](https://github.com/ovvvog/xuux/actions/runs/47360211976) | workflow_dispatch | `8fd7a000` | success | 51.3 ث / 240 (‏هامش 78.6%) | backup-staging 22/43.6 ث · restore-fence-guard 10/18.1 ث · backup-content-digest 18/27 ث · backup-digest-coverage 12/32.3 ث | 62/62 | ✓✓ | أخضر |
| 5 | [47367417095](https://github.com/ovvvog/xuux/actions/runs/47367417095) | workflow_dispatch | `8fd7a000` | success | 79.8 ث / 240 (‏هامش 66.8%) | backup-staging 22/67.8 ث · restore-fence-guard 10/26.7 ث · backup-content-digest 18/41.5 ث · backup-digest-coverage 12/48.4 ث | 62/62 | ✓✓ | أخضر |
| 6 | [47377834906](https://github.com/ovvvog/xuux/actions/runs/47377834906) | workflow_dispatch | `8fd7a000` | success | 42.1 ث / 240 (‏هامش 82.5%) | backup-staging 22/33.6 ث · restore-fence-guard 10/13.5 ث · backup-content-digest 18/21.4 ث · backup-digest-coverage 12/24.7 ث | 62/62 | ✓✓ | أخضر |
| 7 | [47384706965](https://github.com/ovvvog/xuux/actions/runs/47384706965) | workflow_dispatch | `8fd7a000` | success | 83.2 ث / 240 (‏هامش 65.3%) | backup-staging 22/65.5 ث · restore-fence-guard 10/27.9 ث · backup-content-digest 18/39.9 ث · backup-digest-coverage 12/46.7 ث | 62/62 | ✓✓ | أخضر |
| 8 | [47394641921](https://github.com/ovvvog/xuux/actions/runs/47394641921) | workflow_dispatch | `8fd7a000` | success | 51.3 ث / 240 (‏هامش 78.6%) | backup-staging 22/42.4 ث · restore-fence-guard 10/17.4 ث · backup-content-digest 18/26.4 ث · backup-digest-coverage 12/30.7 ث | 62/62 | ✓✓ | أخضر |
| 9 | [47401474727](https://github.com/ovvvog/xuux/actions/runs/47401474727) | workflow_dispatch | `8fd7a000` | success | 57.5 ث / 240 (‏هامش 76%) | backup-staging 22/41.9 ث · restore-fence-guard 10/18.6 ث · backup-content-digest 18/26.1 ث · backup-digest-coverage 12/30.5 ث | 62/62 | ✓✓ | أخضر |
| 10 | [47408581934](https://github.com/ovvvog/xuux/actions/runs/47408581934) | workflow_dispatch | `8fd7a000` | success | 59.7 ث / 240 (‏هامش 75.1%) | backup-staging 22/47.9 ث · restore-fence-guard 10/20 ث · backup-content-digest 18/29.9 ث · backup-digest-coverage 12/33.5 ث | 62/62 | ✓✓ | أخضر |

- الرأسُ `8fd7a000` هو رأسُ فرعِ التكاملِ بعدَ دمجِ #686 (‏`5156523a`) ثمّ #687 (‏`8cf3b970`) ثمّ #688 (‏`8fd7a000`)، فيحوي `WL-675` و`WL-676`. الأوّلُ `push` الدمج، والتسعةُ `workflow_dispatch`، وكلُّها المحاولةُ 1 بلا إعادة. لا تشغيلَ آخرَ على الفرعِ بينَ 12:30 و20:10 (‏UTC، 2026-12-04)، فلا إلغاءَ ولا رسوبَ مستثنى.
- أبطأُ `backup-restore` ‏83.2 ث من 240 (‏هامش 65.3%)، وأكبرُ مجموعٍ في الأربعةِ 67.8 ث، والعائلةُ 62/62 وSUP-06 ✓✓ في العشر.
- زمنُ وظيفةِ «فحص الجودة الكامل» 36.6–55.5 د من سقفِ 60 (‏لم يُرفَع).
- **قيدٌ صريح:** معيارُ إغلاقِ `LIVE-82` مستوفى بالسلسلةِ الثالثةِ على `ccf5e0f9`، وذلك الرأسُ **لا يحوي** `WL-675` ولا `WL-676`؛ فلا يُدَّعى أنّهما اجتازا تلك السلسلة. هذه السلسلةُ الرابعةُ قياسٌ منفصلٌ على شجرةٍ تحويهما.

**تحقّقُ التشغيلِ 1 من قطعِه الأثريّة (‏`WL-679`):**

- **`WL-675`:** اختبارُ «مهمّةٌ مؤجَّلةٌ لا تُترَك» ‏`ok`، بلا تخطّ.
- **`WL-676`:** اختباراتُه الأربعةُ `ok` في `test:suite` وفي خطوةِ المحاكي معاً.
- **اختباراتُ `pwsh`** في خطوةِ المحاكي `ok`، بلا تخطّ.
- **مجموعةُ التخطّي في `test:suite`:** 202 عنواناً، مطابقةٌ حرفاً لـ47294893968. والمجموعُ 4071 اختباراً (‏+5 هي اختباراتُ الإصلاحين)، 0 رسوب.
- **خطوةُ المحاكي:** 393 اختباراً، 0 رسوب، وتخطّيانِ فقط هما مسارُ القناةِ الحيُّ المحلّيُّ (‏`XUUX_CHANNEL_POC=1`).
- **الحدود:** الفرقُ `ccf5e0f9..8fd7a000` لا يمسُّ `package.json` ولا `.github/`، فالمهلُ 120/240 ث والسقفُ 60 د كما هي.
