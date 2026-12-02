// `WL-663` — `LIVE-71` (‏عهدٌ بتوقيعَين وتزامنٌ بلا CAS) و`LIVE-73` (‏سطرٌ في التاريخِ لم يصبحْ
// حاليّاً) على `HaltSwitch` نفسِه بلا حاجز. والمسارُ المربوطُ بالحاجزِ الإنتاجيِّ يُقاسُ في
// `wl-326-commit-barrier.test.mjs` («WL-663»).
//
// المعيارُ المكتوبُ لـ`LIVE-71`: «لا يُوقَّعُ عهدٌ قبلَ أن يُحجَزَ دائمًا خارجَ المعاملةِ القابلةِ
// للإرجاع، وأمرٌ واحدٌ لا يُنتجُ إلّا انتقالًا واحدًا، مقيسٌ بانهيارٍ وتزامنٍ وطفرة».

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import {
  HALT_EPOCH_SUFFIX,
  HALT_HISTORY_SUFFIX,
  HALT_ISSUE_LOCK_SUFFIX,
  HaltSwitch,
  KingIdentity,
} from '../../src/root-of-trust/index.mjs';

const RACER = new URL('../helpers/wl-663-halt-racer.mjs', import.meta.url).pathname;

/**
 * جذرٌ مؤقّتٌ ومفتاحُ ملكٍ مكتوبٌ للمتسابقين.
 * @returns {{ dir: string, file: string, keyFile: string, king: KingIdentity }} السياق
 */
function setup() {
  const dir = registerTmpRoot(mkdtempSync(join(tmpdir(), 'wl663-halt-')));
  const file = join(dir, 'state', 'halt.json');
  const pair = generateKeyPairSync('ed25519');
  const keyFile = join(dir, 'king.pem');
  writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return { dir, file, keyFile, king: new KingIdentity(pair) };
}

/**
 * يُطلِقُ متسابقاً وينتظرُ جاهزيّتَه.
 * @param {string} file - ملفُّ التوجيه
 * @param {string} keyFile - مفتاحُ الملك
 * @param {string} operation - العمليّة
 * @returns {Promise<{ go: () => void, result: Promise<Record<string, unknown>> }>} المقبض
 */
async function racer(file, keyFile, operation) {
  const child = spawn(process.execPath, [RACER, file, keyFile, operation], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value, 'ready');
  const result = (async () => {
    const next = await iterator.next();
    await new Promise((resolve) => child.once('exit', resolve));
    return JSON.parse(String(next.value));
  })();
  return { go: () => child.stdin.end('go\n'), result };
}

/**
 * أسطرُ التاريخِ المكتملة.
 * @param {string} file - ملفُّ التوجيه
 * @returns {Array<Record<string, unknown>>} التوجيهات
 */
