# حزمة تغيير `DOC-20`: حقول السرد في `version.json`

**الحالة:** حزمة جاهزة **لم تُطبَّق**. أمر التكليف (§5) يحظر على المنفِّذ تعديل `version.json`، والصفّ يشترط إذناً صريحاً من المالك. لذلك يبقى `DOC-20` مفتوحاً.

## المشكلة (مقيسة في 2026-12-02)

الحقلان `stage` و`completion.gate` لقطة من `WL-358` (2026-10-09، `main@0fbd5ef3`)، وقد تجاوزها الواقع:

- تقول اللقطة إن العقد فيه «58 نتيجة: 35 `closed` · 23 `open`». أما `config/external-review.yaml` الآن ففيه 61 نتيجة بحالة: 42 `closed` و19 `open` (عُدّت بـ`status: closed|open`).
- أي لقطة رقمية في هذا الحقل ستتجمّد من جديد.

أما الحقول الرقمية فصحيحة ويحرسها الحاجز: `version`، و`percent` (96)، و`last_entry` (`WL-092`، آخر مُدخلة غيّرت العدّاد في §2.9.1). يتحقّق منها `guard:progress` و`guard:version`، ولا تمسّها هذه الحزمة.

## التغيير

الملف: `docs/proposals/DOC-20-version-json.patch`، وهو diff موحَّد بسطرين.

- **`stage`:** يتحوّل إلى إحالة لا تنسخ أرقاماً. يشير إلى `guard:progress` و`config/external-review.yaml` و`docs/CURRENT_STATE.md` وسجل الأعمال. ويُبقي المنع الصريح: لا `G11`، ولا إطلاق، ولا `100%`، ولا اعتماد نهائي. ويضيف أن `RISK-0054` يحكم النشر الإنتاجي.
- **`completion.gate`:** إحالة إلى `guard:doc-counts` ووثيقتي البوّابات، بلا عدد.

## التحقّق

جرى على شجرة عمل مؤقّتة من `1a56606e` بعد `git apply`. لم يُعدَّل `version.json` في المستودع.

| الفحص | النتيجة |
|---|---|
| `npm run guard:progress` | «العدّاد والنسبة واللوحة والـ`last_entry` متّسقة» |
| `npm run guard:version` | مفتوح |
| `npm run guard:readiness` | ناجح |
| `prettier --check version.json` | ناجح |
| `tests/tooling/progress-guard.test.mjs` و`tests/tooling/guard-readiness.test.mjs` و`tests/readiness/report.test.mjs` | 53/53 |

## خطوات التطبيق بعد إذن المالك

1. `git apply docs/proposals/DOC-20-version-json.patch`.
2. أضف مُدخلة `WL-NNN` في سجل الأعمال تسمّي `version.json`. يطلبها `guard:project-state` لكل ملف يتغيّر.
3. أغلق `DOC-20` في `docs/roadmap/06-debt-register.md`، وأخرجه من §8 (بعد ذلك C = 11).
4. أعد توليد السجل الموحَّد: `node scripts/gen-unified-register.mjs --write`.
5. شغّل `npm run validate`.
