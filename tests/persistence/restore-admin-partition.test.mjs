// وصلةُ الإدارةِ وحارسُ الضخّ — `WL-637` (‏`LIVE-78`).
//
// قياسُ `scripts/bench/restore-tcp-fault-probe.mjs` (‏حجبُ 127.0.0.2:5432 بـiptables في الاتجاهين أثناءَ الضخّ): psql سقطَ
// بحدودِه و`⛔ [RESTORE_COMMAND_FAILED]` طُبِعت، لكنّ **الأداةَ لم تخرج** حتى قُتِلت عندَ 240 ث — مقبسُ وصلةِ الإدارةِ
// (‏حاملةِ القفلِ الاستشاريِّ `WL-627`) في FIN-WAIT-1 بلا حدّ. وهنا ثلاثةُ أحمرَ على الشيفرةِ قبلَ `WL-637` بلا عتادٍ
// خاصّ (‏الوسيطُ، أو `pg_restore` مُغلَّف):
//   1. انقسامٌ صامتٌ للمضيفِ عندَ `COMMIT` (‏كلُّ وصلةٍ قائمةٍ وجديدةٍ تُبتلَع، وFIN لا يُجاب) ⇒ الأداةُ تخرجُ بحدودِها.
//   2. وصلةُ الإدارةِ لا تُجابُ عندَ الاتّصال ⇒ خروجٌ بحدِّ الاتّصالِ لا تعليق، والهدفُ لم يُلمَس.
//   3. `pg_restore` يتوقّفُ في منتصفِ خرجِه وpsql ينتظر ⇒ حارسُ الضخِّ يقتلُ الاثنين بلا `COMMIT`.
// وبعدَ المراجعة (‏B1): هدفٌ أنشأتْه الاستعادةُ وانقسامٌ أثناءَ الضخّ ⇒ حذفُه بميزانيّتِه، ورسالةٌ صادقةٌ أنّه لم يُؤكَّد.
// وضابطٌ للحارس: ضغطُ رجوعٍ مشروع (‏عبارةٌ طويلةٌ والأنبوبُ ممتلئ) **لا** يُعَدُّ توقّفاً.
// جهةُ الخادمِ (‏تحريرُ القفلِ بـ`tcp_user_timeout` بعدَ انقطاعٍ حقيقيّ) لا تُرى عبرَ الوسيط (‏مقابسُه سليمة) — مقيسةٌ
// بالمِسبار، ودليلُها في `docs/ops/restore-tcp-limits-2026-11-29.md`.
//
// التشغيل: DATABASE_URL=... node --test tests/persistence/restore-admin-partition.test.mjs
// ‏`WL-651`: اختبارُ ضغطِ الرجوعِ عندَ `COPY ` في `tests/persistence/restore-stall.test.mjs`، والأدواتُ في
// `tests/helpers/restore-admin-cli.mjs` (‏الملفُّ الواحدُ تجاوزَ حدَّ الملفِّ في CI).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { resolvePgTool } from '../../scripts/lib/pg-tools.mjs';
import { skipWithoutDatabase } from '../helpers/pg.mjs';
import { startFaultProxy } from '../helpers/pg-fault-proxy.mjs';
import { l78AdminUrl, l78BusyTarget, l78TargetImage } from '../helpers/live78-restore.mjs';
import {
  COMMIT_PATTERN,
  LIMITS_ENV,
  assertBoundedFailure,
  productionSource,
  runCli,
  serverState,
  until,
  wrappedRestoreTool,
} from '../helpers/restore-admin-cli.mjs';