function historyOf(file) {
  if (!existsSync(file + HALT_HISTORY_SUFFIX)) return [];
  return readFileSync(file + HALT_HISTORY_SUFFIX, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

test('WL-663/LIVE-71 تزامن: عمليّتانِ حقيقيّتانِ تُوقِفانِ معاً من `running` — انتقالٌ واحدٌ في 40/40', async () => {
  const rounds = 40;
  const outcomes = { one: 0, contended: 0, alreadyHalted: 0 };
  for (let round = 0; round < rounds; round += 1) {
    const ctx = setup();
    const a = await racer(ctx.file, ctx.keyFile, 'halt');
    const b = await racer(ctx.file, ctx.keyFile, 'halt');
    a.go();
    b.go();
    const results = await Promise.all([a.result, b.result]);
    const winners = results.filter((result) => result.ok === true);
    const history = historyOf(ctx.file);
    assert.equal(winners.length, 1, `جولة ${round}: ${JSON.stringify(results)}`);
    assert.equal(history.length, 1, `جولة ${round}: انتقالٌ واحدٌ في التاريخ`);
    assert.equal(history[0]?.epoch, winners[0]?.epoch);
    const loser = results.find((result) => result.ok !== true);
    assert.ok(loser !== undefined);
    assert.ok(
      loser.code === 'HALT_ISSUE_CONTENDED' || loser.code === 'HALT_ALREADY_HALTED',
      `جولة ${round}: الخاسرُ يُرفَضُ بالاسم (${loser.code})`,
    );
    if (loser.code === 'HALT_ISSUE_CONTENDED') outcomes.contended += 1;
    else outcomes.alreadyHalted += 1;
    outcomes.one += 1;
    // والقراءةُ بعدَه سليمةٌ موقوفةٌ بلا عطب، ولا قفلَ باقٍ.
    const reader = new HaltSwitch(ctx.file, ctx.king, { fsync: false, readOnly: true });
    assert.equal(reader.read().state, 'halted');
    assert.equal(reader.read().problem, undefined);
    assert.equal(existsSync(ctx.file + HALT_ISSUE_LOCK_SUFFIX), false);
  }
  assert.equal(outcomes.one, rounds);
  // يُطبَعُ للدليلِ لا للحكم: كم مرّةً تقاطعَ المتسابقانِ فعلاً على القفل.
  process.stdout.write(`# WL-663 LIVE-71 race outcomes ${JSON.stringify(outcomes)}\n`);
});

test('WL-663/LIVE-71 تزامن: نداءانِ `haltAsync` متزامنانِ في العمليّةِ نفسِها بلا حاجز — واحدٌ ينجحُ والآخرُ `HALT_ISSUE_CONTENDED`', async () => {
  const ctx = setup();
  // موقّعٌ غيرُ متزامنٍ (‏كالتوكن): التوقيعُ ينتظرُ دورةً فيتقاطعُ النداءان.
  const signer = {
    id: ctx.king.id,
    verify: (/** @type {any} */ body, /** @type {any} */ signature) =>
      ctx.king.verify(body, signature),
    signAsync: async (/** @type {any} */ body) => {
      await new Promise((resolve) => globalThis.setImmediate(resolve));
      return ctx.king.sign(body);
    },
  };
  const halt = new HaltSwitch(ctx.file, signer, { fsync: false, allowUnsignedTestHalt: true });
  const settled = await Promise.allSettled([halt.haltAsync('أ'), halt.haltAsync('ب')]);
  const fulfilled = settled.filter((entry) => entry.status === 'fulfilled');
  const rejected = settled.filter((entry) => entry.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(
    /** @type {PromiseRejectedResult} */ (rejected[0]).reason.code,
    'HALT_ISSUE_CONTENDED',
  );
  assert.equal(historyOf(ctx.file).length, 1);
  assert.equal(halt.read().state, 'halted');
  assert.equal(halt.read().problem, undefined);
});

test('WL-663/LIVE-71 انهيار: العهدُ يُحجَزُ قبلَ التوقيع، وتوقيعٌ يسقطُ يحرقُ العهدَ فلا يُوقَّعُ عهدٌ مرّتين', () => {
  const ctx = setup();
  /** @type {number[]} */
  const signed = [];
  let failNext = false;
  const signer = {
    id: ctx.king.id,
    verify: (/** @type {any} */ body, /** @type {any} */ signature) =>
      ctx.king.verify(body, signature),
    sign: (/** @type {any} */ body) => {
      // ملفُّ العهدِ مرفوعٌ **قبلَ** أن يُطلَبَ التوقيع — الحجزُ يسبقُه.
      assert.equal(readFileSync(ctx.file + HALT_EPOCH_SUFFIX, 'utf8').trim(), String(body.epoch));
      if (failNext) {
        failNext = false;
        throw new Error('انقطاعٌ داخلَ التوقيع');
      }
      signed.push(body.epoch);
      return ctx.king.sign(body);
    },
  };
  const halt = new HaltSwitch(ctx.file, signer, { fsync: false, allowUnsignedTestHalt: true });
  halt.halt('أ');
  failNext = true;
  assert.throws(() => halt.resume('ب'), /انقطاعٌ داخلَ التوقيع/u);
  // العهدُ 2 محروق: القراءةُ مغلقةٌ (‏التوجيهُ أقدمُ من الحجز) — أشدُّ إغلاقاً لا أوسع.
  assert.equal(halt.read().state, 'halted');
  assert.equal(halt.read().problem, 'STALE_HALT_DIRECTIVE');
  halt.resume('ب ثانيةً');
  halt.halt('ج');
  assert.deepEqual(signed, [1, 3, 4], 'لا عهدَ وُقِّعَ مرّتين');
  assert.equal(new Set(signed).size, signed.length);
  assert.deepEqual(
    historyOf(ctx.file).map((directive) => directive.epoch),
    [1, 3, 4],
  );
  assert.deepEqual(halt.verifyHistory(), { ok: true, directives: 3 });
  assert.equal(halt.read().problem, undefined);
});

test('WL-663/LIVE-71 CAS: إصدارٌ سبقَ إلى رأسِ التاريخِ بعدَ الحجزِ يُرفَضُ بالاسمِ ولا يُلحِقُ ثانياً', () => {
  const ctx = setup();
  const other = new HaltSwitch(ctx.file, ctx.king, { fsync: false, allowUnsignedTestHalt: true });
  let interleaved = false;
  const signer = {
    id: ctx.king.id,
    verify: (/** @type {any} */ body, /** @type {any} */ signature) =>
      ctx.king.verify(body, signature),
    sign: (/** @type {any} */ body) => {
      if (!interleaved) {
        interleaved = true;
        // كاتبٌ آخرُ يتجاوزُ القفلَ (‏يحاكي سباقاً بلا قفل) فيرفعُ العهدَ ويُلحِقُ قبلَ النشر.
        writeFileSync(ctx.file + HALT_EPOCH_SUFFIX, String(body.epoch + 1) + '\n');
      }
      return ctx.king.sign(body);
    },
  };
  const halt = new HaltSwitch(ctx.file, signer, { fsync: false, allowUnsignedTestHalt: true });
  assert.throws(() => halt.halt('أ'), { code: 'HALT_ISSUE_CONTENDED' });
  assert.equal(historyOf(ctx.file).length, 0, 'لم يُلحَقْ شيء');
  // والقراءةُ مغلقةٌ (‏حجزٌ بلا توجيه)، والإصدارُ التالي يأخذُ عهداً جديداً.
  assert.equal(other.read().state, 'halted');
  const next = other.halt('ب');
  assert.equal(next.epoch, 3);
  assert.equal(other.read().problem, undefined);
});

test('WL-663/LIVE-71 قفل: قفلٌ بيدِ عمليّةٍ حيّةٍ يرفضُ الإصدار، وقفلُ عمليّةٍ ميّتةٍ يُكسَرُ ويمضي', async () => {
  const ctx = setup();
  const halt = new HaltSwitch(ctx.file, ctx.king, { fsync: false, allowUnsignedTestHalt: true });
  // حيّ: هذه العمليّةُ نفسُها.
  writeFileSync(ctx.file + HALT_ISSUE_LOCK_SUFFIX, `${process.pid}:x\n`);
  assert.throws(() => halt.halt('أ'), { code: 'HALT_ISSUE_CONTENDED' });
  assert.equal(historyOf(ctx.file).length, 0);
  // ميّت: عمليّةٌ انتهت فعلاً (‏لا رقمٌ مُخترَع).
  const dead = spawn(process.execPath, ['-e', '0']);
  const deadPid = dead.pid;
  await new Promise((resolve) => dead.once('exit', resolve));
  writeFileSync(ctx.file + HALT_ISSUE_LOCK_SUFFIX, `${deadPid}:y\n`);
  const directive = halt.halt('أ');
  assert.equal(directive.epoch, 1);
  assert.equal(existsSync(ctx.file + HALT_ISSUE_LOCK_SUFFIX), false, 'القفلُ حُرِّرَ بعدَ الإصدار');
});

test('WL-663/LIVE-73: سطرٌ في التاريخِ لم يصبحْ حاليّاً (‏انهيارٌ بعدَ الإلحاقِ وقبلَ النشر) لا يُقرأُ نافذاً', () => {
  const ctx = setup();
  const halt = new HaltSwitch(ctx.file, ctx.king, { fsync: false, allowUnsignedTestHalt: true });
  halt.halt('أ');
  const before = readFileSync(ctx.file, 'utf8');
  halt.resume('ب');
  // حالةُ القرصِ بعدَ الإلحاقِ وقبلَ `#writeAtomic(file)`: التوجيهُ الحاليُّ ما زالَ الإيقاف.
  writeFileSync(ctx.file, before);
  const reboot = new HaltSwitch(ctx.file, ctx.king, { fsync: false, allowUnsignedTestHalt: true });
  const reading = reboot.read();
  assert.equal(reading.state, 'halted', 'الشبحُ `running` لا يُعَدُّ نافذاً');
  assert.equal(reading.problem, 'STALE_HALT_DIRECTIVE');
  // والإصدارُ التالي يأتي بعدَه في السلسلةِ لا فوقَه.
  const next = reboot.resume('ب ثانيةً');
  assert.equal(next.epoch, 3);
  assert.deepEqual(reboot.verifyHistory(), { ok: true, directives: 3 });
  assert.equal(reboot.read().state, 'running');
});
