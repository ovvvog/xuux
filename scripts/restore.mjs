#!/usr/bin/env node
/**
 * استعادة نسخة `scripts/backup.mjs` إلى قاعدة نظيفة فقط.
 *
 * العيب الذي يعالجه: تمرير `pg_restore` إلى قاعدة مشغولة قد يخلط حالة قديمة
 * بجديدة ثم يبدو ناجحاً. لذلك تُفحص `state` ودفتر الهجرات أولاً، ولا يُزالان
 * إلا بطلب `--force` صريح.
 *
 * حدٌّ معلن: `--force` يمحو `state` و`public.schema_migrations` فقط؛ لا يمحو كائنات المخطّطات الأخرى
 * ولا يحوّل هذه الأداة إلى استعادة نقطة-زمن.
 *
 * ‏`WL-624` (‏`LIVE-78`): **الاستعادةُ كلُّها معاملةٌ واحدةٌ صريحةٌ في جلسةِ `psql` واحدة** — الفحصُ والحجزُ
 * والمحوُ وخرجُ `pg_restore` والتحقّقُ وتركيبُ الدفتر — و`COMMIT` وحدَه الانتقال، يُرسَلُ بعدَ نجاحِ التحقّق.
 * كانَ المحوُ يُلتزَمُ قبلَ `pg_restore`، فإخفاقُه أو إخفاقُ التحقّقِ يتركُ الهدفَ ممحوّاً أو ناقصاً. حدودُ
 * الضمانِ في `restoreInOneTransaction` و`docs/RECOVERY.md`.
 *
 * ‏`WL-597`: **`--force` يرفضُ كلَّ هدفٍ مُسيَّج** (‏`RESTORE_TARGET_FENCED`) قبلَ أيِّ محو، أيّاً
 * كانت حالتُه (‏HALTED وRUNNING وRECOVERY_REQUIRED، ومُهاجَراً بلا إقلاع). نزعُ السياجِ مسارُ
 * الاسترداد/الهجرةِ الموثَّق في `docs/RECOVERY.md`، لا هذه الأداة.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Transform } from 'node:stream';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_ERRORS,
  BackupError,
  computeContentDigest,
  contentDigestDifferences,
  snapshotVerifiedArchive,
  cleanupLiveSnapshots,
} from './backup.mjs';
import { assertClientNotOlder, readToolVersion, resolvePgTool } from './lib/pg-tools.mjs';
import { PsqlSession } from './lib/psql-session.mjs';
import { assertSupportedServer } from '../src/persistence/migrator.mjs';

const STATE_SCHEMA = 'state';
const MIGRATION_LEDGER = 'schema_migrations';
const FENCE_SCHEMA = 'fence';
// هجرةُ السياج (`migrations/0024_fence.up.sql`). دفترٌ يقولُ إنّها طُبِّقت وليسَ في الهدفِ مخطّطُ
// `fence` حالٌ لا يُوثَقُ بفحصِها: السياجُ يُنزَعُ موثَّقاً بهجرةِ النزول، وهي تحذفُ صفَّها من الدفتر.
const FENCE_MIGRATION_VERSION = 24;
// لا مسار موقّت نصّاً: راجع WL-022 و`scripts/lib/pg-tools.mjs`.
const pgRestore = () => resolvePgTool('pg_restore');
const psqlTool = () => resolvePgTool('psql');
// ‏`WL-624`: اسمُ جلسةِ المعاملةِ الواحدة في `pg_stat_activity` (‏يُرى ويُقاسُ ويُنهى بالاسم).
export const RESTORE_APPLICATION_NAME = 'xuux-restore';
// مهلةُ حسمِ حالِ المعاملةِ بعدَ فقدِ الجلسة (‏الخادمُ يُجهِضُها حينَ يكتشفُ انقطاعَ العميل).
const SETTLE_TIMEOUT_MS = 10_000;
// ‏`WL-637` (‏إعادةُ المراجعة C، M-2): حذفُ هدفٍ أنشأتْه الاستعادةُ ثمّ فشلت — **ميزانيّةٌ واحدةٌ للفحصِ والحذفِ معاً**
// (‏كانت حدَّ الحسمِ لكلِّ عبارةٍ ⇒ ≈ 2×). ‏`RESTORE_DROP_TIMEOUT_MS` للاختبارِ والضبط.
const DROP_CREATED_TIMEOUT_MS = envMsEarly('RESTORE_DROP_TIMEOUT_MS', SETTLE_TIMEOUT_MS);

/** @param {string} name @param {number} fallback */
function envMsEarly(name, fallback) {
  return /^[1-9][0-9]{0,7}$/.test(process.env[name] ?? '') ? Number(process.env[name]) : fallback;
}

export const RESTORE_ERRORS = Object.freeze({
  ARGUMENT: 'RESTORE_ARGUMENT',
  DATABASE_URL_MISSING: 'RESTORE_DATABASE_URL_MISSING',
  TARGET_NAME_INVALID: 'RESTORE_TARGET_NAME_INVALID',
  TARGET_NOT_CLEAN: 'RESTORE_TARGET_NOT_CLEAN',
  COMMAND_FAILED: 'RESTORE_COMMAND_FAILED',
  LEDGER_MISSING: 'RESTORE_LEDGER_MISSING',
  ROW_COUNT_MISMATCH: 'RESTORE_ROW_COUNT_MISMATCH',
  MIGRATION_VERSION_MISMATCH: 'RESTORE_MIGRATION_VERSION_MISMATCH',
  TOOL_UNUSABLE: 'RESTORE_TOOL_UNUSABLE',
  TARGET_FENCED: 'RESTORE_TARGET_FENCED',
  FENCE_CHECK_FAILED: 'RESTORE_FENCE_CHECK_FAILED',
  ARCHIVE_UNSUPPORTED: 'RESTORE_ARCHIVE_UNSUPPORTED',
  LOCK_CAPACITY: 'RESTORE_LOCK_CAPACITY',
  COMMIT_FAILED: 'RESTORE_COMMIT_FAILED',
  COMMIT_OUTCOME_UNKNOWN: 'RESTORE_COMMIT_OUTCOME_UNKNOWN',
  DIGEST_MISSING: 'RESTORE_DIGEST_MISSING',
  CONTENT_MISMATCH: 'RESTORE_CONTENT_MISMATCH',
  CONTENT_CHECK_FAILED: 'RESTORE_CONTENT_CHECK_FAILED',
  TARGET_BUSY: 'RESTORE_TARGET_BUSY',
  TARGET_LOCK_LOST: 'RESTORE_TARGET_LOCK_LOST',
  ADMIN_UNREACHABLE: 'RESTORE_ADMIN_UNREACHABLE',
  CROSS_MAJOR_STRUCTURE: 'RESTORE_CROSS_MAJOR_STRUCTURE',
  SERVER_UNSUPPORTED: 'RESTORE_SERVER_UNSUPPORTED',
});

/**
 * ‏`WL-627`: مفتاحُ القفلِ الاستشاريِّ لاستعادةٍ إلى هدفٍ باسمِه (‏على قاعدةِ الإدارةِ `postgres`، فكلُّ استعادتين
 * إلى الاسمِ نفسِه في العنقودِ تتسلسلان). تصادمُ `hashtext` يُسلسِلُ استعادتين لا علاقةَ بينَهما — لا ضرر.
 */
const TARGET_LOCK_CLASS = 0x5875_7578;
/** ‏`WL-627`: حدُّ انتظارِ استعادةٍ أخرى إلى الهدفِ نفسِه قبلَ `RESTORE_TARGET_BUSY`. */
const TARGET_LOCK_TIMEOUT = /^[1-9][0-9]{0,6}$/.test(
  process.env['RESTORE_TARGET_LOCK_TIMEOUT_MS'] ?? '',
)
  ? `${String(process.env['RESTORE_TARGET_LOCK_TIMEOUT_MS'])}ms`
  : '30s';
const TARGET_LOCK_TIMEOUT_MS = TARGET_LOCK_TIMEOUT.endsWith('ms')
  ? Number(TARGET_LOCK_TIMEOUT.slice(0, -2))
  : 30_000;

/** @param {string} name @param {number} fallback */
const envMs = (name, fallback) =>
  /^[1-9][0-9]{0,7}$/.test(process.env[name] ?? '') ? Number(process.env[name]) : fallback;
/**
 * ‏`WL-629` (‏`LIVE-78`، مراجعةُ 2026-11-28 r1 العيبُ 4): انقطاعٌ صامتٌ عندَ `COMMIT` كانَ يُعلِّقُ الأداةَ بلا حدٍّ والهدفُ
 * مقفول (‏خرجُ `pg_restore` يضبطُ `idle_in_transaction_session_timeout = 0`). حدّان:
 * - **جهةُ الخادم:** بعدَ الضخّ يُعادُ ضبطُ `idle_in_transaction_session_timeout` ⇒ خلفيّةٌ تنتظرُ عميلاً لا يصلُ
 *   تُنهى فتُجهَضُ المعاملةُ وتُحرَّرُ الأقفال (‏افتراضيّاً 60 ث، `RESTORE_IDLE_TX_TIMEOUT_MS`).
 * - **جهةُ العميل:** ردُّ `COMMIT` بحدٍّ (‏افتراضيّاً 60 ث، `RESTORE_COMMIT_ACK_TIMEOUT_MS`)؛ بعدَه يُقتَلُ psql ويُحسَمُ
 *   الحالُ من الخادمِ بوصلةٍ جديدةٍ ذاتِ حدّ، وإلّا `RESTORE_COMMIT_OUTCOME_UNKNOWN`.
 * لا حدَّ هنا لعبارةٍ طويلةٍ مشروعة (‏الضخُّ، البصمة)؛ والانقطاعُ أثناءَ الضخِّ (‏COPY نشط) لا يُغطّيه حدُّ الخمول.
 */
const IDLE_TX_TIMEOUT_MS = envMs('RESTORE_IDLE_TX_TIMEOUT_MS', 60_000);
const COMMIT_ACK_TIMEOUT_MS = envMs('RESTORE_COMMIT_ACK_TIMEOUT_MS', 60_000);
/**
 * ‏`WL-629` (‏مراجعةُ 2026-11-28 لـ`5d07cb73`، D1/D2): الحدّانِ أعلاه كانا عندَ `COMMIT` وحدَه — انقطاعٌ صامتٌ **قبلَ الضخّ**
 * (‏الخادمُ على 0 فيُمسِكُ الأقفالَ بلا حدّ) أو **بعدَه وقبلَ `COMMIT`** (‏الأداةُ معلّقة) بقيَ مفتوحاً (‏أعادَ المراجعُ إنتاجَهما).
 * - حدُّ الخمولِ يُضبَطُ للجلسةِ **قبلَ `BEGIN`** أيضاً، ويُعادُ بعدَ الضخّ (‏خرجُ `pg_restore` يُصفِّرُه).
 * - **حدُّ الخطوة** (‏`RESTORE_STEP_TIMEOUT_MS`، افتراضيّاً 600000): ردُّ كلِّ عبارةٍ خارجَ الضخِّ و`COMMIT`؛ بعدَه يُقتَلُ
 *   psql (‏`PsqlSession.stepTimeoutMs`). سخيٌّ لأنَّ عبارةً مشروعةً (‏المحوُ، البصمةُ على بياناتٍ كبيرة) قد تطول.
 * - **الضخُّ نفسُه** لا حدَّ زمنيّاً له (‏طولُه مشروع)؛ انقطاعٌ حقيقيٌّ فيه تكشفُه TCP: ‏`keepalives` و`tcp_user_timeout`
 *   للعميل (‏رابطُ psql، ما لم يُعيِّنْها المستخدم) وللخادم (‏`SET tcp_*` للجلسة) — `RESTORE_TCP_USER_TIMEOUT_MS`،
 *   افتراضيّاً 60000. **غيرُ مُختبَرٍ بوسيطِ الأعطاب** (‏وصلاتُه TCP حيّة)؛ دفاعٌ للشبكةِ الحقيقيّة.
 *
 * ‏`WL-654` (‏مراجعةُ #662، 7–8) — **معنى الحدّ:** مهلةُ **خمولٍ منذُ آخرِ تقدّم**، لا مهلةٌ جداريّةٌ للاستعادة: خارجَ الضخِّ
 * منذُ إرسالِ العبارةِ حتى ردِّها (‏`PsqlSession`)، وداخلَه منذُ آخرِ بايتٍ من `pg_restore` أو آخرِ `drain` لمدخلِ psql
 * (‏`WL-651`). فهو حدٌّ لأطولِ عبارةٍ واحدة، لا لمجموعِها (‏يُثبِتُه اختبارُ «تقدّمٍ متقطّع» في `restore-session-timeouts`).
 * **القيمةُ 600000 مقيسة** (‏`scripts/bench/restore-step-durations.mjs`، `docs/ops/wl654-live78-server-side-cleanup-2026-12-02.md`):
 * أطولُ عبارةٍ بصمةُ المحتوى (‏`R101`)، خطّيّةٌ ≈ 7 µs/صفّ على نواتَين — 21.6 ث عندَ 3,000,000 صفّ، و7.9 ث عندَ 1,000,000 تحتَ
 * ضغطِ قرص؛ فالحدُّ يغطّي ~80 مليونَ صفٍّ هنا، وما يكلّفُه حدٌّ أطولُ هو زمنُ الإخفاقِ في عطلٍ لا سلامةُ البيانات.
 */
