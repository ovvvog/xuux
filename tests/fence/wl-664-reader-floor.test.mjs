/**
 * ‏`WL-664` — بقيّةُ `LIVE-68` (‏`WL-663/T1`): العاملُ القارئُ يحملُ حدَّ العهدِ الخارجيَّ بسياجٍ أو بدونه.
 *
 * قبلَه كانَ العاملُ بلا سياجٍ يبني `HaltSwitch` بـ`readOnly` بلا حدّ، فمحوُ التوجيهِ والتاريخِ والعهدِ
 * معاً يُقرأُ عندَه `running` بعهدِ 0 (‏مقيسٌ في `tests/root-of-trust/halt-switch.test.mjs`، «WL-663/LIVE-68»).
 * والآن: الحدُّ يُقرأُ من `XUUX_HALT_EPOCH_FLOOR` (‏الملفُّ نفسُه الذي يقرؤه الحارسُ الصارمُ في وضعِ السياج)،
 * وهو إلزاميٌّ في الإنتاج، وغيابُ الملفِّ أو تلفُه يُغلِقُ ولا يُسقِطُ العامل.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FENCE_ERRORS, FenceError, workerHaltEpochFloor } from '../../src/fence/db-fence.mjs';
import { readerEpochFloor } from '../../src/fence/halt-integrity.mjs';
import {
  HALT_EPOCH_SUFFIX,
  HALT_HISTORY_SUFFIX,
  HaltSwitch,
  KingIdentity,
} from '../../src/root-of-trust/index.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

const WORKER = fileURLToPath(new URL('../../scripts/worker.mjs', import.meta.url));

function setup() {
  const dir = registerTmpRoot(mkdtempSync(join(tmpdir(), 'wl664-')));
  const file = join(dir, 'state', 'halt.json');
  const floorFile = join(dir, 'floor');
  const king = new KingIdentity();
  const writer = new HaltSwitch(file, king, { fsync: false, allowUnsignedTestHalt: true });
  return { dir, file, floorFile, king, writer };
}

/** @param {string} file */
function wipeTriple(file) {
  rmSync(file);
  rmSync(file + HALT_HISTORY_SUFFIX);
  rmSync(file + HALT_EPOCH_SUFFIX);
}

test('WL-664: الإنتاجُ بلا `XUUX_HALT_EPOCH_FLOOR` يُرفَضُ بالاسم، وخارجَه اختياريّ', () => {
  assert.throws(
    () => workerHaltEpochFloor({}, true),
    (error) =>
      error instanceof FenceError &&
      error.code === FENCE_ERRORS.WORKER_CONFIG &&
      /XUUX_HALT_EPOCH_FLOOR/u.test(error.message),
  );
  assert.throws(() => workerHaltEpochFloor({ XUUX_HALT_EPOCH_FLOOR: '   ' }, true), FenceError);
  assert.equal(workerHaltEpochFloor({}, false), null);
  const floor = workerHaltEpochFloor({ XUUX_HALT_EPOCH_FLOOR: '/nonexistent/floor' }, false);
  assert.notEqual(floor, null);
});

test('WL-664/LIVE-68: القارئُ بالحدِّ يُغلِقُ بعدَ محوِ الثلاثةِ معاً — والقارئُ بلا حدٍّ (‏ما كانَ العاملُ) يقرأُ `running`', () => {
  const ctx = setup();
  ctx.writer.halt('أ');
  writeFileSync(ctx.floorFile, '1\n');
  const guarded = new HaltSwitch(ctx.file, ctx.king, {
    fsync: false,
    readOnly: true,
    epochFloor: readerEpochFloor(ctx.floorFile),
  });
  const bare = new HaltSwitch(ctx.file, ctx.king, { fsync: false, readOnly: true });
  assert.equal(guarded.read().state, 'halted');
  assert.equal(guarded.read().problem, undefined);
  wipeTriple(ctx.file);
  const reading = guarded.read();
  assert.equal(reading.state, 'halted');
  assert.equal(reading.problem, 'HALT_DIRECTIVE_MISSING');
  assert.throws(() => guarded.assertOperational());
  // الشاهدُ المضادّ: بلا حدٍّ يُقرأُ المحوُ دولةً لم تُوقَفْ يوماً.
  assert.equal(bare.read().state, 'running');
  assert.equal(bare.read().epoch, 0);
});

