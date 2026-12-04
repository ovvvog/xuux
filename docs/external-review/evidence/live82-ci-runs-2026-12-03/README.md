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

## السلسلةُ الثانية

بدأَت بالتشغيلِ 47234648673 (‏إطلاقٌ يدويٌّ على `ccf5e0f9`) — تُسجَّلُ في `streak-2/` حينَ تكتمل.
