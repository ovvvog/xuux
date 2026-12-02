# أدلّةُ `WL-654` (‏2026-12-02)

PostgreSQL 18 (‏`18/main` منفذ 5432، و`18/iso` منفذ 5433)، Node v20، نواتان، 7 GB، قرصٌ واحد.

| الملفّ | ما هو |
| --- | --- |
| `probe1-before.log` | الشيفرةُ قبلَ الإصلاح، الوسيطُ حيٌّ يبتلعُ بعدَ قتلِ psql: `idle in transaction` و`lockHolders=1` في كلِّ رصدٍ حتى 25 ث |
| `probe2-after.log` | بعدَ الإصلاح: `lockHolders=0`، `restoreSessions=0` خلالَ ~3 ث والوسيطُ مفتوح |
| `probe3-mid-copy.log` | القيدُ الباقي: الانقسامُ داخلَ بياناتِ `COPY`، الخلفيّةُ `active` حتى مهلةِ المِسبار (‏110 ث)، والقفلُ محرَّر |
| `steps-ladder.jsonl` | `scripts/bench/restore-step-durations.mjs` بـ500k/1M/2M/3M صفّ بلا حمل: مدّةُ كلِّ عبارةٍ من سجلِّ الخادم |
| `steps-1m-hdd.jsonl` | 1M صفّ تحتَ `stress-ng --hdd 2 --hdd-bytes 1G --cpu 1` |
| `atomicity-hdd-run1.txt` | 6 تشغيلاتٍ لكلٍّ (‏`xuux-654` بنسخةٍ مبكّرة، `xuux-653` = الشيفرةُ قبلَ `WL-654`) لاختبارِ «موتُ pg_restore بعدَ ضخِّ نصفِ…» تحتَ الحمل؛ العمودُ الأخيرُ عددُ `not ok` |
| `atomicity-hdd-run2.txt` | 10 تشغيلاتٍ متناوبة؛ `unconfirmed` = ظهورُ «تعذّرَ تأكيدُ حذفِها». الشيفرةُ القديمةُ رسبت 2/10 (‏توكيدُها فوريٌّ ولا يطبعُ stderr، فلا يُعلَمُ أبقيت القاعدة)؛ والجديدةُ 1/10 **والقاعدةُ باقيةٌ بعدَ 60 ث** ⇒ سببُه `client_connection_check_interval` على وصلةِ الإدارة (‏يُجهِضُ `DROP DATABASE` حينَ تُغلَق)؛ أُزيل |
| `atomicity-hdd-run3.txt` | 12 تشغيلةً للشيفرةِ النهائيّة تحتَ الحمل |

**الطفرات** (‏على شيفرةِ هذا الفرعِ قبلَ إزالةِ فحصِ الاتّصالِ من وصلةِ الإدارة، كلٌّ أُعيدَ بعدَه؛ نتائجُ تشغيلٍ مباشرٍ لا ملفّ):
حذفُ إعادةِ حدِّ الخمولِ بعدَ مقدّمةِ `pg_restore` ⇒ اختبارُ `WL-651` في `restore-stall` يرسب (‏`restoreSessions: 1`)؛
حذفُ `idle_session_timeout` لوصلةِ الإدارة ⇒ يرسب (‏`lockHolders: 1`)؛ حذفُ `client_connection_check_interval` من جلسةِ psql ⇒
اختبارُ «تقدّمٍ متقطّع» في `restore-session-timeouts` يرسب (‏خلفيّةُ `pg_sleep(600)` باقية).
