# WL-668 — طلبُ إذنِ المالكِ: ربطُ بابِ الإنتاجِ في `scripts/production-entry.mjs` (‏`LIVE-79`)

> **الحالة:** ⏳ **ينتظرُ قرارَ المالك. لم يُطبَّقِ الفرقُ ولم يُضَفْ أيُّ استثناءٍ إلى الحارس.**
> المنفِّذُ لا يمنحُ نفسَه الإذن (‏`AGENTS.md` وحارسُ `WL-429` في `tests/sim/tpm-ceremony-guard.test.mjs`).
> وأيُّ تعديلٍ على الفرقِ أو على الملفّاتِ الثلاثةِ بعدَ الإذنِ يُبطِلُه ويحتاجُ إذناً جديداً.

## ما يُطلَبُ الإذنُ به

الفرقُ الكاملُ في [`WL-668-production-entry-door.patch`](WL-668-production-entry-door.patch) — 15 سطراً
مُضافاً إلى `scripts/production-entry.mjs`، لا حذف:

1. استيرادُ `openProductionDoor` من `src/door/production-door.mjs`.
2. بعدَ نجاحِ `createProductionSystem`: `door = await openProductionDoor({ system, env })`. وإن رفعَ
   البابُ خطأً يُغلَقُ النظامُ ثمّ يُرفَعُ الخطأُ (‏فشلٌ مغلق — لا نظامٌ قائمٌ بلا بابٍ يُظَنُّ مفتوحاً).
3. سطرُ سجلٍّ: `Door: closed (XUUX_PRODUCTION_DOOR unset)` أو أصلُ البابِ.
4. عندَ `SIGTERM`/`SIGINT`: `await door?.close()` قبلَ `system.close()`.

## البصماتُ الدقيقة (‏`git hash-object`)

يُضافُ الإذنُ — إن صدرَ — خريطةً مسمّاةً `WL668_OWNER_AUTHORIZED` بهذه الثلاثةِ حرفيّاً:

| الملف | البصمةُ الحاليّة (‏قاعدةُ الفرع) | البصمةُ المطلوبُ إذنُها |
| --- | --- | --- |
| `scripts/production-entry.mjs` | `231273ea73fc5f41b883989ab8b66830f7d4e204` | `943a98e083ce6c97f5051870d94d5ee132da6d53` |
| `src/door/production-door.mjs` | (‏جديد — خارجَ النطاقِ قبلَ الربط) | `bb5202b209fe737b9de55359f03a1f9feeebe642` |
| `src/persistence/db.mjs` | بلا تغيير — `8e543cb45b852da91ea84d4c59cc6682f4d52f94` | `8e543cb45b852da91ea84d4c59cc6682f4d52f94` |

**لماذا `db.mjs` وهو لا يتغيّر؟** الحارسُ يحمي إغلاقَ استيرادِ `production-entry.mjs` ويقارنُه بالقاعدةِ
`8b9fca7a`. والبابُ يستوردُ `createPool` (‏مصدرُ المشاهدِ المُعلَن `XUUX_DOOR_REPOSITORIES=postgres`)، فيدخلُ
`db.mjs` الإغلاقَ — وقد تغيَّرَ منذُ `8b9fca7a` في `WL-532` (‏`755cf58c`، `d26efcf2`: سياجُ القاعدة). فهو
ليس تعديلاً جديداً بل **دخولُ ملفٍّ قائمٍ في النطاقِ المحميّ**. هذا مقيسٌ: تطبيقُ الفرقِ على شجرةِ الفرعِ
وتشغيلُ الحارسِ أعطى بالضبط: `scripts/production-entry.mjs, src/door/production-door.mjs, src/persistence/db.mjs`.

## الأثرُ على النطاقِ المحميِّ (‏يجبُ أن يعرفَه المالكُ قبلَ القرار)