// ‏`WL-637` B1: حدُّ الخطوةِ وميزانيّةُ الحذفِ متباعدانِ ليُرى الفرقُ فوقَ تذبذبِ الإقلاع (‏إعادةُ المراجعة C، M-1).
const B1_STEP_MS = 20_000;
const B1_DROP_MS = 2_000;
// ‏نقطةُ انقسامِ B1 (‏`WL-643`): سياسةٌ متأخّرةٌ في الخرج، بعدَها ≈ 2.4 KB؛ والسقفُ أدنى بكثيرٍ من سعةِ المخازن.
const B1_STALL_PATTERN = 'CREATE POLICY xf_read ON state.royal_reports';
// ‏السقف: سعةُ المخازنِ بينَ pg_restore و psql ≈ 144 KB (‏أنبوبٌ 64 KB + مخزنُ Node 16 KB + أنبوبُ psql 64 KB، تقديرُ مراجعةِ #653)،
// وقد تعلّقَ الانقسامُ عندَ ≈ 142–148 KB باقيةٍ بنسبة ≈ 1/10؛ 16 KB أدنى بنحوِ تسعةِ أضعاف.
const B1_MAX_TAIL_BYTES = 16_384;

test(
  'WL-637 LIVE-78: انقسامٌ صامتٌ للمضيفِ عندَ COMMIT (كلُّ وصلةٍ تُبتلَع وFIN لا يُجاب) ⇒ الأداةُ تخرجُ بحدودِها، وإغلاقُ وصلةِ الإدارةِ لا يُعلِّقُها',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78part');
    const target = await l78BusyTarget('l78partt');
    const proxy = await startFaultProxy({
      host: '127.0.0.1',
      port: Number(new URL(l78AdminUrl()).port || 5432),
    });
    try {
      const before = await l78TargetImage(target.pool);
      let fired = false;
      void proxy.severOn(COMMIT_PATTERN, { mode: 'stall', thenStallAll: true }).then(() => {
        fired = true;
      });
      const url = new URL(proxy.urlFor(l78AdminUrl()));
      url.searchParams.set('sslmode', 'disable');
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: url.toString(),
        ...LIMITS_ENV,
      });
      assert.ok(fired, `الانقسامُ لم يقع:\n${r.stdout}\n${r.stderr}`);
      assertBoundedFailure(r);
      // ‏COMMIT ابتُلِع والسؤالُ عنه ابتُلِع ⇒ النتيجةُ مجهولةٌ مُعلَنةٌ لا مفترَضة.
      assert.match(r.stderr, /⛔ \[RESTORE_COMMIT_OUTCOME_UNKNOWN\]/u, r.stderr);
      // ‏عبرَ الوسيطِ تبقى وصلةُ الإدارةِ عندَ الخادمِ حيّةً حتى يُغلَقَ الوسيط (‏مقابسُه سليمة) — ثمّ يُحرَّرُ القفل.
      await proxy.close();
      assert.ok(
        await until(async () => (await serverState(target.name)).lockHolders === 0, 10_000),
        'القفلُ الاستشاريُّ ما زالَ ممسوكاً بعدَ إغلاقِ الوسيط',
      );
      assert.equal((await serverState(target.name)).restoreSessions, 0);
      assert.equal(await l78TargetImage(target.pool), before, 'الهدفُ تغيّرَ بلا COMMIT مؤكَّد');
    } finally {
      await proxy.close();
      await target.drop();
      await fixture.cleanup();
    }
  },
);

/**
 * ‏`WL-643` (‏تشخيصُ B1): نقطةُ الانقسامِ في اختبارِ B1 يجبُ أن يبقى بعدَها من خرجِ `pg_restore` ما **يتّسعُ** في مخازنِ
 * الأنابيبِ والمقبسِ بين الأداةِ وpsql. وإلّا فخرجُه كلُّه لا يُستهلَكُ، ويبقى الضخُّ في ضغطِ رجوعٍ تُعفيه الحمايةُ
 * (‏`writableNeedDrain` ⇒ لا حدَّ خمول — الفجوةُ الموثَّقةُ في `docs/decisions/WL-640-restore-pump-unresponsive-server.md`)
 * فلا يحلُّ حدُّ الخطوةِ ويُعلَّقُ الاختبار؛ وهذا ما حدث في CI (‏تشغيلُ 46379116399) ومحلّياً ≈ 1 من 10–15.
 * كان الانقسامُ عندَ أوّلِ `COPY ` (‏≈ 142 KB باقية ⇒ حدٌّ ضائعٌ بين نجاحٍ وتعليق). الآنَ عندَ سياسةٍ متأخّرة (‏≈ 2.4 KB).
 * هذا لا يُخفي الفجوة: هي قرارُ المالكِ، ولا حدَّ مُضافٌ هنا. والشرطُ المسبقُ يفشلُ بصوتٍ عالٍ إن كبُرَ الملحق.
 * @param {string} dump @param {string} pattern @param {number} maxRemaining
 */