const STEP_TIMEOUT_MS = envMs('RESTORE_STEP_TIMEOUT_MS', 600_000);
const TCP_USER_TIMEOUT_MS = envMs('RESTORE_TCP_USER_TIMEOUT_MS', 60_000);
/**
 * ‏`WL-637` (‏`LIVE-78`، قياسُ `scripts/bench/restore-tcp-fault-probe.mjs`): **وصلةُ الإدارة** (‏حاملةُ القفلِ الاستشاريِّ
 * `WL-627`) كانت بلا أيِّ حدّ: حجبُ الشبكةِ أثناءَ الضخِّ ⇒ psql يسقطُ بحدودِه وتُطبَعُ `⛔ [RESTORE_COMMAND_FAILED]` ثمّ
 * **لا تخرجُ الأداة** (‏مقبسُ الإدارةِ في FIN-WAIT-1 يُعيدُ الإرسالَ حتى `tcp_retries2`)، والخادمُ يُبقي الجلسةَ
 * ESTABLISHED بـkeepalive النظامِ (‏7200 ث) فيبقى القفلُ ممسوكاً ⇒ كلُّ استعادةٍ تاليةٍ `RESTORE_TARGET_BUSY`. الحدود:
 * - **جهةُ الخادم:** `SET tcp_keepalives_*` و`tcp_user_timeout` للجلسةِ نفسِها (‏كجلسةِ psql) ⇒ الخلفيّةُ تُنهى ويُحرَّرُ
 *   القفلُ بعدَ انقطاعٍ صامت. **تُتجاهَلُ على مقبسِ Unix** (‏لا TCP) — هناك لا انقطاعَ صامتاً أصلاً.
 * - **جهةُ العميل:** حدُّ اتّصال (‏`RESTORE_CONNECT_TIMEOUT_MS`، افتراضيّاً 30000 — كانَ SYN يُعادُ ~127 ث بلا حدٍّ منّا)،
 *   وحدٌّ لكلِّ عبارةٍ (‏حدُّ الخطوة؛ والقفلُ حدُّه + حدُّ الخطوة)، وإغلاقٌ بحدٍّ (‏`ADMIN_CLOSE_TIMEOUT_MS`) يهدمُ المقبسَ
 *   إن لم يُغلَقْ.
 * - **الضخّ:** خرجُ `pg_restore` كانَ بلا حدّ — توقّفُه وpsql جاهزٌ للمزيد (‏لا ضغطَ رجوع) يُبقي COPY نشطاً فلا يُطبَّقُ
 *   حدُّ الخمولِ ولا TCP (‏الوصلةُ سليمة). الآنَ: لا بايتَ من `pg_restore` خلالَ `RESTORE_PUMP_STALL_TIMEOUT_MS` (‏افتراضيّاً
 *   = حدُّ الخطوة) **ومدخلُ psql غيرُ ممتلئ** ⇒ يُقتَلُ الاثنان بلا `COMMIT` ⇒ `RESTORE_COMMAND_FAILED`. ضغطُ الرجوعِ
 *   (‏الخادمُ مشغولٌ بعبارةٍ طويلة) ليسَ توقّفاً بهذا الحدّ: الساعةُ تبدأُ من آخرِ بايتٍ أو آخرِ `drain`، **وحدُّه حدُّ الخطوة**
 *   (‏`WL-651`/`LIVE-78`: كانَ معفيّاً بلا حدّ ⇒ انقسامٌ صامتٌ عندَ `COPY ` علّقَ الأداةَ 10/10 والقفلُ ممسوك) ⇒
 *   `psql لم يقرأْ مدخلَه …` ⇒ `RESTORE_COMMAND_FAILED` بلا `COMMIT`.
 */
const CONNECT_TIMEOUT_MS = envMs('RESTORE_CONNECT_TIMEOUT_MS', 30_000);
const PUMP_STALL_TIMEOUT_MS = envMs('RESTORE_PUMP_STALL_TIMEOUT_MS', STEP_TIMEOUT_MS);
const ADMIN_CLOSE_TIMEOUT_MS = 5_000;
/** عباراتُ حدِّ TCP من جهةِ الخادمِ للجلسة (‏وصلةُ الإدارةِ وجلسةُ psql). */
const SERVER_TCP_LIMITS = [
  'SET tcp_keepalives_idle = 10',
  'SET tcp_keepalives_interval = 5',
  'SET tcp_keepalives_count = 3',
  `SET tcp_user_timeout = ${TCP_USER_TIMEOUT_MS}`,
];
/**
 * ‏`WL-641` (‏`LIVE-78`، مراجعةُ `WL-637` الثالثة 1c — مقيس): الجلستانِ ترثانِ إعداداتِ الدورِ والقاعدةِ والعنقود. وصلةُ الإدارةِ
 * خاملةٌ خارجَ معاملةٍ طوالَ الضخّ، فـ`idle_session_timeout` (‏PG ≥ 14) مضبوطاً لأيٍّ منها **يُنهيها** (‏57P05) ويُحرِّرُ
 * قفلَ `WL-627` في منتصفِ الاستعادة — قيسَ: ‏`ALTER ROLE … SET idle_session_timeout = '200ms'` ⇒ `FATAL: terminating
 * connection due to idle-session timeout` لوصلةِ الإدارة، والأداةُ أعلنت `[RESTORE_OK]` وخرجت 0. و`statement_timeout`
 * موروثاً أقصرَ من حدِّ القفلِ يُحوِّلُ انتظارَ استعادةٍ أخرى `57014` لا `RESTORE_TARGET_BUSY`. حدودُنا للعميلِ قائمةٌ لكلِّ عبارة.
 */
const ADMIN_SESSION_NEUTRAL = ['SET idle_session_timeout = 0', 'SET statement_timeout = 0'];
/**
 * ‏`WL-654` (‏`LIVE-78`، مراجعةُ #662 البندُ 1 — مقيس): وسيطٌ يُبقي مقابسَه حيّةً ويبتلعُ البياناتِ (‏`thenStallAll`) بعدَ قتلِ
 * psql: الأداةُ تفشلُ بحدِّها، لكنّ **الخادمَ** أبقى خلفيّةَ psql «idle in transaction» (‏أقفالُها) وجلسةَ الإدارةِ حاملةً قفلَ
 * `WL-627` طوالَ 25 ث رُصِدت — حتى أُغلِقَ الوسيط. لا تنظيفَ من العميلِ هنا (‏كلُّ وصلةٍ جديدةٍ تُبتلَعُ أيضاً)، ولا تُنقِذُ TCP
 * (‏المقبسُ إلى الوسيطِ سليم). فالحدودُ **عندَ الخادم**، كلٌّ بقيمةٍ لا تسبقُ حدَّ العميلِ المقابل:
 * - **الضخّ:** خرجُ `pg_restore` يُصفِّرُ `idle_in_transaction_session_timeout` في مقدّمته؛ يُعادُ ضبطُه **بعدَ المقدّمة** إلى
 *   `PUMP_IDLE_TX_TIMEOUT_MS` = الأكبرُ من حدِّ الخمولِ وحدِّ توقّفِ الضخّ (‏خمولٌ مشروعٌ للخادمِ أثناءَ الضخِّ = `pg_restore`
 *   بطيء، وحدُّه عندَ العميلِ حدُّ التوقّف) ⇒ الخادمُ لا يقطعُ ضخّاً كانَ العميلُ سيُبقيه.
 * - **وصلةُ الإدارة:** ‏`idle_session_timeout` = حدُّ الخمول، ونبضةُ `SELECT 1` كلَّ ربعِه طوالَ الحجز ⇒ عميلٌ غائبٌ (‏ماتَ أو
 *   انحجبَ) يُحرَّرُ قفلُه خلالَ الحدّ. فقدُه والعميلُ حيٌّ يُكشَفُ قبلَ `COMMIT` (‏`assertTargetLock`، ‏`WL-641`) فلا التزامَ بلا قفل.
 * - **عبارةٌ طويلةٌ والعميلُ ماتَ والوصلةُ مباشرة:** ‏`client_connection_check_interval` ⇒ الخادمُ يكشفُ إغلاقَ المقبسِ أثناءَ
 *   العبارةِ (‏كانت `pg_sleep` لا تنتهي تبقى ممسكةً بأقفالِها بعدَ قتلِ psql). **لجلسةِ psql وحدَها** (‏كلُّ ما فيها داخلَ
 *   المعاملة، فالإجهاضُ آمن). **لا لوصلةِ الإدارة:** فيها `DROP DATABASE` غيرُ معاملاتيّ — قيسَ تحتَ ضغطِ القرص أنّ الأداةَ حينَ
 *   تتخلّى عنه بميزانيّةِ الحذفِ وتُغلِقُ الوصلةَ يُجهِضُه الخادمُ فتبقى القاعدة (‏1/10)، وبدونِه يُتِمُّه.
 * **قيدٌ باقٍ (‏مقيسٌ ومُعلَن):** عبارةٌ **نشطةٌ** (‏`COPY` ينتظرُ بياناتِه) خلفَ وسيطٍ حيٍّ يبتلعُ — لا حدَّ عندَ الخادمِ دونَ طولِ
 * العبارةِ المشروع؛ تبقى حتى يسقطَ مقبسُ الوسيط. الأداةُ تفشلُ بلا `COMMIT` ولا `[RESTORE_OK]`، وتقولُ ذلك.
 */
const PUMP_IDLE_TX_TIMEOUT_MS = Math.max(IDLE_TX_TIMEOUT_MS, PUMP_STALL_TIMEOUT_MS);
const ADMIN_IDLE_TIMEOUT_MS = IDLE_TX_TIMEOUT_MS;
/**
 * ‏`WL-662` (‏البند 5 — مقيس): كانت النبضةُ `max(100, floor(idle/4))` فحدٌّ ≤ 400 م‌ث يُضيِّقُ الهامشَ دونَ 4× وحدٌّ ≤ 100
 * يجعلُ النبضةَ ≥ الحدّ — ‏`RESTORE_IDLE_TX_TIMEOUT_MS=100` وضخٌّ يتوقّفُ 3 ث ⇒ ‏`RESTORE_TARGET_LOCK_LOST` في 2/2 (‏الخادمُ أنهى
 * وصلةَ الإدارة). الإصلاح: حدٌّ أدنى معلَن (‏`MIN_IDLE_TX_TIMEOUT_MS`) يُرفَضُ ما دونَه بـ`RESTORE_ARGUMENT` قبلَ أيِّ لمس،
 * والنبضةُ ربعُ الحدِّ دائماً (‏≥ 250 م‌ث) — هامشُ 4× ثابتٌ لا يتآكلُ بأرضيّة.
 */
export const MIN_IDLE_TX_TIMEOUT_MS = 1_000;
/** @param {number} idleMs */
export function adminHeartbeatMs(idleMs) {
  if (!Number.isInteger(idleMs) || idleMs < MIN_IDLE_TX_TIMEOUT_MS) {
    throw new RestoreError(
      RESTORE_ERRORS.ARGUMENT,
      `RESTORE_IDLE_TX_TIMEOUT_MS=${idleMs} أقلُّ من الأدنى ${MIN_IDLE_TX_TIMEOUT_MS} م‌ث: نبضةُ وصلةِ الإدارةِ (‏ربعُ الحدّ) لا تسبقُ إنهاءَ الخادمِ لها بهامشٍ كافٍ — لم يُلمَسْ شيء.`,
    );
  }
  return Math.floor(idleMs / 4);
}
const CLIENT_CHECK_INTERVAL_MS = 1_000;
/**
 * ‏`client_connection_check_interval` (‏PG ≥ 14) غيرُ مدعومٍ على كلِّ منصّاتِ الخادم (‏خطأٌ عندَ ضبطِه): يُحاوَلُ ولا يُفشِلُ الجلسة.
 */
const CLIENT_CHECK_STATEMENT = `DO $xuux$ BEGIN PERFORM pg_catalog.set_config('client_connection_check_interval', '${CLIENT_CHECK_INTERVAL_MS}', false); EXCEPTION WHEN OTHERS THEN NULL; END $xuux$`;