بعدَ الربطِ يتّسعُ إغلاقُ الإقلاعِ ليشملَ `src/door/` ومعظمَ `src/api/` و`src/transport/` و`src/observability/`
وجزءاً من `src/persistence/` وما تستوردُه. **كلُّ تعديلٍ مستقبليٍّ على أيِّ ملفٍّ منها يحتاجُ إذنَ المالكِ
بالبصمة.** هذا ثمنٌ حقيقيٌّ: الواجهةُ والنقلُ يصيرانِ «نطاقَ إقلاع».

قياسُ البلوغِ (‏`node scripts/measure-runtime-reach.mjs scripts/production-entry.mjs scripts/worker.mjs scripts/fence-sovereign-reaper.mjs`)
قبلَ الفرقِ وبعدَه على الشجرةِ نفسِها:

| الوحدة | قبل | بعد |
| --- | --- | --- |
| `api` | 0/6 | 5/6 |
| `transport` | 0/7 | 7/7 |
| `observability` | 0/3 | 3/3 |
| `judiciary` | 0/5 | 5/5 |
| `door` | 0/1 | 1/1 |

(‏بلوغُ `judiciary` وغيرِها يأتي من `createPostgresRepositories` الذي يُركِّبُ مستودعاتِ المشاهدِ كلَّها.)

## ما لا يفعلُه الإذنُ حتى لو صدر

- **لا يُقلِعُ `production-entry.mjs`:** `SUPPORTED_FRESHNESS_BACKENDS` فارغة، فيخرجُ برمزِ 1 قبلَ
  `createProductionSystem` — وذاك قرارُ `R3-A-01`/`EXT-6` للمالك ولا يمسُّه هذا الطلب. فمعيارُ `LIVE-79`
  («اختبارٌ يُقلِعُ نقطةَ الدخولِ الإنتاجيّةَ **نفسَها**») يبقى محجوباً بالقرارَين معاً.
- **لا يفتحُ باباً بالافتراض:** بلا `XUUX_PRODUCTION_DOOR=mutual-tls` يبقى السلوكُ حرفيّاً كما هو.
- **لا يُصلِحُ مشاهدَ الديوان:** `src/production/sovereign-console.mjs` يُركِّبُ `RoyalConsole` ببوابةٍ `null`
  فتُرَدُّ مشاهدُه `CONSOLE_GATEWAY_REQUIRED`. القراءةُ عبرَ البابِ تمرُّ بالبوابةِ مباشرةً وتعمل (‏مقيس)،
  وإصلاحُ الديوانِ فرقٌ محميٌّ منفصلٌ لم يُطلَبْ هنا.
- **لا مادّةَ TLS إنتاجيّة ولا مفتاحَ مستهلِكٍ إنتاجيّ:** الاختبارُ بمادّةٍ مولَّدةٍ مؤقّتاً.

## الاختبارات

- `tests/door/production-door.test.mjs` — 8/8 على `createProductionSystem` الحقيقيِّ بتوكنٍ محقون:
  قراءةُ `/state/agents` عبرَ TLS بشهادةِ عميلٍ وإثباتِ حيازة؛ رفضُ المصافحةِ بلا شهادةٍ وبشهادةٍ من جهةٍ
  أخرى؛ فشلٌ مغلقٌ برمزٍ ولا منفذَ يبقى (‏CA/عنوان/منفذ/شهادة/مفتاح/مصدرُ مشاهد)؛ مغلقٌ بالافتراض؛ وضعٌ
  مجهولٌ يُرفض؛ مفتاحٌ خاصٌّ يُرفض؛ إعادةُ التشغيلِ لا تُكرِّرُ المستهلِك.
- **طفرتان مقيستان:** (١) مشهدُ `agents` من غيرِ السجلِّ الإنتاجيِّ ⇒ يسقطُ ① («لا يحملُ وكيلَ السجلِّ
  الإنتاجيّ: []»). (٢) `requestClientCertificate: false` ⇒ يسقطُ ②.
- اختبارُ العمليّةِ على `production-entry.mjs` نفسِه أُضيفَ في `WL-672` قبلَ الإذن (‏انظرْ أدناه).

## البصماتُ الكاملةُ وتطابقُها مع ما اختُبِر (‏`WL-673`، 2026-12-03)