function assertStallPointLeavesSmallTail(dump, pattern, maxRemaining) {
  const r = spawnSync(resolvePgTool('pg_restore'), ['--no-owner', '-f', '-', dump], {
    maxBuffer: 1 << 28,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `تعذّرَ قياسُ خرجِ pg_restore: ${r.stderr}`);
  const at = r.stdout.indexOf(pattern);
  assert.equal(
    r.stdout.indexOf(pattern, at + 1),
    -1,
    `الشرطُ المسبق: «${pattern}» يتكرّرُ في الخرج — نقطةُ الانقسامِ غيرُ فريدة`,
  );
  assert.ok(
    at >= 0,
    `الشرطُ المسبق: «${pattern}» غيرُ موجودٍ في خرجِ pg_restore — حدّثْ نقطةَ الانقسام`,
  );
  const remaining = Buffer.byteLength(r.stdout.slice(at));
  assert.ok(
    remaining <= maxRemaining,
    `الشرطُ المسبق: بعدَ نقطةِ الانقسامِ ${remaining} بايتاً من خرجِ pg_restore (‏الحدّ ${maxRemaining}). ` +
      'أكثرُ من ذلك يُدخِلُ الضخَّ في ضغطِ رجوعٍ معفيٍّ من الحماية (‏WL-640) فيصيرُ الاختبارُ غيرَ حتميّ — انقلْ النقطةَ لما هو أقربُ إلى نهايةِ الخرج.',
  );
}

test(
  'WL-637 LIVE-78 (مراجعةُ B، B1): هدفٌ أنشأتْه الاستعادةُ وانقسامٌ صامتٌ أثناءَ الضخّ ⇒ حذفُه بميزانيّتِه لا حدِّ الخطوة، ورسالةٌ صادقةٌ أنّ حذفَه لم يُؤكَّد',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78fresh');
    const name = `l78fresh_${process.pid}_${Date.now()}`;
    const proxy = await startFaultProxy({
      host: '127.0.0.1',
      port: Number(new URL(l78AdminUrl()).port || 5432),
    });
    try {
      assertStallPointLeavesSmallTail(dump, B1_STALL_PATTERN, B1_MAX_TAIL_BYTES);
      let fired = false;
      void proxy.severOn(B1_STALL_PATTERN, { mode: 'stall', thenStallAll: true }).then(() => {
        fired = true;
      });
      const url = new URL(proxy.urlFor(l78AdminUrl()));
      url.searchParams.set('sslmode', 'disable');
      const r = await runCli([dump, '--database', name, '--force'], {
        DATABASE_URL: url.toString(),
        ...LIMITS_ENV,
        RESTORE_STEP_TIMEOUT_MS: String(B1_STEP_MS),
        RESTORE_DROP_TIMEOUT_MS: String(B1_DROP_MS),
      });
      assert.ok(fired, `الانقسامُ لم يقع:\n${r.stdout}\n${r.stderr}`);
      assertBoundedFailure(r);
      // ‏قبلَ الإصلاح: حذفٌ ينتظرُ حدَّ الخطوةِ ثانيةً (‏≈ 20 + 20 + 5 ⇒ «معلّقة» عندَ 45 ث) والرسالةُ «الهدفُ كما كان».
      assert.match(r.stderr, /أنشأتْها هذه الاستعادةُ وتعذّرَ تأكيدُ حذفِها/u, r.stderr);
      // ‏إعادةُ المراجعة C (‏L-1): لا «الهدفُ كما كان» في أيِّ موضعٍ من الرسالة (‏كانت تتناقضُ في سطرٍ واحد).
      assert.doesNotMatch(r.stderr, /الهدفُ كما كان/u, r.stderr);
      // ‏M-1: الحدُّ نفسُه مؤكَّد. تصحيحُ `WL-640` (‏مراجعةُ `WL-637` الثالثة، 4b): المسارُ = الضخُّ (‏حدُّ الخطوة، 20 ث)
      // + سؤالُ `settleTransaction` (‏وصلتُه إلى الوسيطِ المحجوبِ تنتظرُ `SETTLE_TIMEOUT_MS` = 10 ث كاملة، ولا يضبطُه الاختبار)
      // + ميزانيّةُ الحذف (‏2 ث) ≈ 32 ث — مقيسٌ 32.3 ث (‏2026-11-30). إغلاقُ الإدارةِ لا يستهلكُ حدَّه هنا (‏المقبسُ يُهدَم).
      // فالهامشُ الفعليُّ 7 ث لا 17 (‏ضيّقٌ على آلةٍ محمَّلة — خطرُ تذبذبٍ معلَن). وطفرةُ «الحذفُ بحدِّ الخطوة» ≈ 50 ث تتجاوزُه.
      const bound = B1_STEP_MS + 10_000 + B1_DROP_MS + 7_000;
      console.log(`# WL-637 B1 ms=${r.ms} bound=${bound}`);
      assert.ok(r.ms < bound, `الحذفُ لم يلتزمْ ميزانيّتَه: ${r.ms} ms ≥ ${bound} ms`);
      // ‏L-3: «تعذّرَ تأكيدُ حذفِها» صادقةٌ هنا — الفحصُ نفسُه ابتُلِع، فالقاعدةُ باقية.
      const check = new pg.Client({ connectionString: l78AdminUrl() });
      await check.connect();
      try {
        const left = await check.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
        assert.equal(
          left.rowCount,
          1,
          'الرسالةُ تقولُ إنّها قد تكونُ باقية، والفحصُ ابتُلِعَ فيجبُ أن تبقى',
        );
      } finally {
        await check.end();
      }
    } finally {
      await proxy.close();
      const admin = new pg.Client({ connectionString: l78AdminUrl() });
      await admin.connect();
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await admin.end();
      }
      await fixture.cleanup();
    }
  },
);