/** سطرُ مقدّمةِ خرجِ `pg_restore` النصّيّ: فارغ، تعليق، أمرُ psql (‏`\restrict`)، `SET`، `set_config`. */
const PREAMBLE_LINE = /^(?:$|--|\\|SET |SELECT pg_catalog\.set_config\()/u;
const PREAMBLE_MAX_BYTES = 1 << 20;

/**
 * ‏`WL-654`: يُدرِجُ `statement` في خرجِ `pg_restore` **بعدَ مقدّمتِه** (‏سطورِ `SET` الأولى التي تُصفِّرُ الحدود) وقبلَ أوّلِ
 * عبارةٍ من الأرشيف — حدُّ سطرٍ وعبارة، لا داخلَ بياناتِ `COPY` (‏لا `COPY` قبلَ أوّلِ مدخلٍ من الفهرس). البايتاتُ تمرُّ كما هي
 * (‏`latin1` يحفظُها). مقدّمةٌ أطولُ من `PREAMBLE_MAX_BYTES` بلا نهاية ⇒ خطأ (‏يفشلُ الضخُّ بلا `COMMIT`) لا إدراجٌ في موضعٍ مجهول.
 * مُصدَّرةٌ لاختبارِها مباشرة.
 * @param {string} statement
 */
export function insertAfterPreamble(statement) {
  let head = '';
  let done = false;
  /** @param {string} text @returns {number | null} */
  const preambleEnd = (text) => {
    let at = 0;
    for (;;) {
      const nl = text.indexOf('\n', at);
      if (nl < 0) return null;
      if (!PREAMBLE_LINE.test(text.slice(at, nl))) return at;
      at = nl + 1;
    }
  };
  return new Transform({
    transform(chunk, _encoding, callback) {
      if (done) return callback(null, chunk);
      head += Buffer.from(chunk).toString('latin1');
      const at = preambleEnd(head);
      if (at === null) {
        if (Buffer.byteLength(head, 'latin1') <= PREAMBLE_MAX_BYTES) return callback();
        return callback(
          new Error(`مقدّمةُ خرجِ pg_restore لم تنتهِ خلالَ ${PREAMBLE_MAX_BYTES} بايت`),
        );
      }
      done = true;
      const out = Buffer.from(`${head.slice(0, at)}${statement}\n${head.slice(at)}`, 'latin1');
      head = '';
      return callback(null, out);
    },
    flush(callback) {
      if (done) return callback();
      done = true;
      const sep = head === '' || head.endsWith('\n') ? '' : '\n';
      return callback(null, Buffer.from(`${head}${sep}${statement}\n`, 'latin1'));
    },
  });
}

/**
 * نتيجةُ التحقّقِ من المحتوى (‏`WL-606`). `VERIFIED`: بصمةُ المستعادِ طابقت بصمةَ لقطةِ النسخِ ضمنَ
 * نطاقِها المعلَن. `NO_DIGEST`: نسخةٌ قديمةٌ بلا بصمة، استُعيدت بـ`--allow-unverified` الصريح — **لا
 * دليلَ محتوى**، والمطبوعُ `[RESTORE_UNVERIFIED]` لا `[RESTORE_OK]`. والفشلُ ليسَ حالةً هنا بل خطأٌ مسمّى.
 * ‏`DATA_ONLY` (‏`WL-660`): بنيةٌ من إصدارٍ رئيسيٍّ آخرَ بـ`--allow-cross-major-structure` الصريح — الجداولُ
 * والمتسلسلاتُ والدفترُ طابقت والبنيةُ **لم يُتحقَّقْ منها**، والمطبوعُ `[RESTORE_STRUCTURE_UNVERIFIED]` لا `[RESTORE_OK]`.
 */
export const CONTENT_VERIFICATION = Object.freeze({
  VERIFIED: 'VERIFIED',
  DATA_ONLY: 'DATA_ONLY',
  NO_DIGEST: 'NO_DIGEST',
});

/** خطأ مسمّى يجعل فشل الاستعادة صالحاً للبوابات والأتمتة. */
export class RestoreError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'RestoreError';
    /** @type {string} */
    this.code = code;
  }
}

/**
 * @typedef {object} RestoreOptions
 * @property {string} dumpPath
 * @property {string} database
 * @property {boolean} force
 * @property {boolean} [allowUnverified] يقبلُ نسخةً بلا بصمةِ محتوى؛ النتيجةُ `NO_DIGEST` لا `VERIFIED`.
 * @property {boolean} [allowCrossMajorStructure] `WL-660`: يقبلُ بنيةً من إصدارٍ رئيسيٍّ آخر؛ النتيجةُ `DATA_ONLY` لا `VERIFIED`.
 */

/**
 * ‏`WL-660`: خطأُ البنيةِ عبرَ إصدارٍ رئيسيٍّ — مُسمّى، ويذكرُ الإذنَ الصريحَ ونتيجتَه.
 * @param {number} sourceMajor
 * @param {number | undefined} targetMajor
 * @returns {RestoreError}
 */
function crossMajorError(sourceMajor, targetMajor) {
  return new RestoreError(
    RESTORE_ERRORS.CROSS_MAJOR_STRUCTURE,
    `البنيةُ في النسخةِ من الإصدارِ الرئيسيِّ ${sourceMajor} والهدفُ ${String(targetMajor)}: لا يمكنُ التحقّقُ منها (‏نصوصُ pg_get_*def تتبعُ الإصدار). لا COMMIT: الهدفُ كما كان. للترقيةِ صرّحْ بـ--allow-cross-major-structure فتُتحقَّقُ البياناتُ وحدَها وتُعلَنُ [RESTORE_STRUCTURE_UNVERIFIED] لا [RESTORE_OK].`,
  );
}

/**
 * قاعدة تسمية ضيقة لأن اسم القاعدة معرّف SQL لا يمكن تعليمه كقيمة. بعدها يبقى
 * الاقتباس إلزامياً في موضع CREATE DATABASE وDROP/التحقق.
 * @param {string} identifier
 * @returns {string}
 */
function quoteIdent(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * @param {string[]} argv
 * @returns {RestoreOptions}
 */
function parseArguments(argv) {
  const dump = argv[0];
  const databaseFlag = argv.indexOf('--database');
  const database = databaseFlag === -1 ? undefined : argv[databaseFlag + 1];
  const force = argv.includes('--force');
  const allowUnverified = argv.includes('--allow-unverified');
  const allowCrossMajorStructure = argv.includes('--allow-cross-major-structure');
  const unsupported = argv.filter(
    (value, index) =>
      index > 0 &&
      value !== '--database' &&
      value !== '--force' &&
      value !== '--allow-unverified' &&
      value !== '--allow-cross-major-structure' &&
      index !== databaseFlag + 1,
  );
  if (dump === undefined || database === undefined || unsupported.length > 0) {
    throw new RestoreError(
      RESTORE_ERRORS.ARGUMENT,
      'الاستخدام: restore.mjs <ملف.dump> --database <قاعدة_الهدف> [--force] [--allow-unverified] [--allow-cross-major-structure].',
    );
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database)) {
    throw new RestoreError(
      RESTORE_ERRORS.TARGET_NAME_INVALID,
      'اسم قاعدة الهدف يجب أن يبدأ بحرف أو شرطة سفلية وأن يحوي حروفاً وأرقاماً وشرطة سفلية فقط.',
    );
  }
  return {
    dumpPath: path.resolve(dump),
    database,
    force,
    allowUnverified,
    allowCrossMajorStructure,
  };
}

/**
 * @param {string} raw
 * @returns {string}
 */
function requireDatabaseUrl(raw) {
  if (raw.trim() === '') {
    throw new RestoreError(
      RESTORE_ERRORS.DATABASE_URL_MISSING,
      'DATABASE_URL غير معلَنة؛ الاستعادة ترفض اختيار خادم افتراضي.',
    );
  }
  return raw;
}

/**
 * @param {string} databaseUrl
 * @param {string} database
 * @returns {string}
 */
function urlForDatabase(databaseUrl, database) {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * قاعدة `postgres` الإدارية هي وجهة إنشاء قاعدة غير موجودة. حدٌّ معلن: الخادم
 * يجب أن يتيح الاتصال بقاعدة postgres، كما في بيئة المشروع المحلية وCI.
 * @param {string} databaseUrl
 * @returns {string}
 */
function administrationUrl(databaseUrl) {
  return urlForDatabase(databaseUrl, 'postgres');
}

/**
 * ‏`WL-627`: يُنشئُ الهدفَ إن غابَ، و**يُبلِغُ هل أنشأَه هو**. كانَ «أُنشئَ» يُحسَبُ بفحصٍ منفصلٍ قبلَ هذا، فقاعدةٌ
 * أنشأَها غيرُه بينَهما تُعَدُّ «مُنشأةً» ثمّ تُحذَفُ عندَ الفشل (‏مقيسٌ: قاعدةُ طرفٍ آخرَ بمحتواها حُذِفت، واستعادةٌ
 * متزامنةٌ أعلنت `[RESTORE_OK]` ثمّ حُذِفت قاعدتُها). الآنَ «أُنشئَ» = نجاحُ `CREATE DATABASE` في هذه العمليّة،
 * ومعه `oid` القاعدةِ المُنشأة كي لا يُحذَفَ إلّا هي. سبقُ غيرِه إلى الإنشاء (‏`42P04`، أو `23505` على فهرسِ
 * الأسماء) يعني هدفاً موجوداً لم نُنشئْه.
 * @param {import('pg').Pool | import('pg').PoolClient} admin
 * @param {string} database
 * @returns {Promise<{ created: boolean, oid: string | null }>}
 */
async function ensureDatabase(admin, database) {
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
  if ((exists.rowCount ?? 0) > 0) return { created: false, oid: null };
  try {
    await admin.query(`CREATE DATABASE ${quoteIdent(database)}`);
  } catch (error) {
    const code = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (error))['code'];
    if (code === '42P04' || code === '23505') return { created: false, oid: null };
    throw error;
  }
  const row = /** @type {Record<string, unknown> | undefined} */ (
    (await admin.query('SELECT oid::text AS oid FROM pg_database WHERE datname = $1', [database]))
      .rows[0]
  );
  return { created: true, oid: row === undefined ? null : String(row['oid']) };
}

/**
 * ‏`WL-641`: يُثبِتُ قبلَ `COMMIT` أنّ وصلةَ الإدارةِ حيّةٌ وما تزالُ تُمسِكُ قفلَ `WL-627` (‏كانَ «حتى النهاية» عقداً
 * غيرَ مفحوص: موتُ الوصلةِ أو إنهاؤها بحدِّ خمولٍ يُحرِّرُه بصمت). يرفعُ `RESTORE_TARGET_LOCK_LOST` فلا يُرسَلُ `COMMIT`.
 * مُصدَّرةٌ لاختبارِ شرطِها مباشرةً (‏مراجعةُ `WL-641`، S-1: إنهاءُ الوصلةِ لا يختبرُ الشرطَ نفسَه).
 * @param {import('pg').PoolClient | import('pg').Client} admin
 * @param {string} database
 */
export async function assertTargetLock(admin, database) {
  /** @type {{ rows: Array<{ held: boolean }> }} */
  let result;
  try {
    result = await admin.query(
      /** @type {import('pg').QueryConfig} */ (
        /** @type {unknown} */ ({
          text: `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks
            WHERE pid = pg_catalog.pg_backend_pid() AND locktype = 'advisory' AND granted AND objsubid = 2
              AND classid = $1::bigint::oid
              AND objid = (pg_catalog.hashtext($2)::bigint & 4294967295)::oid) AS held`,
          values: [TARGET_LOCK_CLASS, database],
          query_timeout: STEP_TIMEOUT_MS,
        })
      ),
    );
  } catch (error) {
    throw new RestoreError(
      RESTORE_ERRORS.TARGET_LOCK_LOST,
      `تعذّرَ التحقّقُ من قفلِ الهدفِ قبلَ COMMIT (${describe(error)}): وصلةُ الإدارةِ فُقِدَت فالحجزُ غيرُ مضمون. لا COMMIT: الهدفُ كما كان.`,
    );
  }
  if (result.rows[0]?.held !== true) {
    throw new RestoreError(
      RESTORE_ERRORS.TARGET_LOCK_LOST,
      `قفلُ الهدفِ ${database} غيرُ ممسوكٍ قبلَ COMMIT: لا COMMIT: الهدفُ كما كان.`,
    );
  }
}

/**
 * ‏`WL-627`: يحجزُ اسمَ الهدفِ لهذه الاستعادةِ وحدَها حتى نهايتِها (‏قفلٌ استشاريٌّ على مستوى الجلسةِ في قاعدةِ
 * الإدارة). استعادتان متزامنتان إلى الاسمِ نفسِه كانتا تُنشئانِ وتحذفانِ قاعدةَ إحداهما الأخرى.
 * @param {import('pg').PoolClient} admin
 * @param {string} database
 */
async function lockTarget(admin, database) {
  // ‏`WL-637`: حدودُ TCP للخادمِ قبلَ القفل — موتُ هذه الوصلةِ بصمتٍ يُحرِّرُه خلالَ حدِّها لا بعدَ keepalive النظام.
  for (const statement of SERVER_TCP_LIMITS) await admin.query(statement);
  for (const statement of ADMIN_SESSION_NEUTRAL) await admin.query(statement);
  await admin.query(`SET lock_timeout = '${TARGET_LOCK_TIMEOUT}'`);
  try {
    await admin.query(
      /** @type {import('pg').QueryConfig} */ (
        /** @type {unknown} */ ({
          text: 'SELECT pg_catalog.pg_advisory_lock($1, pg_catalog.hashtext($2))',
          values: [TARGET_LOCK_CLASS, database],
          // ‏حدُّ العميلِ فوقَ حدِّ القفلِ عندَ الخادم: انتظارٌ مشروعٌ لاستعادةٍ أخرى لا يُقطَع، والصامتُ يُقطَع.
          query_timeout: TARGET_LOCK_TIMEOUT_MS + STEP_TIMEOUT_MS,
        })
      ),
    );
  } catch (error) {
    const code = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (error))['code'];
    if (code === '55P03') {
      throw new RestoreError(
        RESTORE_ERRORS.TARGET_BUSY,
        `استعادةٌ أخرى إلى ${database} جاريةٌ منذُ أكثرَ من ${TARGET_LOCK_TIMEOUT}؛ الهدفُ لم يُلمَس.`,
      );
    }
    throw error;
  }
  await admin.query('RESET lock_timeout');
}