| الملف | `git hash-object` (‏blob) | SHA-256 |
| --- | --- | --- |
| `scripts/production-entry.mjs` — القاعدةُ (‏رأسُ التكامل `2e683021`) | `231273ea73fc5f41b883989ab8b66830f7d4e204` | `263c0e464126b82846478852025ae51dc9fae28a0f6fbf861e9f30a726437575` |
| `scripts/production-entry.mjs` — **بعدَ الفرق (‏المطلوبُ إذنُه)** | `943a98e083ce6c97f5051870d94d5ee132da6d53` | `483e935b20c743d38975b40c3e442dfa3cf71ae5f8ffd904bee5ee2df1003c2a` |
| `src/door/production-door.mjs` — **بلا تغيير، يدخلُ النطاق** | `bb5202b209fe737b9de55359f03a1f9feeebe642` | `7ccede73520f040cdfd5240f5647f6cee8e6f82060c0bb4bc394c7d265a597dd` |
| `src/persistence/db.mjs` — **بلا تغيير، يدخلُ النطاق** | `8e543cb45b852da91ea84d4c59cc6682f4d52f94` | `2b9f667cac382329439990b6c7be5f104f22685b4abf9fde812cce55703992ce` |
| ملفُّ الفرق `WL-668-production-entry-door.patch` (‏41 سطراً) | — | `8f461bdde72fa7d8ef71cc111a8698879e59fc0a9f73856ce337f3a5ee2090b2` |

**كيف ثبتَ التطابق (‏مقيس، لا مفترَض):** شجرةُ عملٍ منفصلةٌ على `2e683021` ⇒ `git apply` للفرقِ أعلاه ⇒
`git hash-object` و`sha256sum` للملفّاتِ الثلاثةِ فيها أعطيا القيمَ الثلاثَ الأخيرةَ حرفاً ⇒ على **هذه الشجرةِ نفسِها**:

- `tests/door/production-door.test.mjs` (‏blob `520d6981…`) و`tests/door/production-entry-process.test.mjs`
  (‏blob `0d42fd39…`): **12/12، 0 فشل، 0 تخطٍّ** على PostgreSQL 18 محلّيّ؛ وعلى الشجرةِ بلا الفرقِ 12/12 أيضاً.
- `tests/sim/tpm-ceremony-guard.test.mjs`: **يرسبُ** (‏3 نجاح، 1 فشل) ويُسمّي بالضبط
  `scripts/production-entry.mjs, src/door/production-door.mjs, src/persistence/db.mjs` — أي أنّ الحارسَ يعملُ
  ولا إذنَ مُضافٌ بعد.

**اختبارُ العمليّةِ صارَ موجوداً قبلَ الإذن** (‏`WL-672`، كانَ هنا «بعدَ الإذن»): يُشغِّلُ `production-entry.mjs`
عمليّةً منفصلةً ويُثبِتُ الخروجَ برمزِ 1 قبلَ الباب: بلا بيئةِ إنتاج، وبلا `XUUX_FRESHNESS_BACKEND`، وبأيِّ قيمةٍ
له (‏«is not supported»)، وبأيِّ قيمةٍ لـ`XUUX_PRODUCTION_DOOR`. وطفرةُ «`memory` مدعوم» تُسقِطُه.

## الفرقُ الكامل (‏مطابقٌ بايتاً لملفِّ `.patch`)