test(
  'WL-637 LIVE-78: وصلةُ الإدارةِ لا تُجابُ عندَ الاتّصال ⇒ RESTORE_ADMIN_UNREACHABLE بحدِّ الاتّصال (RESTORE_CONNECT_TIMEOUT_MS) لا تعليق، والهدفُ لم يُلمَس',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78conn');
    const target = await l78BusyTarget('l78connt');
    const proxy = await startFaultProxy({
      host: '127.0.0.1',
      port: Number(new URL(l78AdminUrl()).port || 5432),
    });
    try {
      const before = await l78TargetImage(target.pool);
      // ‏قاعدةُ الإدارةِ في الأداةِ `postgres` (‏`administrationUrl`).
      proxy.stallDatabase('postgres');
      const url = new URL(proxy.urlFor(l78AdminUrl()));
      url.searchParams.set('sslmode', 'disable');
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: url.toString(),
        ...LIMITS_ENV,
      });
      assertBoundedFailure(r);
      assert.match(r.stderr, /⛔ \[RESTORE_ADMIN_UNREACHABLE\]/u, r.stderr);
      assert.ok(r.ms < 20_000, `الخروجُ بعدَ ${r.ms} ms — أبعدُ من حدِّ الاتّصال (3000)`);
      assert.deepEqual(await serverState(target.name), { lockHolders: 0, restoreSessions: 0 });
      assert.equal(await l78TargetImage(target.pool), before, 'الهدفُ لُمِس');
    } finally {
      await proxy.close();
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-637 LIVE-78: pg_restore يتوقّفُ في منتصفِ خرجِه وpsql ينتظرُ المزيد ⇒ حارسُ الضخِّ يقتلُ الاثنين بلا COMMIT ⇒ RESTORE_COMMAND_FAILED والهدفُ كما كان',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78pump');
    const target = await l78BusyTarget('l78pumpt');
    try {
      const before = await l78TargetImage(target.pool);
      // ‏نصفُ الخرجِ تقريباً ثمّ لا شيء: `head` يُنهي الأداةَ الحقيقيّة، و`exec sleep` يُبقي الأنبوبَ مفتوحاً بلا بايت.
      const tool = wrappedRestoreTool(fixture.dir, `"$REAL" "$@" | head -c 6000\nexec sleep 600`);
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: l78AdminUrl(),
        PG_RESTORE: tool,
        ...LIMITS_ENV,
        RESTORE_PUMP_STALL_TIMEOUT_MS: '3000',
      });
      assertBoundedFailure(r);
      assert.match(r.stderr, /⛔ \[RESTORE_COMMAND_FAILED\] توقّفَ خرجُ pg_restore/u, r.stderr);
      assert.ok(
        await until(async () => (await serverState(target.name)).restoreSessions === 0, 10_000),
        'جلسةُ الاستعادةِ ما زالت حيّة',
      );
      assert.equal((await serverState(target.name)).lockHolders, 0);
      assert.equal(await l78TargetImage(target.pool), before, 'الهدفُ تغيّرَ بلا COMMIT');
    } finally {
      await target.drop();
      await fixture.cleanup();
    }
  },
);