test('WL-664: ملفُّ الحدِّ غائبٌ أو تالفٌ ⇒ مغلقٌ (‏`halted`) بلا استثناء، والسببُ محفوظ؛ والقارئُ لا يرفعُه', () => {
  for (const [name, content] of /** @type {Array<[string, string | null]>} */ ([
    ['absent', null],
    ['garbage', 'x\n'],
    ['negative', '-1\n'],
  ])) {
    const ctx = setup();
    ctx.writer.halt('أ');
    ctx.writer.resume('ب');
    if (content !== null) writeFileSync(ctx.floorFile, content);
    const floor = readerEpochFloor(ctx.floorFile);
    const reader = new HaltSwitch(ctx.file, ctx.king, {
      fsync: false,
      readOnly: true,
      epochFloor: floor,
    });
    const reading = reader.read();
    assert.equal(reading.state, 'halted', name);
    assert.equal(reading.problem, 'STALE_HALT_DIRECTIVE', name);
    assert.match(String(floor.lastError), /ENOENT|EPOCH_FLOOR_CORRUPT/u, name);
    assert.throws(() => floor.raise(5), /READER_FLOOR_READ_ONLY/u);
  }
});

test('WL-664: حدٌّ سليمٌ لا يُغلِقُ ما هو سليم — `running` بعدَ الاستئنافِ وحدٌّ ≤ العهد', () => {
  const ctx = setup();
  ctx.writer.halt('أ');
  ctx.writer.resume('ب');
  for (const value of ['0', '1', '2']) {
    writeFileSync(ctx.floorFile, `${value}\n`);
    const floor = readerEpochFloor(ctx.floorFile);
    const reader = new HaltSwitch(ctx.file, ctx.king, {
      fsync: false,
      readOnly: true,
      epochFloor: floor,
    });
    assert.equal(reader.read().state, 'running', value);
    assert.equal(reader.read().problem, undefined, value);
    assert.equal(floor.lastError, null);
  }
  // وحدٌّ فوقَ العهدِ (‏تراجعٌ للملفّاتِ إلى توجيهٍ أقدم) ⇒ مغلق.
  writeFileSync(ctx.floorFile, '3\n');
  const reader = new HaltSwitch(ctx.file, ctx.king, {
    fsync: false,
    readOnly: true,
    epochFloor: readerEpochFloor(ctx.floorFile),
  });
  assert.equal(reader.read().state, 'halted');
  assert.equal(reader.read().problem, 'STALE_HALT_DIRECTIVE');
});

test('WL-664: `scripts/worker.mjs` في الإنتاجِ بلا حدٍّ يخرجُ قبلَ أيِّ اتّصالٍ بالقاعدة ويُسمّي المتغيّر', () => {
  const ctx = setup();
  const pair = generateKeyPairSync('ed25519');
  const publicPem = String(pair.publicKey.export({ type: 'spki', format: 'pem' }));
  const env = {
    PATH: process.env['PATH'] ?? '',
    NODE_ENV: 'production',
    STATE_ENV: 'production',
    HALT_PUBLIC_KEY: publicPem,
    HALT_FILE: ctx.file,
    // قاعدةٌ غيرُ موجودة: إن وصلَ العاملُ إليها فالفحصُ لم يقعْ قبلَها.
    DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
  };
  const run = spawnSync(process.execPath, [WORKER, '--worker', 'wl664', '--once'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stderr, /XUUX_HALT_EPOCH_FLOOR/u, run.stderr);
  assert.doesNotMatch(run.stderr, /ECONNREFUSED/u, run.stderr);
});