/**
 * @param {import('./lib/psql-session.mjs').Queryable} pool
 * @returns {Promise<{ hasState: boolean, hasLedger: boolean }>}
 */
async function targetContents(pool) {
  const [schemaResult, ledgerResult] = await Promise.all([
    pool.query('SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS present', [
      STATE_SCHEMA,
    ]),
    pool.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${MIGRATION_LEDGER}`]),
  ]);
  const schemaRow = /** @type {Record<string, unknown> | undefined} */ (schemaResult.rows[0]);
  const ledgerRow = /** @type {Record<string, unknown> | undefined} */ (ledgerResult.rows[0]);
  return {
    hasState: schemaRow?.['present'] === true,
    hasLedger: ledgerRow?.['present'] === true,
  };
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describe(error) {
  if (error instanceof Error) {
    const code = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (error))['code'];
    return typeof code === 'string' ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

/**
 * ‏`WL-597`: يقرأُ علاماتِ السياجِ في الهدفِ داخلَ معاملةِ المحو. مخطّطُ `fence` ⇒ مُسيَّج. وقادحُ
 * أحداثٍ `xf_*`، أو دفترٌ يقولُ إنّ هجرةَ السياجِ طُبِّقت، بلا مخطّطِ `fence` ⇒ لا يُوثَقُ بالفحص.
 * وأيُّ خطأٍ في القراءة ⇒ رفضٌ مغلَق. **قراءةٌ وحدَها، فلا تُغلقُ سباقاً:** الإغلاقُ في `claimFenceName`.
 * @param {import('./lib/psql-session.mjs').Queryable} client
 * @returns {Promise<void>}
 */
async function refuseFencedTarget(client) {
  /** @type {{ schema: boolean, triggers: string[], ledgerFence: boolean }} */
  let found;
  try {
    const markers = await client.query(
      `SELECT to_regnamespace($1) IS NOT NULL AS schema,
              ARRAY(SELECT evtname::text FROM pg_catalog.pg_event_trigger
                    WHERE evtname LIKE 'xf\\_%' ORDER BY 1) AS triggers,
              to_regclass($2) IS NOT NULL AS ledger`,
      [FENCE_SCHEMA, `public.${MIGRATION_LEDGER}`],
    );
    const row = /** @type {Record<string, unknown>} */ (markers.rows[0]);
    let ledgerFence = false;
    if (row['ledger'] === true) {
      const applied = await client.query(
        `SELECT EXISTS (SELECT 1 FROM public.${quoteIdent(MIGRATION_LEDGER)} WHERE version >= $1) AS fenced`,
        [FENCE_MIGRATION_VERSION],
      );
      ledgerFence = /** @type {Record<string, unknown>} */ (applied.rows[0])['fenced'] === true;
    }
    found = {
      schema: row['schema'] === true,
      triggers: /** @type {string[]} */ (row['triggers']),
      ledgerFence,
    };
  } catch (error) {
    throw new RestoreError(
      RESTORE_ERRORS.FENCE_CHECK_FAILED,
      `تعذّرَ فحصُ السياجِ في الهدف؛ لا محوَ بلا فحص: ${describe(error)}`,
    );
  }
  if (found.schema) {
    throw new RestoreError(
      RESTORE_ERRORS.TARGET_FENCED,
      'قاعدةُ الهدفِ مُسيَّجة (‏مخطّطُ fence موجود)؛ --force لا يمحو قاعدةً مُسيَّجةً في أيِّ حال. انزعِ السياجَ أوّلاً بمسارِ الاسترداد/الهجرةِ الموثَّق (‏docs/RECOVERY.md)، أو استعِدْ إلى قاعدةٍ نظيفةٍ جديدة.',
    );
  }
  if (found.triggers.length > 0 || found.ledgerFence) {
    throw new RestoreError(
      RESTORE_ERRORS.FENCE_CHECK_FAILED,
      `علاماتُ سياجٍ بلا مخطّطِ fence (${[
        ...found.triggers.map((name) => `قادح ${name}`),
        ...(found.ledgerFence ? [`دفترٌ فيه الهجرة ${FENCE_MIGRATION_VERSION} أو بعدها`] : []),
      ].join('، ')})؛ حالٌ لا يُوثَقُ بفحصِها فلا محو.`,
    );
  }
}

/**
 * ‏`WL-597`: يحجزُ اسمَ `fence` في الهدفِ حتى تُلتزَمَ معاملةُ المحو. كلُّ إنشاءٍ للسياجِ يبدأُ بـ
 * `CREATE SCHEMA fence` (‏هجرةُ 0024، أو `pg_restore` لنسخةٍ مُسيَّجة، أو يدوياً)، أو بإعادةِ تسميةِ
 * مخطّطٍ إليه، وكلاهما صفٌّ في `pg_namespace` بفهرسٍ فريدٍ على الاسم. فإنشاءُ المخطّطِ هنا:
 *   - إن كانَ إنشاءٌ آخرُ **غيرُ مُلتزَمٍ** سبقَه ⇒ ينتظرُه هنا؛ فإن التُزِمَ ⇒ `23505` ⇒ رفض، وإن
 *     تراجعَ ⇒ يمضي.
 *   - وإن سبقَ هو ⇒ ينتظرُ كلُّ إنشاءٍ آخرَ التزامَ هذه المعاملة؛ والمحوُ فيها، فلا محوَ بعدَ سياج.
 * ويُحذَفُ المخطّطُ الفارغُ قبلَ الالتزامِ فلا يبقى منه أثر. **حدّه:** ما بعدَ الالتزامِ (‏أثناءَ
 * `pg_restore`) خارجَه، وsuperuser يعدّلُ الكتالوجَ مباشرةً خارجَه (‏`T-OWN-04`).
 * @param {import('./lib/psql-session.mjs').Queryable} client
 * @returns {Promise<void>}
 */
async function claimFenceName(client) {
  try {
    await client.query(`CREATE SCHEMA ${quoteIdent(FENCE_SCHEMA)}`);
  } catch (error) {
    const code = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (error))['code'];
    if (code === '23505' || code === '42P06') {
      throw new RestoreError(
        RESTORE_ERRORS.TARGET_FENCED,
        'أُنشئَ مخطّطُ fence في الهدفِ أثناءَ الفحص؛ --force لا يمحو قاعدةً مُسيَّجة.',
      );
    }
    throw new RestoreError(
      RESTORE_ERRORS.FENCE_CHECK_FAILED,
      `تعذّرَ حجزُ اسمِ fence في الهدف؛ لا محوَ بلا حجز: ${describe(error)}`,
    );
  }
}

/**
 * @param {import('./lib/psql-session.mjs').Queryable} pool
 * @param {string} stagingTable الدفترُ المرحليُّ — في `state` حتّى يُركَّب، ولا يُعَدُّ جدولَ حالة.
 * @returns {Promise<Record<string, number>>}
 */
async function readRowCounts(pool, stagingTable) {
  const namesResult = await pool.query(
    `SELECT c.relname
     FROM pg_class AS c
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind = 'r' AND c.relname <> $2
     ORDER BY c.relname`,
    [STATE_SCHEMA, stagingTable],
  );
  /** @type {Record<string, number>} */
  const counts = {};
  for (const row of namesResult.rows) {
    const name = String(/** @type {Record<string, unknown>} */ (row)['relname']);
    const result = await pool.query(
      `SELECT count(*)::bigint AS count FROM ${quoteIdent(STATE_SCHEMA)}.${quoteIdent(name)}`,
    );
    const countRow = /** @type {Record<string, unknown> | undefined} */ (result.rows[0]);
    counts[name] = Number(countRow?.['count']);
  }
  return counts;
}

/**
 * ‏`WL-614`: كانت تُقرأُ من الدفترِ المرحليِّ قبلَ تركيبِه. ‏`WL-627`: من الدفترِ المُركَّبِ نفسِه داخلَ المعاملة —
 * لا يُرى قبلَ `COMMIT`، فالترتيبُ داخلَها لا يكشفُ شيئاً، والمتحقَّقُ منه صارَ ما يُلتزَم.
 * @param {import('./lib/psql-session.mjs').Queryable} pool
 * @param {string} ledgerRelation اسمٌ مؤهَّلٌ مُقتبَس.
 * @returns {Promise<number>}
 */
async function migrationVersion(pool, ledgerRelation) {
  const result = await pool.query(
    `SELECT COALESCE(max(version), 0)::integer AS version
     FROM ${ledgerRelation}`,
  );
  const row = /** @type {Record<string, unknown> | undefined} */ (result.rows[0]);
  return Number(row?.['version']);
}

/**
 * @param {Record<string, number>} expected
 * @param {Record<string, number>} actual
 * @returns {boolean}
 */
function sameCounts(expected, actual) {
  const expectedNames = Object.keys(expected).sort();
  const actualNames = Object.keys(actual).sort();
  return (
    expectedNames.length === actualNames.length &&
    expectedNames.every(
      (name, index) => name === actualNames[index] && expected[name] === actual[name],
    )
  );
}

/**
 * يختار `pg_restore` ويرفض ما إصداره أقدم من الخادم الذي أنشأ النسخة.
 * @param {string} dumpServerVersion إصدار الخادم المسجّل في بيان النسخة.
 * @returns {Promise<string>}
 */
export async function resolveVerifiedRestoreTool(dumpServerVersion) {
  try {
    const toolPath = pgRestore();
    const clientVersion = await readToolVersion(toolPath);
    assertClientNotOlder({ toolPath, clientVersion, serverVersion: dumpServerVersion });
    return toolPath;
  } catch (error) {
    throw new RestoreError(
      RESTORE_ERRORS.TOOL_UNUSABLE,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * @typedef {object} RestoreOutcome
 * @property {number} durationMs
 * @property {boolean} created
 * @property {'VERIFIED' | 'DATA_ONLY' | 'NO_DIGEST'} contentVerification
 * @property {number} contentVerifyMs
 * @property {import('./backup.mjs').BackupManifest} manifest البيانُ الذي تحقّقت الاستعادةُ منه (‏`WL-614`).
 */

/**
 * @param {RestoreOptions} options
 * @param {string} databaseUrl
 * @returns {Promise<RestoreOutcome>}
 */
export async function restoreBackup(options, databaseUrl) {
  const url = requireDatabaseUrl(databaseUrl);
  adminHeartbeatMs(ADMIN_IDLE_TIMEOUT_MS); // ‏`WL-662`: يرفضُ حدَّ خمولٍ دونَ الأدنى قبلَ أيِّ قراءةٍ أو وصلة.
  if (!fs.existsSync(options.dumpPath)) {
    throw new BackupError(BACKUP_ERRORS.FILE_MISSING, `ملف النسخة غير موجود: ${options.dumpPath}`);
  }
  // ‏`WL-614` (‏`LIVE-78/ARCHIVE-TOCTOU`): يُقرأُ الأرشيفُ **مرّةً واحدة** إلى نسخةٍ خاصّةٍ يُحسَبُ sha256 على
  // بايتاتِها، و`pg_restore` يقرأُ تلك النسخةَ لا `dumpPath`. كانَ التحقّقُ على المسارِ ثمّ يُعيدُ
  // `pg_restore` قراءتَه بعدَ نافذة، فأرشيفٌ يُستبدَلُ فيها يُستعادُ ببيانٍ شرعيٍّ ويُعلَنُ `[RESTORE_OK]`.
  const verified = await snapshotVerifiedArchive(options.dumpPath);
  try {
    return await restoreVerifiedArchive(options, url, verified);
  } finally {
    verified.cleanup();
  }
}

/**
 * ‏`WL-624` (‏`LIVE-78`): هل يحوي الأرشيفُ مخطّطَ `fence`؟ وهل فيه ما يُصدِرُ تحكّماً بالمعاملات؟ يُقرأُ فهرسُ
 * الأرشيفِ (‏`pg_restore --list`) من النسخةِ الخاصّةِ المتحقَّقِ منها نفسِها. الكائناتُ الكبيرةُ (‏`BLOB`/
 * `LARGE OBJECT`) يُصدِرُ لها `pg_restore` في خرجِه النصّيِّ `BEGIN`/`COMMIT` خاصّةً بها، فتلتزمُ ما قبلَها
 * من معاملةِ الاستعادة — فتُرفَضُ قبلَ اللمس. (‏نسخُ `scripts/backup.mjs` بـ`--schema` لا يحويها أصلاً.)
 * @param {string} restoreTool
 * @param {string} archivePath
 * @returns {Promise<{ hasFence: boolean, entries: number }>}
 */
async function readArchiveToc(restoreTool, archivePath) {
  const result = await runCapture(restoreTool, ['--list', archivePath]);
  if (result.code !== 0) {
    throw new RestoreError(
      RESTORE_ERRORS.COMMAND_FAILED,
      `فشل pg_restore --list برمز ${result.code}: ${result.stderr.trim()}`,
    );
  }
  const entries = result.stdout.split('\n').filter((line) => /^\d+;/.test(line));
  if (entries.some((line) => /\s(BLOB|BLOBS|LARGE OBJECT|BLOB METADATA)\s/.test(line))) {
    throw new RestoreError(
      RESTORE_ERRORS.ARCHIVE_UNSUPPORTED,
      'الأرشيفُ يحوي كائناتٍ كبيرة (‏BLOB)؛ خرجُ pg_restore لها يحملُ BEGIN/COMMIT خاصّةً يكسرُ ذرّيّةَ المعاملةِ الواحدة. الهدفُ لم يُلمَس.',
    );
  }
  return {
    hasFence: entries.some((line) => new RegExp(`\\sSCHEMA - ${FENCE_SCHEMA}(\\s|$)`).test(line)),
    entries: entries.length,
  };
}

/**
 * ‏`WL-624` (‏`LIVE-78`): المعاملةُ الواحدةُ تمسكُ قفلاً لكلِّ كائنٍ تُنشئُه أو تمحوه حتّى `COMMIT`، وجدولُ الأقفالِ
 * مشتركٌ في العنقود (‏`max_locks_per_transaction × (max_connections + max_prepared_transactions)`). نفادُه
 * (‏`53200`) لا يُسقِطُ الاستعادةَ وحدَها — يُسقِطُ **جلساتٍ أخرى** (‏مقيسٌ في `WL-603`). فيُقدَّرُ الطلبُ قبلَ أيِّ
 * لمسٍ وتُرفَضُ الاستعادةُ إن تجاوزَ **نصفَ** السعة؛ **لا يُرفَعُ أيُّ إعدادٍ في الخادم** (‏قرارُ `WL-606`).
 * التقدير: 4 لكلِّ مدخلٍ في فهرسِ الأرشيف + 3 لكلِّ علاقةٍ في `state` تُمحى. مقيسٌ على مخطّطِ XUUX
 * (‏557 مدخلاً، 162 علاقةً): الفعليُّ 2151 قفلاً قبيلَ `COMMIT` والتقديرُ 2714 — حدٌّ أعلى لا تقديرٌ دقيق.
 */
export const LOCKS_PER_ARCHIVE_ENTRY = 4;
export const LOCKS_PER_WIPED_RELATION = 3;

/**
 * @param {import('./lib/psql-session.mjs').Queryable} session
 * @param {number} archiveEntries
 * @param {boolean} force
 * @returns {Promise<void>}
 */
async function refuseLockExhaustion(session, archiveEntries, force) {
  const found = await session.query(
    `SELECT pg_catalog.current_setting('max_locks_per_transaction')::int AS per_tx,
            pg_catalog.current_setting('max_connections')::int AS connections,
            pg_catalog.current_setting('max_prepared_transactions')::int AS prepared,
            (SELECT count(*)::int FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1) AS wiped`,
    [STATE_SCHEMA],
  );
  const row = /** @type {Record<string, number>} */ (found.rows[0]);
  const capacity = Number(row['per_tx']) * (Number(row['connections']) + Number(row['prepared']));
  const needed =
    LOCKS_PER_ARCHIVE_ENTRY * archiveEntries +
    (force ? LOCKS_PER_WIPED_RELATION * Number(row['wiped']) : 0);
  if (needed > capacity / 2) {
    throw new RestoreError(
      RESTORE_ERRORS.LOCK_CAPACITY,
      `الاستعادةُ معاملةٌ واحدةٌ تحتاجُ نحوَ ${needed} قفلاً (‏${archiveEntries} مدخلاً في الأرشيف)، وسعةُ جدولِ الأقفالِ المشتركِ ${capacity} (‏max_locks_per_transaction × (max_connections + max_prepared_transactions)). تجاوزُ نصفِها يُعرِّضُ جلساتٍ أخرى لـ53200؛ فلا لمس: الهدفُ كما كان. لا تُرفَعُ الإعداداتُ من هذه الأداة (‏docs/RECOVERY.md).`,
    );
  }
}

/**
 * @param {string} executable
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCapture(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/**
 * يختار `psql` ويرفض ما إصداره أقدم من الخادم الذي أنشأ النسخة (‏كـ`pg_restore`).
 * @param {string} dumpServerVersion
 * @returns {Promise<string>}
 */
export async function resolveVerifiedPsqlTool(dumpServerVersion) {
  try {
    const toolPath = psqlTool();
    const clientVersion = await readToolVersion(toolPath);
    assertClientNotOlder({ toolPath, clientVersion, serverVersion: dumpServerVersion });
    return toolPath;
  } catch (error) {
    throw new RestoreError(
      RESTORE_ERRORS.TOOL_UNUSABLE,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * ‏`WL-624` (‏`LIVE-78`): حالةُ المعاملةِ عندَ الخادمِ بعدَ أن فقدَت الأداةُ الجلسة. `in progress` يعني أنّ
 * الخلفيّةَ لم تُنهِ بعد (‏تُجهِضُها عندَ اكتشافِ انقطاعِ العميل)؛ يُنتظَرُ حسمُها حتى المهلة.
 * @param {string} targetUrl
 * @param {string} xid
 * @returns {Promise<string | null>}
 */
async function settleTransaction(targetUrl, xid) {
  // ‏`WL-629`: وصلةُ الحسمِ نفسُها بحدٍّ — شبكةٌ صامتةٌ لا تُعلِّقُها.
  const probe = new pg.Client({
    connectionString: targetUrl,
    connectionTimeoutMillis: SETTLE_TIMEOUT_MS,
    query_timeout: SETTLE_TIMEOUT_MS,
  });
  probe.on('error', () => undefined);
  try {
    await probe.connect();
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    for (;;) {
      const row = /** @type {Record<string, unknown> | undefined} */ (
        (await probe.query('SELECT pg_catalog.pg_xact_status($1::xid8) AS s', [xid])).rows[0]
      );
      const status = row?.['s'] === null || row?.['s'] === undefined ? null : String(row['s']);
      if (status !== 'in progress' || Date.now() > deadline) return status;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } catch {
    return null;
  } finally {
    await probe.end().catch(() => undefined);
  }
}

/**
 * ‏`WL-624` (‏`LIVE-78`): يُحوِّلُ إخفاقاً داخلَ المعاملةِ إلى خطأٍ مسمّى. `RestoreError` يمرُّ كما هو؛ وغيرُه
 * (‏سقوطُ عبارةٍ من خرجِ `pg_restore`، أو انقطاعُ الجلسة) ⇒ `RESTORE_COMMAND_FAILED`.
 * @param {unknown} error
 * @param {PsqlSession} session
 * @returns {Error}
 */
function namedFailure(error, session) {
  if (error instanceof RestoreError || error instanceof BackupError) return error;
  const context = /CONTEXT:\s+([^\n]*)/.exec(session.stderr);
  return new RestoreError(
    RESTORE_ERRORS.COMMAND_FAILED,
    `فشلت استعادةُ pg_restore داخلَ المعاملة (${describe(error)})${context === null ? '' : ` [${String(context[1])}]`} — لا COMMIT: الهدفُ كما كان.`,
  );
}

/**
 * @param {RestoreOptions} options
 * @param {string} url
 * @param {import('./backup.mjs').VerifiedArchive} verified
 * @returns {Promise<RestoreOutcome>}
 */
async function restoreVerifiedArchive(options, url, verified) {
  const { manifest, archivePath } = verified;
  // ‏`WL-606`: بصمةٌ تالفةٌ أو غيرُ مدعومةٍ رُفضت في `snapshotVerifiedArchive` أعلاه، وغيابُها يُرفَضُ هنا — كلاهما
  // قبلَ لمسِ الهدف. الاستعادةُ بلا دليلِ محتوى قرارٌ صريحٌ للمشغّل لا افتراض.
  if (manifest.contentDigest === undefined && options.allowUnverified !== true) {
    throw new RestoreError(
      RESTORE_ERRORS.DIGEST_MISSING,
      'النسخةُ بلا بصمةِ محتوى (‏أُخذت قبلَ WL-606)؛ لا يمكنُ إثباتُ أنّ المستعادَ يطابقُها. الهدفُ لم يُلمَس. لاستعادتِها بلا تحقّقِ محتوى صرّحْ بـ--allow-unverified، والنتيجةُ تُعلَنُ [RESTORE_UNVERIFIED] لا [RESTORE_OK].',
    );
  }
  // إصدار الأداة يُفحص قبل اللمس: عميلٌ أقدم من النسخة يترك قاعدةً ناقصة تُظنّ
  // مستعادة، وذلك أسوأ من الفشل المعلن. و«قبل اللمس» حرفيّاً (‏`WL-590`): قبل إنشاء
  // الهدف وقبل محو `--force`. و`psql` (‏`WL-624`) كذلك: هو حاملُ المعاملة.
  const restoreTool = await resolveVerifiedRestoreTool(manifest.databaseVersion);
  const psql = await resolveVerifiedPsqlTool(manifest.databaseVersion);
  const toc = await readArchiveToc(restoreTool, archivePath);
  // ‏`WL-637`: حدُّ اتّصالٍ وحدُّ عبارةٍ وkeepalive للمقبس؛ وحدودُ الخادمِ في `lockTarget`.
  const adminPool = new pg.Pool({
    connectionString: administrationUrl(url),
    max: 1,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: STEP_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  adminPool.on('error', () => undefined);
  /** @type {import('pg').PoolClient} */
  let admin;
  try {
    admin = await adminPool.connect();
  } catch (error) {
    await adminPool.end().catch(() => undefined);
    // ‏غيرُ الحدِّ (‏رفضُ اتّصال، مصادقة…) يمرُّ كما كان.
    const timedOut =
      error instanceof Error &&
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (error))['code'] ===
        undefined &&
      /timeout/iu.test(error.message);
    if (!timedOut) throw error;
    throw new RestoreError(
      RESTORE_ERRORS.ADMIN_UNREACHABLE,
      `تعذّرَ الاتّصالُ بقاعدةِ الإدارةِ خلالَ ${CONNECT_TIMEOUT_MS} ms (${describe(error)}) — الهدفُ لم يُلمَس.`,
    );
  }
  admin.on('error', () => undefined);
  /** @type {NodeJS.Timeout | undefined} */
  let heartbeat;
  try {
    // ‏`WL-660`: بنيةٌ من إصدارٍ رئيسيٍّ آخرَ تُرفَضُ **قبلَ اللمس** (‏كانَ الرفضُ بعدَ تحميلِ الأرشيفِ كلِّه)، أو تُقبَلُ
    // بإذنٍ صريحٍ فتُتحقَّقُ البياناتُ وحدَها — مسارُ الترقيةِ المعتادُ بالنسخِ والاستعادة لا يُغلَقُ ولا يُعلَنُ تحقّقاً كاملاً.
    // ‏`WL-662`: إصدارُ الخادمِ أوّلاً وقبلَ أيِّ `SET` — ‏PG < 14 كانَ يفشلُ بـ`42704` على `idle_session_timeout`
    // بلا تشخيص، و15 كانَ يُعلِنُ `[RESTORE_OK]` لمخطّطٍ يستعملُ `pg_auth_members.set_option` الغائبَ فيه (‏مقيس).
    const targetMajor = assertSupportedServer(
      (await admin.query(`SELECT pg_catalog.current_setting('server_version_num') AS v`)).rows[0]?.[
        'v'
      ],
      (_code, message) => new RestoreError(RESTORE_ERRORS.SERVER_UNSUPPORTED, message),
    );
    const sourceMajor = manifest.contentDigest?.structure?.serverMajor;
    if (
      sourceMajor !== undefined &&
      options.allowCrossMajorStructure !== true &&
      targetMajor !== sourceMajor
    ) {
      throw crossMajorError(sourceMajor, targetMajor);
    }
    await lockTarget(admin, options.database);
    // ‏`WL-654`: حدٌّ عندَ الخادمِ لعميلٍ غائب (‏انظرْ `ADMIN_IDLE_TIMEOUT_MS`) — النبضةُ قبلَ الضبط، ونبضةٌ واحدةٌ معلّقةٌ على الأكثر.
    /** @type {Promise<unknown> | null} */
    let beating = null;
    heartbeat = setInterval(() => {
      if (beating !== null) return;
      beating = admin
        .query(
          /** @type {import('pg').QueryConfig} */ (
            /** @type {unknown} */ ({ text: 'SELECT 1', query_timeout: STEP_TIMEOUT_MS })
          ),
        )
        .catch(() => undefined)
        .finally(() => {
          beating = null;
        });
    }, adminHeartbeatMs(ADMIN_IDLE_TIMEOUT_MS));
    heartbeat.unref();
    await admin.query(`SET idle_session_timeout = '${ADMIN_IDLE_TIMEOUT_MS}ms'`);
    const { created, oid } = await ensureDatabase(admin, options.database);
    const targetUrl = urlForDatabase(url, options.database);
    try {
      return await restoreInOneTransaction(options, targetUrl, verified, {
        restoreTool,
        psql,
        hasFence: toc.hasFence,
        archiveEntries: toc.entries,
        created,
        assertTargetLock: () => assertTargetLock(admin, options.database),
      });
    } catch (error) {
      // ‏`WL-624`: هدفٌ أنشأته هذه الاستعادةُ ثمّ فشلت ⇒ يُحذَفُ فيعودُ «كما كان» (‏غائباً). ‏`WL-627`: **عندَ فشلٍ
      // مُثبَتٍ وحدَه** — ‏`RESTORE_COMMIT_OUTCOME_UNKNOWN` قد يكونُ التزاماً (‏مقيسٌ: `pg_xact_status = committed`
      // والقاعدةُ محذوفة)، فلا يُحذَف. ويُحذَفُ بـ`oid` الذي أنشأناه لا بالاسمِ وحدَه. ‏`DROP DATABASE` بلا `FORCE`:
      // إن اتّصلَ به أحدٌ في الأثناءِ بقيَ.
      const unknown =
        error instanceof RestoreError && error.code === RESTORE_ERRORS.COMMIT_OUTCOME_UNKNOWN;
      if (created && oid !== null && !unknown) {
        // ‏`WL-637` (‏مراجعةُ B، B1): الحذفُ على وصلةِ الإدارةِ نفسِها — إن كانت صامتةً انتظرَ حدَّ الخطوةِ كاملاً (‏مقيس: 40 ث
        // بحدِّ 15 ث) وبقيت القاعدةُ ورسالةُ «الهدفُ كما كان» كاذبة. الآنَ بميزانيّةٍ واحدةٍ للفحصِ والحذف، وإن لم يُؤكَّد الحذفُ قيلَ ذلك صراحةً.
        const dropError = await dropCreatedTarget(admin, options.database, oid).then(
          () => null,
          (/** @type {unknown} */ e) => e,
        );
        if (dropError !== null) {
          // ‏إعادةُ المراجعة C: L-2 — رمزُ الخطأِ الأصليُّ يبقى (‏`BackupError` أيضاً)؛ L-1 — يُنزَعُ «الهدفُ كما كان» من
          // الرسالةِ الداخليّةِ فلا تتناقض؛ M-2 — مهلةُ العميلِ لا تُلغي `DROP` عندَ الخادم، فالحذفُ «لم يُؤكَّد» لا «لم يقع».
          const code =
            (error instanceof RestoreError || error instanceof BackupError) &&
            typeof error.code === 'string'
              ? error.code
              : RESTORE_ERRORS.COMMAND_FAILED;
          const inner = (error instanceof Error ? error.message : String(error))
            .replace(/\s*[—:]?\s*(?:ف)?الهدفُ كما كانَ?(?: بالضبط)?\.?/gu, '')
            .trim();
          throw new RestoreError(
            code,
            `${inner} — لكنّ قاعدةَ الهدفِ «${options.database}» أنشأتْها هذه الاستعادةُ وتعذّرَ تأكيدُ حذفِها (${describe(dropError)}): قد تكونُ باقيةً بمحتوىً جزئيٍّ أو فارغة (‏كانت غائبة)؛ تحقّقْ من وجودِها، فإن بقيت فافحصْها واحذفْها يدوياً.`,
          );
        }
      }
      throw error;
    }
  } finally {
    clearInterval(heartbeat);
    await closeAdmin(adminPool, admin);
  }
}

/**
 * ‏`WL-637`: إغلاقُ وصلةِ الإدارةِ بحدّ. ‏`release(true)` يُرسِلُ Terminate ثمّ FIN وينتظرُ إغلاقَ الطرفِ الآخر؛ على شبكةٍ
 * صامتةٍ لا يأتي (‏مقيس: FIN-WAIT-1 والعمليّةُ لا تخرج). بعدَ الحدِّ يُهدَمُ المقبسُ محلّياً؛ تحريرُ القفلِ عندَ الخادمِ
 * حينئذٍ لحدودِه (‏`SERVER_TCP_LIMITS`) لا لنا.
 * @param {import('pg').Pool} pool
 * @param {import('pg').PoolClient} client
 */
async function closeAdmin(pool, client) {
  /** @type {{ stream?: { destroy: () => void, destroyed?: boolean } } | undefined} */
  const connection = /** @type {any} */ (client).connection;
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const closed =
    connection?.stream?.destroyed === true
      ? Promise.resolve(true)
      : new Promise((resolve) => {
          /** @type {any} */ (client).once('end', () => resolve(true));
        });
  client.release(true);
  const ended = await Promise.race([
    Promise.all([closed, pool.end().catch(() => undefined)]).then(() => true),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ADMIN_CLOSE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (ended !== true) connection?.stream?.destroy();
}

/**
 * ‏`WL-627`: يحذفُ الهدفَ الذي أنشأته هذه الاستعادةُ — إن كانَ الاسمُ ما يزالُ لـ`oid` نفسِه.
 * ‏`WL-637`: الفحصُ والحذفُ معاً بميزانيّةٍ واحدة (‏`RESTORE_DROP_TIMEOUT_MS`، افتراضاً حدُّ الحسم 10 ث). مهلةُ العميلِ
 * لا تُلغي العبارةَ عندَ الخادم، فـ`DROP` قد يتمُّ بعدَها. وبينَ الفحصِ بالـ`oid` والحذفِ بالاسمِ نافذةٌ قائمةٌ منذُ
 * `WL-627` (‏إعادةُ المراجعة C، I-1): القفلُ الاستشاريُّ يستبعدُ الاستعاداتِ الأخرى وحدَها.
 * @param {import('pg').PoolClient} admin
 * @param {string} database
 * @param {string} oid
 */
async function dropCreatedTarget(admin, database, oid) {
  const deadline = performance.now() + DROP_CREATED_TIMEOUT_MS;
  /** @param {string} text @param {unknown[]} [values] */
  const bounded = (text, values = []) => {
    const left = Math.floor(deadline - performance.now());
    if (left <= 0) {
      return Promise.reject(new Error(`انقضت ميزانيّةُ الحذف (${DROP_CREATED_TIMEOUT_MS} ms)`));
    }
    return admin.query(
      /** @type {import('pg').QueryConfig} */ (
        /** @type {unknown} */ ({ text, values, query_timeout: left })
      ),
    );
  };
  const still = await bounded('SELECT 1 FROM pg_database WHERE datname = $1 AND oid = $2::oid', [
    database,
    oid,
  ]);
  if ((still.rowCount ?? 0) === 0) return;
  await bounded(`DROP DATABASE IF EXISTS ${quoteIdent(database)}`);
}

/**
 * عنوانُ جلسةِ psql: عنوانُ الهدفِ وحدودُ الاتّصالِ واسمُ التطبيق.
 * @param {string} targetUrl
 * @returns {URL}
 */
export function psqlSessionUrl(targetUrl) {
  const sessionUrl = new URL(targetUrl);
  // ‏`WL-641`: يُلحَقُ ما ينقصُ بنصِّ الاستعلامِ كما هو، بلا إعادةِ ترميزِه. ‏`URLSearchParams` كانَ يُعيدُ كتابتَه كلَّه
  // بـ`+` للفراغ وlibpq لا يفكُّ `+` ⇒ `options=-c%20x=y` في `DATABASE_URL` كانَ يُرفَض (‏مقيس:
  // `unrecognized configuration parameter "+…"`)؛ وإعادةُ كتابتِه بـ`%20` تُفسِدُ `+` حرفيّاً (‏مراجعةُ `WL-641`، N-3).
  const present = new Set(sessionUrl.searchParams.keys());
  const extra = /** @type {Array<[string, string]>} */ ([
    ['application_name', RESTORE_APPLICATION_NAME],
    ['keepalives', '1'],
    ['keepalives_idle', '10'],
    ['keepalives_interval', '5'],
    ['keepalives_count', '3'],
    ['tcp_user_timeout', String(TCP_USER_TIMEOUT_MS)],
    // ‏`WL-637` (‏مراجعةُ A، F6): حدُّ الاتّصالِ نفسُه لجلسةِ psql (‏libpq بالثواني، أدناه 2).
    ['connect_timeout', String(Math.max(2, Math.ceil(CONNECT_TIMEOUT_MS / 1000)))],
  ])
    // ‏اسمُ التطبيقِ يُفرَضُ دائماً (‏به تُرصَدُ الجلسة)؛ والبقيّةُ لا تطغى على ما ضبطَه المشغِّل.
    .filter(([key]) => key === 'application_name' || !present.has(key))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  const kept = sessionUrl.search
    .slice(1)
    .split('&')
    .filter((pair) => pair !== '' && !/^application_name(=|$)/u.test(pair));
  sessionUrl.search = [...kept, ...extra].join('&');
  return sessionUrl;
}

/** @type {Set<import('node:child_process').ChildProcess>} عمليّاتُ psql و`pg_restore` الحيّةُ — لمعالجِ الإشاراتِ في سطرِ الأوامر. */
const liveChildren = new Set();
/**
 * @template {import('node:child_process').ChildProcess} T
 * @param {T} child
 * @returns {T}
 */
function trackChild(child) {
  liveChildren.add(child);
  child.once('close', () => liveChildren.delete(child));
  return child;
}

/**
 * ‏`WL-643`: `SIGINT`/`SIGTERM`/`SIGHUP` لسطرِ الأوامر — يقتلُ psql و`pg_restore` الحيَّين ويمحو النسخةَ الخاصّةَ في
 * `os.tmpdir()` (‏`finally` لا يجري عندَ الإشارة فكانت النسخةُ — بياناتُ الدولةِ كلُّها — تبقى على القرص) ثمّ يخرجُ 128+n.
 * ‏`COMMIT` لم يُرسَل ⇒ الخادمُ يُجهِضُ المعاملةَ حينَ يرى الجلسةَ مقتولة؛ وإن كانَ أُرسِلَ فالنتيجةُ تُحسَمُ عندَ الخادم
 * لا هنا — والرسالةُ تقولُ ذلك. **حدٌّ معلَن:** قاعدةُ هدفٍ أنشأتْها هذه الاستعادةُ لا تُحذَفُ من معالجِ الإشارة (‏غيرُ متزامن).
 * @returns {void}
 */
function installSignalCleanup() {
  for (const [signal, code] of /** @type {const} */ ([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ])) {
    process.once(signal, () => {
      for (const child of liveChildren) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* خرجت */
        }
      }
      const leftover = cleanupLiveSnapshots();
      const wiped =
        leftover.length === 0
          ? 'ومُحيَت نسخةُ الأرشيفِ المؤقّتة.'
          : `⚠ ولم تُمحَ نسخةُ الأرشيفِ المؤقّتة (‏بياناتُ الدولة) — احذفْها يدوياً: ${leftover.join(' ')}.`;
      console.error(
        `⛔ [RESTORE_INTERRUPTED] ${signal}: أُوقِفَت الاستعادةُ ${wiped} إن كانَ COMMIT أُرسِلَ قبلَ الإشارةِ فالخادمُ هو من يحسمُ نتيجتَه — افحصِ الهدفَ قبلَ إعادةِ المحاولة.`,
      );
      process.exit(code);
    });
  }
}

/**
 * ‏`WL-624` (‏`LIVE-78`): **الاستعادةُ كلُّها معاملةٌ واحدة، و`COMMIT` هو الانتقالُ الوحيد.** الترتيب:
 *   ‏`BEGIN` ← رقمُ المعاملة ← فحصُ السياجِ والنظافة ← حجزُ `fence` ← المحو (‏`--force`) ← خرجُ `pg_restore`
 *   ← تحقّقٌ أنّ المعاملةَ لم تتبدّل ← التحقّقُ (‏البصمة، الأعداد، نسخةُ الهجرة) ← تركيبُ الدفتر ← `COMMIT`.
 * أيُّ إخفاقٍ قبلَ `COMMIT` — رفضٌ، أو سقوطُ `pg_restore` أو عبارةٍ من خرجِه، أو تحقّقٌ لا يطابق، أو موتُ
 * الأداةِ أو psql أو انقطاعُ الاتصال — ⇒ لا `COMMIT` يُرسَل ⇒ يُجهِضُ الخادمُ المعاملةَ والهدفُ كما كانَ
 * بالضبط. وبعدَ إرسالِ `COMMIT` بلا ردٍّ تُحسَمُ النتيجةُ من الخادمِ (‏`pg_xact_status`) لا تُفترَض.
 * @param {RestoreOptions} options
 * @param {string} targetUrl
 * @param {import('./backup.mjs').VerifiedArchive} verified
 * @param {{ restoreTool: string, psql: string, hasFence: boolean, archiveEntries: number, created: boolean, assertTargetLock: () => Promise<void> }} tools
 * @returns {Promise<RestoreOutcome>}
 */
async function restoreInOneTransaction(options, targetUrl, verified, tools) {
  const { manifest, archivePath } = verified;
  const sessionUrl = psqlSessionUrl(targetUrl);
  const child = trackChild(
    spawn(
      tools.psql,
      ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', sessionUrl.toString()],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    ),
  );
  const session = new PsqlSession(child);
  /** @type {import('node:child_process').ChildProcess | null} */
  let dumper = null;
  let commitSent = false;
  /** @type {string | null} */
  let xid = null;
  /** @type {string | null} */
  let backendPid = null;
  const started = process.hrtime.bigint();
  /** @type {'VERIFIED' | 'DATA_ONLY' | 'NO_DIGEST'} */
  let contentVerification = CONTENT_VERIFICATION.NO_DIGEST;
  let contentVerifyMs = 0;
  try {
    session.setStepTimeout(STEP_TIMEOUT_MS);
    session.write(
      '\\set VERBOSITY verbose\nSET client_min_messages = warning;\n' +
        `SET idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT_MS}ms';\n` +
        // ‏`WL-641`: قبلَ `BEGIN` الجلسةُ خارجَ معاملة؛ موروثُ `idle_session_timeout` لا يُنهيها بينَ عبارتَين.
        'SET idle_session_timeout = 0;\n' +
        SERVER_TCP_LIMITS.map((statement) => `${statement};\n`).join('') +
        // ‏`WL-654`: عبارةٌ لا تنتهي والعميلُ ماتَ ⇒ الخادمُ يكشفُ إغلاقَ المقبس (‏`pg_restore` لا يمسُّ هذا الإعداد).
        `${CLIENT_CHECK_STATEMENT};\n`,
    );
    await session.mark('BEGIN');
    const ident = await session.mark(null, `pg_catalog.pg_current_xact_id()::text`);
    xid = ident;
    // ‏`WL-654`: رقمُ الخلفيّةِ للتنبيهِ أدناه إن لم يُؤكَّدْ إجهاضُها.
    backendPid = await session.mark(null, 'pg_catalog.pg_backend_pid()::text');
    // فحصُ النظافةِ داخلَ المعاملة (‏كانَ قبلَها وحدَه): ‏`state` أو دفترٌ أُنشئا بينَ الفحصِ و`BEGIN` لا يُخلَطانِ بالمستعاد.
    const contents = await targetContents(session);
    if ((contents.hasState || contents.hasLedger) && !options.force) {
      throw new RestoreError(
        RESTORE_ERRORS.TARGET_NOT_CLEAN,
        'قاعدة الهدف ليست نظيفة: وُجد مخطّط state أو دفتر public.schema_migrations؛ أعد الطلب مع --force صراحةً.',
      );
    }
    await refuseLockExhaustion(session, tools.archiveEntries, options.force === true);
    // ‏`WL-597`: كلُّ هدفٍ مُسيَّجٍ يُرفَضُ قبلَ أيِّ محو، وحجزُ اسمِ `fence` يُمسَكُ حتى `COMMIT` (‏كانَ حتى
    // التزامِ المحوِ وحدَه، فنافذةُ ما بعدَه — التداخلُ C — مفتوحة؛ الآنَ لا «ما بعد» قبلَ الالتزام).
    await refuseFencedTarget(session);
    await claimFenceName(session);
    if (options.force) {
      // لا يُدخل اسمٌ من المستخدم هنا؛ الأسماءُ ثابتةٌ ومقتبسة.
      await session.query(`DROP SCHEMA IF EXISTS ${quoteIdent(STATE_SCHEMA)} CASCADE`);
      await session.query(`DROP TABLE IF EXISTS public.${quoteIdent(MIGRATION_LEDGER)}`);
    }
    // نسخةٌ مُسيَّجةٌ تُنشئُ `fence` بنفسِها: يُسقَطُ المحجوزُ (‏فارغ: `RESTRICT`) قبلَها، والصفُّ المحذوفُ غيرُ
    // المُلتزَمِ يُبقي كلَّ إنشاءٍ متزامنٍ منتظراً هذه المعاملة. وإلّا يُسقَطُ بعدَ التحقّق.
    if (tools.hasFence) await session.query(`DROP SCHEMA ${quoteIdent(FENCE_SCHEMA)} RESTRICT`);

    // خرجُ `pg_restore` النصّيُّ يُضَخُّ في الجلسةِ نفسِها؛ لا يُشغَّلُ على الهدفِ مباشرةً.
    const restoreProcess = trackChild(
      spawn(
        tools.restoreTool,
        ['--exit-on-error', '--no-owner', '--no-privileges', '--file', '-', archivePath],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
    dumper = restoreProcess;
    let restoreStderr = '';
    restoreProcess.stderr.setEncoding('utf8');
    restoreProcess.stderr.on('data', (chunk) => {
      restoreStderr += chunk;
    });
    const restoreExit = new Promise((resolve) => {
      restoreProcess.on('error', () => resolve(1));
      restoreProcess.on('close', (code) => resolve(code ?? 1));
    });
    // ‏`WL-654`: حدُّ خمولِ الخادمِ يُعادُ بعدَ مقدّمةِ `pg_restore` (‏التي تُصفِّرُه) — انظرْ `PUMP_IDLE_TX_TIMEOUT_MS`.
    const preamble = insertAfterPreamble(
      `SET idle_in_transaction_session_timeout = '${PUMP_IDLE_TX_TIMEOUT_MS}ms';`,
    );
    let preambleError = /** @type {Error | null} */ (null);
    preamble.on('error', (error) => {
      preambleError = error;
      child.kill('SIGKILL');
      restoreProcess.kill('SIGKILL');
    });
    restoreProcess.stdout.pipe(preamble).pipe(child.stdin, { end: false });
    // ‏الترتيبُ في مدخلِ psql: لا عبارةَ للأداةِ قبلَ آخرِ بايتٍ من خرجِ `pg_restore` — خروجُه لا يكفي، فالمحوِّلُ قد يُمسِكُ
    // بقيّةً بعدَه؛ يُنتظَرُ `end` المحوِّلِ (‏كلُّ ما فيه كُتِبَ في `child.stdin`) أو موتُ psql.
    const pumped = new Promise((resolve) => {
      preamble.on('end', resolve);
      preamble.on('error', resolve);
      void session.exited.then(resolve);
    });
    // ‏psql إن خرجَ (‏عبارةٌ سقطت) فلا قارئَ للأنبوب: يُقتَلُ `pg_restore` كي لا يعلقَ عليه.
    void session.exited.then(() => {
      preamble.unpipe();
      preamble.resume();
      restoreProcess.stdout.unpipe();
      restoreProcess.stdout.resume();
      restoreProcess.kill('SIGKILL');
    });
    // ‏`WL-637`: حارسُ توقّفِ الضخّ (‏انظرْ `PUMP_STALL_TIMEOUT_MS`).
    // ‏ساعةٌ رتيبة (‏مراجعةُ A F3 / B B5): قفزةُ ساعةِ الجدارِ لا تقتلُ ضخّاً سليماً.
    let lastProgress = performance.now();
    /** @type {number | null} */
    let stalledMs = null;
    let stalledOnBackpressure = false;
    const markProgress = () => {
      lastProgress = performance.now();
    };
    restoreProcess.stdout.on('data', markProgress);
    child.stdin.on('drain', markProgress);
    const stallWatch = setInterval(
      () => {
        const idle = Math.round(performance.now() - lastProgress);
        // ‏`WL-651`: ضغطُ الرجوعِ لم يعدْ معفيّاً بلا حدّ. psql لا يقرأُ مدخلَه ⇐ ينتظرُ ردَّ عبارة؛ فحدُّه حدُّ ردِّ العبارة
        // نفسُه (‏`RESTORE_STEP_TIMEOUT_MS`، كما لكلِّ عبارةٍ خارجَ الضخّ) لا رقمٌ جديد. كانَ: `pg_restore` يخرجُ وخرجُه
        // محبوسٌ في الأنبوب فلا `close` ولا حدّ، والهدفُ مقفولٌ بلا نهاية (‏مقيس: 5/5 معلّقةٌ عندَ انقسامِ `COPY `).
        const backpressure = child.stdin.writableNeedDrain;
        if (idle < (backpressure ? STEP_TIMEOUT_MS : PUMP_STALL_TIMEOUT_MS)) return;
        stalledMs = idle;
        stalledOnBackpressure = backpressure;
        clearInterval(stallWatch);
        // ‏psql أوّلاً: لا يُنهي COPY بما وصلَ ولا يُرسِلُ شيئاً بعدَه؛ ثمّ `pg_restore`.
        child.kill('SIGKILL');
        restoreProcess.kill('SIGKILL');
      },
      Math.min(1_000, PUMP_STALL_TIMEOUT_MS, STEP_TIMEOUT_MS),
    );
    const restoreCode = /** @type {number} */ (await restoreExit);
    await pumped;
    clearInterval(stallWatch);
    restoreProcess.stdout.off('data', markProgress);
    child.stdin.off('drain', markProgress);
    if (stalledMs !== null && stalledOnBackpressure) {
      throw new RestoreError(
        RESTORE_ERRORS.COMMAND_FAILED,
        `psql لم يقرأْ مدخلَه ${stalledMs} ms (‏حدُّ الخطوة ${STEP_TIMEOUT_MS} ms): الخادمُ لا يردُّ على عبارةٍ داخلَ الضخّ — قُتِلا بلا COMMIT: الهدفُ كما كان.`,
      );
    }
    if (stalledMs !== null) {
      throw new RestoreError(
        RESTORE_ERRORS.COMMAND_FAILED,
        `توقّفَ خرجُ pg_restore ${stalledMs} ms (‏حدُّ التوقّف ${PUMP_STALL_TIMEOUT_MS} ms) وpsql ينتظرُ المزيد — قُتِلا بلا COMMIT: الهدفُ كما كان.`,
      );
    }
    if (preambleError !== null) {
      throw new RestoreError(
        RESTORE_ERRORS.COMMAND_FAILED,
        `${/** @type {Error} */ (preambleError).message} — قُتِلا بلا COMMIT: الهدفُ كما كان.`,
      );
    }
    if (!session.alive) throw session.failure();
    if (restoreCode !== 0) {
      throw new RestoreError(
        RESTORE_ERRORS.COMMAND_FAILED,
        `فشل pg_restore برمز ${restoreCode}: ${restoreStderr.trim()}`,
      );
    }
    // أعادَ خرجُ `pg_restore` ضبطَ `search_path` فارغاً؛ عباراتُ ما بعدَه مؤهَّلةٌ كلُّها.
    const after = await session.mark(null, `pg_catalog.pg_current_xact_id()::text`);
    if (after !== ident) {
      // دفاعٌ ثانٍ بعدَ فهرسِ الأرشيف: خرجٌ فيه `COMMIT` أنهى المعاملةَ الأولى. ما قبلَه **قد التُزِم**.
      throw new RestoreError(
        RESTORE_ERRORS.COMMAND_FAILED,
        `تبدّلت معاملةُ الاستعادة أثناءَ pg_restore (${ident} ⇐ ${after}): خرجُه أنهى المعاملة، وما قبلَه قد التُزِم. افحصِ الهدفَ يدوياً (‏docs/RECOVERY.md).`,
      );
    }
    // ‏`WL-629`: خرجُ `pg_restore` صفّرَ حدَّ الخمول؛ يُعادُ قبلَ أيِّ انتظارٍ لعميل.
    await session.query(`SET idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT_MS}ms'`);
    const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
    if (!tools.hasFence) await session.query(`DROP SCHEMA ${quoteIdent(FENCE_SCHEMA)} RESTRICT`);

    const stagingRelation = `${STATE_SCHEMA}.${manifest.ledgerStagingTable}`;
    const ledgerFound = await session.query('SELECT to_regclass($1) IS NOT NULL AS present', [
      stagingRelation,
    ]);
    if (ledgerFound.rows[0]?.['present'] !== true) {
      throw new RestoreError(
        RESTORE_ERRORS.LEDGER_MISSING,
        `لا يحتوي الأرشيف على جدول دفتر الهجرات المرحلي ${manifest.ledgerStagingTable}. لا COMMIT: الهدفُ كما كان.`,
      );
    }
    // تركيبُ الدفترِ في المعاملةِ نفسِها (‏كانَ معاملةً ثانيةً بعدَ التحقّق — `WL-614`/`WL-615`). ‏`WL-627`:
    // **قبلَ التحقّق** لا بعدَه، ثمّ تُطلَقُ القيودُ المؤجَّلةُ كلُّها الآن (‏`SET CONSTRAINTS ALL IMMEDIATE`): كانَ
    // التحقّقُ يسبقُ خطوةً كاتبةً (‏التركيب — يُطلِقُ قوادحَ أحداثِ `ALTER TABLE`) ويسبقُ القوادحَ المؤجَّلةَ إلى
    // `COMMIT`، فمحتوىً بُدِّلَ بعدَ البصمةِ أُعلِنَ `[CONTENT_VERIFIED]` (‏مقيس). الآنَ ما يُتحقَّقُ منه هو ما
    // يُلتزَم: بعدَ البصمةِ لا عبارةٌ كاتبةٌ ولا قادحٌ مؤجَّلٌ معلَّق.
    await session.query(
      `ALTER TABLE ${quoteIdent(STATE_SCHEMA)}.${quoteIdent(manifest.ledgerStagingTable)} SET SCHEMA public`,
    );
    await session.query(
      `ALTER TABLE public.${quoteIdent(manifest.ledgerStagingTable)} RENAME TO ${quoteIdent(MIGRATION_LEDGER)}`,
    );
    try {
      await session.query('SET CONSTRAINTS ALL IMMEDIATE');
    } catch (error) {
      // قيدٌ مؤجَّلٌ يرفضُ ⇒ هو ما كانَ سيرفضُ `COMMIT` (‏`WL-624`)؛ يُطلَقُ الآنَ قبلَ التحقّقِ فيُسمّى باسمِه نفسِه.
      throw new RestoreError(
        RESTORE_ERRORS.COMMIT_FAILED,
        `رُفِضَ الالتزامُ بقيدٍ مؤجَّلٍ أُطلِقَ قبلَ التحقّق (${describe(error)}): لا COMMIT أُرسِل فالهدفُ كما كانَ بالضبط. لا [RESTORE_OK].`,
      );
    }
    if (manifest.contentDigest !== undefined) {
      // ‏`WL-606`: البصمةُ بالشيفرةِ نفسِها (‏`computeContentDigest`) على المعاملةِ نفسِها قبلَ أن تُرى.
      const verifyStarted = process.hrtime.bigint();
      /** @type {import('./backup.mjs').ContentDigest} */
      let actual;
      try {
        actual = await computeContentDigest(
          /** @type {any} */ (session),
          `public.${quoteIdent(MIGRATION_LEDGER)}`,
          // ‏`WL-659`: بإصدارِ البيان — نسخةُ الإصدار 1 تُتحقَّقُ بنطاقِها، بلا بنية.
          { version: manifest.contentDigest.version },
        );
      } catch (error) {
        throw new RestoreError(
          RESTORE_ERRORS.CONTENT_CHECK_FAILED,
          `تعذّرَ التحقّقُ من محتوى المستعاد: ${describe(error)} — لا [RESTORE_OK]. لا COMMIT: الهدفُ كما كان.`,
        );
      }
      contentVerifyMs = Number((process.hrtime.bigint() - verifyStarted) / 1_000_000n);
      // ‏`WL-660`: داخلَ المعاملةِ أيضاً (‏الفحصُ قبلَ اللمسِ على وصلةِ الإدارة، وهذه وصلةُ الهدف).
      const sourceMajor = manifest.contentDigest.structure?.serverMajor;
      const crossMajor = sourceMajor !== undefined && sourceMajor !== actual.structure?.serverMajor;
      if (crossMajor && options.allowCrossMajorStructure !== true) {
        throw crossMajorError(sourceMajor, actual.structure?.serverMajor);
      }
      const differences = contentDigestDifferences(manifest.contentDigest, actual, {
        skipStructure: crossMajor,
      });
      if (differences.length > 0) {
        throw new RestoreError(
          RESTORE_ERRORS.CONTENT_MISMATCH,
          `محتوى المستعادِ لا يطابقُ بصمةَ النسخة: ${differences.join('؛ ')} — لا [RESTORE_OK]. لا COMMIT: الهدفُ كما كان.`,
        );
      }
      contentVerification = crossMajor
        ? CONTENT_VERIFICATION.DATA_ONLY
        : CONTENT_VERIFICATION.VERIFIED;
    }
    const actualCounts = await readRowCounts(session, manifest.ledgerStagingTable);
    if (!sameCounts(manifest.rowCounts, actualCounts)) {
      throw new RestoreError(
        RESTORE_ERRORS.ROW_COUNT_MISMATCH,
        `عدد الصفوف بعد الاستعادة لا يطابق البيان: المتوقع ${JSON.stringify(manifest.rowCounts)} والفِعلي ${JSON.stringify(actualCounts)}. لا COMMIT: الهدفُ كما كان.`,
      );
    }
    const actualVersion = await migrationVersion(session, `public.${quoteIdent(MIGRATION_LEDGER)}`);
    if (actualVersion !== manifest.migrationVersion) {
      throw new RestoreError(
        RESTORE_ERRORS.MIGRATION_VERSION_MISMATCH,
        `نسخة الهجرة بعد الاستعادة ${actualVersion} لا تطابق البيان ${manifest.migrationVersion}. لا COMMIT: الهدفُ كما كان.`,
      );
    }
    await session.mark(null, `'verified'`);
    // ‏ردُّ `COMMIT` بحدِّه الخاصّ أدناه (‏ثمّ الحسمُ من الخادم)، لا بحدِّ الخطوة.
    // ‏`WL-641` (‏مراجعةُ `WL-637` الثالثة، 3): قفلُ `WL-627` يُتحقَّقُ منه قبلَ `COMMIT` مباشرةً؛ فقدُه ⇒ لا `COMMIT`.
    await tools.assertTargetLock();
    session.setStepTimeout(null);
    commitSent = true;
    // العلامةُ بعدَ `COMMIT` تسألُ الخادمَ عن المعاملةِ نفسِها: `COMMIT` على معاملةٍ مُجهَضةٍ يردُّ `ROLLBACK`
    // بلا خطأ، فنجاحُ العبارةِ وحدَه ليس دليلاً — الدليلُ `pg_xact_status = committed`.
    const committed = session.mark('COMMIT', `pg_catalog.pg_xact_status('${xid}'::xid8)::text`);
    session.abandon();
    /** @type {NodeJS.Timeout | undefined} */
    let ackTimer;
    const ack = await Promise.race([
      committed.catch(() => null),
      new Promise((resolve) => {
        ackTimer = setTimeout(() => {
          // ‏لا ردَّ خلالَ الحدّ: psql يُقتَلُ (‏لا ينتهي وحدَه وهو ينتظرُ الخادم)، والحسمُ من الخادم.
          session.stderr += `\nلا ردَّ على COMMIT خلالَ ${COMMIT_ACK_TIMEOUT_MS} ms (‏انقطاعٌ صامت؟)`;
          child.kill('SIGKILL');
          resolve(null);
        }, COMMIT_ACK_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(ackTimer);
    await session.exited;
    if (session.exitCode === 0 && ack === 'committed') {
      return {
        durationMs,
        created: tools.created,
        contentVerification,
        contentVerifyMs,
        manifest,
      };
    }
    throw session.failure();
  } catch (error) {
    session.abandon();
    dumper?.kill('SIGKILL');
    await session.exited;
    if (!commitSent) {
      // ‏لا `COMMIT` أُرسِل ⇒ الخادمُ يُجهِضُ. يُنتظَرُ حسمُه كي لا يُرى الهدفُ (‏أو يُحذَفَ المُنشأُ) والخلفيّةُ
      // بعدُ ممسكةٌ بأقفالِها.
      const settled = xid === null ? 'aborted' : await settleTransaction(targetUrl, xid);
      const failure = namedFailure(error, session);
      // ‏`WL-654` (‏`LIVE-78`، قيدٌ مقيس): عبارةٌ نشطةٌ (‏`COPY` ينتظرُ بياناتِه) خلفَ وسيطٍ يُبقي المقبسَ حيّاً ويبتلع — لا حدَّ
      // عندَ الخادمِ يُنهيها، ووصلةُ الحسمِ نفسُها قد تُبتلَع. الذرّيّةُ قائمةٌ (‏لا `COMMIT` أُرسِل)، لكنّ الأقفالَ قد تبقى:
      // يُقالُ ذلك صراحةً بدلَ «كما كان» وحدَها.
      if (settled !== 'aborted') {
        failure.message += ` — تنبيه: الخادمُ لم يُؤكِّدْ إجهاضَ المعاملة ${xid} خلالَ ${SETTLE_TIMEOUT_MS} ms (‏الحال: ${settled ?? 'تعذّرَ السؤال'}): خلفيّتُها (‏pid ${backendPid ?? '؟'}) قد تبقى ممسكةً بأقفالِ الهدفِ حتى يسقطَ مقبسُها (‏وسيطٌ يُبقيه حيّاً). لا COMMIT أُرسِلَ فلن تلتزم. تحقّقْ: SELECT pid, state FROM pg_stat_activity WHERE application_name = 'xuux-restore'؛ وأنهِها إن بقيت: SELECT pg_terminate_backend(${backendPid ?? 'pid'}).`;
      }
      throw failure;
    }
    // ‏`COMMIT` أُرسِلَ ولم يُؤكَّد: الحسمُ من الخادم.
    const status = xid === null ? null : await settleTransaction(targetUrl, xid);
    if (status === 'committed') {
      return {
        durationMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
        created: tools.created,
        contentVerification,
        contentVerifyMs,
        manifest,
      };
    }
    if (status === 'aborted') {
      throw new RestoreError(
        RESTORE_ERRORS.COMMIT_FAILED,
        `رُفِضَ COMMIT الاستعادة (${describe(error)}): المعاملةُ أُجهِضت فالهدفُ كما كانَ بالضبط. لا [RESTORE_OK].`,
      );
    }
    throw new RestoreError(
      RESTORE_ERRORS.COMMIT_OUTCOME_UNKNOWN,
      `نتيجةُ COMMIT الاستعادةِ مجهولة: أُرسِلَ ثمّ فُقِدَت الجلسة (${describe(error)})، وحالُ المعاملة ${xid ?? '؟'} عندَ الخادم ${status ?? 'لم تُقرأ'}. إمّا الهدفُ كما كانَ وإمّا المستعادُ كاملاً متحقَّقاً — لا حالَ بينَهما. افحصْ pg_xact_status('${xid ?? '?'}') يدوياً (‏docs/RECOVERY.md). لا [RESTORE_OK].`,
    );
  }
}

/**
 * @param {string[]} argv
 * @param {string} databaseUrl
 * @returns {Promise<void>}
 */
export async function main(argv, databaseUrl) {
  const options = parseArguments(argv);
  const outcome = await restoreBackup(options, databaseUrl);
  // ‏`WL-614`: ما يُطبَعُ من البيانِ المتحقَّقِ منه؛ إعادةُ قراءتِه من القرصِ هنا كانت تطبعُ بيانَ مَن
  // كتبَ فوقَه بعدَ الاستعادة، أو تُسقِطُ عمليّةً نجحَت استعادتُها بخطأِ بيانٍ تالف.
  const { manifest } = outcome;
  // ‏`[RESTORE_OK]` = **تحقّقٌ تمّ**: الأعدادُ ونسخةُ الهجرةِ وبصمةُ المحتوى طابقت. نسخةٌ بلا بصمةٍ
  // تُعلَنُ بعلامةٍ أخرى لا تحوي `RESTORE_OK` كي لا يقرأَها مستهلكٌ آليٌّ تحقّقاً (‏`WL-606`).
  if (outcome.contentVerification === CONTENT_VERIFICATION.VERIFIED) {
    console.log(
      `استُعيدت النسخة [RESTORE_OK] إلى قاعدة ${options.database}${outcome.created ? ' (أُنشئت)' : ''}.`,
    );
    console.log(
      `تحقّقُ المحتوى [CONTENT_VERIFIED]: البصمةُ ${manifest.contentDigest?.sha256} (‏الإصدار ${manifest.contentDigest?.version}${manifest.contentDigest?.structure === undefined ? '، البنيةُ خارجَ النطاق' : '، مع البنية'}) طابقت (‏${outcome.contentVerifyMs} مللي ثانية).`,
    );
  } else if (outcome.contentVerification === CONTENT_VERIFICATION.DATA_ONLY) {
    console.log(
      `استُعيدت النسخة [RESTORE_STRUCTURE_UNVERIFIED] إلى قاعدة ${options.database}${outcome.created ? ' (أُنشئت)' : ''} — بإذنِ --allow-cross-major-structure.`,
    );
    console.log(
      `تحقّقُ المحتوى [CONTENT_DATA_VERIFIED]: الجداولُ والمتسلسلاتُ والدفترُ طابقت بصمةَ ${manifest.contentDigest?.sha256}؛ البنيةُ من الإصدارِ الرئيسيِّ ${manifest.contentDigest?.structure?.serverMajor} لم يُتحقَّقْ منها (‏${outcome.contentVerifyMs} مللي ثانية).`,
    );
  } else {
    console.log(
      `استُعيدت النسخة [RESTORE_UNVERIFIED] إلى قاعدة ${options.database}${outcome.created ? ' (أُنشئت)' : ''} — بلا بصمةِ محتوى؛ طابقت الأعدادُ ونسخةُ الهجرةِ فقط، ولا دليلَ على المحتوى.`,
    );
  }
  console.log(`زمن الاستعادة المقاس: ${outcome.durationMs} مللي ثانية.`);
  console.log(
    `قايس البيان ${Object.keys(manifest.rowCounts).length} جدولاً ونسخة الهجرة ${manifest.migrationVersion}.`,
  );
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && path.resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  installSignalCleanup();
  main(process.argv.slice(2), process.env.DATABASE_URL ?? '').catch(
    (/** @type {unknown} */ error) => {
      const message = error instanceof Error ? error.message : String(error);
      const code =
        typeof error === 'object' && error !== null
          ? /** @type {Record<string, unknown>} */ (error)['code']
          : undefined;
      console.error(`⛔ [${typeof code === 'string' ? code : 'RESTORE_UNEXPECTED'}] ${message}`);
      process.exitCode = 1;
    },
  );
}