test(
  'WL-637 LIVE-78 (ضابطُ الحارس): ضغطُ رجوعٍ مشروع — عبارةٌ تطولُ 6 ث أكثرَ من حدِّ التوقّف (3 ث) والأنبوبُ ممتلئ ⇒ ليسَ توقّفاً: RESTORE_OK',
  { skip: skipWithoutDatabase, timeout: 110_000 },
  async () => {
    const { fixture, dump } = await productionSource('l78bp');
    const target = await l78BusyTarget('l78bpt');
    try {
      // ‏عبارةٌ طويلةٌ أوّلاً ثمّ ~400 KB تعليقاتٍ (‏أكبرُ من الأنبوبِ وحدِّ الكتابة) ثمّ الخرجُ الحقيقيّ: psql مشغولٌ و`pg_restore`
      // محجوبٌ على الكتابة — لا بايتَ يصلُ خلالَ 6 ث، ومدخلُ psql ممتلئ.
      const tool = wrappedRestoreTool(
        fixture.dir,
        `printf 'SELECT pg_catalog.pg_sleep(6);\\n'\n` +
          `i=0; while [ $i -lt 4000 ]; do printf -- '-- WL-637 pad %0100d\\n' 0; i=$((i+1)); done\n` +
          `exec "$REAL" "$@"`,
      );
      const r = await runCli([dump, '--database', target.name, '--force'], {
        DATABASE_URL: l78AdminUrl(),
        PG_RESTORE: tool,
        ...LIMITS_ENV,
        RESTORE_PUMP_STALL_TIMEOUT_MS: '3000',
      });
      assert.equal(r.hung, false, r.stderr);
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /\[RESTORE_OK\]/u, r.stdout);
      assert.ok(r.ms > 6_000, `العبارةُ الطويلةُ لم تُنفَّذ (${r.ms} ms)`);
      // ‏`WL-654`: مسارُ النجاحِ نظيفٌ عندَ الخروج — لا عمليّةَ يتيمةٌ ولا مجلّدٌ مؤقّت، ولا جلسةُ استعادةٍ ولا قفلٌ عندَ الخادم.
      assert.deepEqual(r.leftover, [], 'عمليّاتٌ باقيةٌ بعدَ RESTORE_OK');
      assert.deepEqual(r.tmpLeft, [], 'مجلّدٌ مؤقّتٌ باقٍ بعدَ RESTORE_OK');
      // ‏خروجُ الخلفيّةِ بعدَ إغلاقِ العميلِ غيرُ متزامنٍ مع خروجِ الأداة: ثانيتانِ للرصد، لا انتظارٌ لحدٍّ زمنيّ.
      const clean = await until(async () => {
        const st = await serverState(target.name);
        return st.lockHolders === 0 && st.restoreSessions === 0;
      }, 2_000);
      assert.ok(
        clean,
        `جلسةٌ أو قفلٌ باقٍ بعدَ RESTORE_OK: ${JSON.stringify(await serverState(target.name))}`,
      );
    } finally {
      await target.drop();
      await fixture.cleanup();
    }
  },
);