```diff
diff --git a/scripts/production-entry.mjs b/scripts/production-entry.mjs
index 231273ea..943a98e0 100755
--- a/scripts/production-entry.mjs
+++ b/scripts/production-entry.mjs
@@ -35,6 +35,7 @@
  */
 import { resolve } from 'node:path';
 import { createProductionSystem } from '../src/production/entrypoint.mjs';
+import { openProductionDoor } from '../src/door/production-door.mjs';
 
 async function main() {
   const env = process.env;
@@ -94,14 +95,28 @@ async function main() {
     console.log('  King identity:', system.crown.king?.id ?? 'N/A');
     console.log('  Audit log:', system.auditLog?.constructor?.name ?? 'N/A');
 
+    // LIVE-79 (WL-668): البابُ مغلقٌ ما لم يُعلَنْ XUUX_PRODUCTION_DOOR=mutual-tls؛ وفشلُ تركيبِه
+    // يُغلِقُ النظامَ ولا يتركُه قائماً بلا باب يُظَنُّ مفتوحاً.
+    /** @type {Awaited<ReturnType<typeof openProductionDoor>>} */
+    let door = null;
+    try {
+      door = await openProductionDoor({ system, env });
+    } catch (doorError) {
+      await system.close();
+      throw doorError;
+    }
+    console.log('  Door:', door === null ? 'closed (XUUX_PRODUCTION_DOOR unset)' : door.origin);
+
     // الانتظار حتى إشارة الإيقاف
     process.on('SIGTERM', async () => {
       console.log('SIGTERM received, shutting down...');
+      await door?.close();
       await system.close();
       process.exit(0);
     });
     process.on('SIGINT', async () => {
       console.log('SIGINT received, shutting down...');
+      await door?.close();
       await system.close();
       process.exit(0);
     });
```

## ما يُطلَبُ من المالكِ حرفيّاً

«أذنتُ بـ`WL668_OWNER_AUTHORIZED` = { `scripts/production-entry.mjs`: `943a98e0…`، `src/door/production-door.mjs`:
`bb5202b2…`، `src/persistence/db.mjs`: `8e543cb4…` }» — أو الرفض، أو التأجيلُ حتى `R3-A-01`. **أيُّ تغييرٍ في
أيِّ بايتٍ من الملفّاتِ الثلاثةِ بعدَ الإذنِ يُبطِلُه.** وتنبيه: إن عُدِّلَ `production-door.mjs` أو `db.mjs` لأيِّ
سببٍ قبلَ الإذنِ (‏مثلاً إصلاحُ الديوانِ أدناه أو `LIVE-80`) تتغيّرُ بصمتُه ويُعادُ هذا الطلب.

**توصيةُ المنفِّذ: الخيارُ 3 (‏التأجيلُ حتى قرارِ `R3-A-01`) مع إبقاءِ الحزمةِ جاهزة.** الأسباب: (١) بلا مصدرِ حداثةٍ
لا تبلغُ العمليّةُ البابَ أصلاً (‏مقيسٌ بالاختبارِ ③)، فالربطُ اليومَ لا يُغيّرُ سلوكاً؛ (٢) الإذنُ يُجمِّدُ
`src/api/` و`src/transport/` وغيرَهما في النطاقِ المحميّ، وفي `LIVE-80` والديوانِ تعديلاتٌ قادمةٌ قد تمسُّ ما
يستوردُه البابُ فتُبطِلُ الإذنَ؛ (٣) قرارُ `R3-A-01` نفسُه يحتاجُ فرقاً محميّاً في الملفِّ ذاتِه (‏المقبسُ `null` حرفيّاً —
`docs/decisions/WL-673-ext-6-freshness-practical.md` §5؛ والساعةُ ليست مانعاً: تُبنى من `config/time.yaml`)، فدمجُ الفرقَين في إذنٍ واحدٍ أقلُّ دورات.
**وإن أرادَ المالكُ الربطَ الآن** فالخيارُ 1 آمنٌ بالقياس: مغلقٌ بالافتراض وفاشلٌ مغلق.

## خياراتُ المالك

1. **الإذنُ بالبصماتِ الثلاثِ كما هي** — يُضافُ `WL668_OWNER_AUTHORIZED` ويُطبَّقُ الفرقُ في طلبٍ منفصل.
2. **الرفضُ** — يبقى البابُ وحدةً مقيسةً غيرَ موصولة، و`LIVE-79` في `C`.
3. **التأجيلُ حتى قرارِ `R3-A-01`** — لأنّ الربطَ بلا مصدرِ حداثةٍ لا يُغيِّرُ سلوكاً قابلاً للتشغيل اليوم،
   ويُوسِّعُ النطاقَ المحميَّ قبلَ أن يُنتفَعَ به.
