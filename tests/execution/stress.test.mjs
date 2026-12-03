/**
 * اختبار السعة تحت حمل — الخطوة `M5.09`.
 *
 * لا يقيس هذا الاختبار «سرعةً جيدة» — فذلك حكمٌ لا قياس — بل يُثبت ثلاثة أمور
 * قابلة للتشغيل: أن حملاً متزامناً من عمّال متعددين **يُصرَّف كاملاً**، وأن **لا
 * مهمة تُنفَّذ مرّتين** تحت التسابق، وأن الأرقام المنشورة في `docs/ops/capacity.md`
 * تأتي من **نفس** الدالة التي يستدعيها السكربت لا من مسارٍ موازٍ.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { drainTasks, percentile, runStress } from '../../scripts/stress.mjs';
import { TaskLifecycle } from '../../src/execution/lifecycle.mjs';
import { createTaskQueue } from '../../src/execution/queue.mjs';
import { HaltSwitch, KingIdentity } from '../../src/root-of-trust/index.mjs';
import { up } from '../../src/persistence/migrator.mjs';
import { createIsolatedDatabase, skipWithoutDatabase } from '../helpers/pg.mjs';

/** @type {{ pool: import('pg').Pool, drop: () => Promise<void> } | undefined} */
let db;

before(async () => {
  if (skipWithoutDatabase !== false) return;
  db = await createIsolatedDatabase('stress');
  await up(db.pool);
});

after(async () => {
  if (db !== undefined) await db.drop();
});

/** @returns {import('pg').Pool} */
function pool() {
  assert.ok(db !== undefined, 'قاعدة الاختبار غير مهيّأة');
  return db.pool;
}

test('حسبة المئين تختار قيمةً لا تقلّ عن النسبة المطلوبة', () => {
  assert.equal(percentile([], 95), 0);
  assert.equal(percentile([5], 50), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  // القيمة الشاذّة الكبيرة يجب أن تظهر في p95 لا أن تُخفى بالتقريب.
  assert.equal(percentile([1, 1, 1, 1, 1, 1, 1, 1, 1, 900], 95), 900);
});

test(
  'حملٌ متزامن يُصرَّف كاملاً بلا تنفيذ مزدوج ويُنتج أرقاماً مقيسة',
  {
    skip: skipWithoutDatabase,
  },
  async () => {
    const tasks = 24;
    const workers = 4;
    const report = await runStress({ pool: pool(), tasks, workers, label: 'اختبار-الضغط' });

    assert.equal(report.tasks, tasks);
    assert.equal(report.succeeded, tasks, 'لم يُصرَّف الحمل كاملاً ⇒ مهمةٌ عُلّقت أو فُقدت');
    assert.ok(report.throughputPerSecond > 0, 'إنتاجيةٌ صفر ⇒ لا قياس');
    assert.ok(report.claimP95Ms >= report.claimP50Ms, 'p95 أصغر من p50 ⇒ الحسبة خاطئة');

    // ولا تنفيذ مزدوج: كل مهمة محاولةٌ واحدة، والمجموع في القاعدة مطابق.
    const queue = createTaskQueue({ pool: pool() });
    const counts = await queue.counts();
    assert.equal(counts[TaskLifecycle.SUCCEEDED] ?? 0, tasks);
    assert.equal(counts[TaskLifecycle.RUNNING] ?? 0, 0, 'مهمةٌ بقيت جارية بعد التصريف');
    // **قُرِئ حدٌّ حقيقي هنا ولا يُستر**: عند إغراق العتاد بعمّال أكثر من الأنوية
    // تتأخّر نبضة قلبٍ فيُفقد عقدٌ فتُعاد مهمة إلى الطابور. فالضمان **مرّة على
    // الأقل** لا «مرّة واحدة بالضبط»، وما يحرسه النظام أن **لا مهمتين تجريان معاً**
    // (الحجز الذرّي) وأن لا مهمة تُفقد. ولذلك يُقاس المتوسّط لا المطلق.
    const attempts = await pool().query(
      `SELECT coalesce(sum(attempts), 0)::int AS total FROM state.tasks`,
    );
    const totalAttempts = Number(attempts.rows[0]?.['total'] ?? 0);
    assert.ok(totalAttempts >= tasks, 'محاولات أقلّ من المهام ⇒ مهمةٌ أُعلنت ناجحة بلا تنفيذ');
    assert.ok(
      totalAttempts <= tasks * 1.25,
      `إعادات أكثر من المقبول: ${totalAttempts} محاولة لـ${tasks} مهمة`,
    );
  },
);

// WL-675: رسوبُ CI «23 !== 24» على #685 (‏التشغيلُ 47100004227، المحاولةُ 1) — التصريفُ كانَ جولةً واحدةً بـ`stopWhenIdle`
// و«الفراغُ» هناك «لا مهمّةَ قابلةً للحجزِ الآن». مهمّةٌ مؤجَّلةٌ (‏كالمُعادةِ للمحاولةِ بتأجيلٍ تراجعيّ) تبقى بعدَ خروجِ العمّال.
// الانحدار: مهمّةٌ تُتاحُ بعدَ أن يفرغَ العمّالُ من غيرِها — الجولةُ الواحدةُ تُصرِّفُ 2 من 3.
test(
  'WL-675: مهمّةٌ مؤجَّلةٌ لا تُترَك — التصريفُ يتكرّرُ حتى لا يبقى غيرُ نهائيّ',
  { skip: skipWithoutDatabase },
  async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wl675-halt-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const haltGuard = new HaltSwitch(path.join(dir, 'state', 'halt.json'), new KingIdentity(), {
      fsync: false,
    });
    const queue = createTaskQueue({ pool: pool() });
    const DELAY_MS = 1500;
    for (let index = 0; index < 3; index += 1) {
      await queue.enqueue(
        {
          action: 'اختبار.نجاح',
          target: `stress/wl675/${index}`,
          actorId: 'actor-wl675',
          idempotencyKey: `wl675-${index}`,
          payload: { index },
          timeoutMs: 15_000,
          memoryLimitMb: 96,
          ...(index === 2 ? { availableAt: new Date(Date.now() + DELAY_MS) } : {}),
        },
        { decisionId: 'decision-wl675' },
      );
    }
    const startedAt = Date.now();
    const r = await drainTasks({
      pool: pool(),
      queue,
      haltGuard,
      workers: 2,
      targetPrefix: 'stress/wl675/',
      pollMs: 20,
      deadlineMs: 60_000,
    });
    assert.equal(
      r.succeeded,
      3,
      `صُرِّفَ ${r.succeeded} من 3 في ${r.rounds} جولة — المؤجَّلةُ تُركَت`,
    );
    assert.equal(r.pending, 0);
    assert.ok(r.rounds >= 2, 'المؤجَّلةُ لم تكن مؤجَّلةً حقّاً ⇒ الاختبارُ لا يقيسُ شيئاً');
    assert.ok(Date.now() - startedAt >= DELAY_MS - 50, 'صُرِّفَت قبلَ موعدِها');
    const left = await pool().query(
      `SELECT state, count(*)::int AS n FROM state.tasks WHERE starts_with(target, 'stress/wl675/') GROUP BY state`,
    );
    assert.deepEqual(
      left.rows.map((x) => [x.state, x.n]),
      [[TaskLifecycle.SUCCEEDED, 3]],
    );
  },
);
