// @ts-nocheck — حزامُ `WL-348` نفسُه (‏`production-sovereign-rig.mjs`) بلا أنواع.
// `WL-673` — `LIVE-68` (‏`WL-664/T1`): عمليّةُ الجذرِ تنشرُ حدَّ العهدِ لملفِّ القارئ.
//
// قبلَه: العاملُ القارئُ يقرأُ `XUUX_HALT_EPOCH_FLOOR` (‏`WL-664`) ولا مكوّنَ يكتبُه، فحدٌّ لم يحفظْه
// المشغّلُ بعدَ إيقافٍ سياديٍّ يتركُ القارئَ يقرأُ محوَ الثلاثيّةِ `running`. والقياسُ هنا على
// `createProductionSystem` نفسِه بحزامِ `WL-348`، لا على نموذج.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { HaltSwitch } from '../../src/root-of-trust/index.mjs';
import { readerEpochFloor } from '../../src/fence/halt-integrity.mjs';
import {
  TestFreshnessSocket,
  boot,
  crownCommand,
  fixedKeys,
  haltAuthority,
  session,
  testVault,
  tmpRoot,
} from '../helpers/production-sovereign-rig.mjs';

const floorOf = (path) => readFileSync(path, 'utf8').trim();

/** يمحو الثلاثيّةَ (‏التوجيهُ والتاريخُ والعهد) كما في قياسِ `LIVE-68`. */
function eraseTriple(halt) {
  for (const f of [halt.file, halt.historyFile, halt.epochFile]) rmSync(f, { force: true });
}

async function haltViaCrown(system, secret) {
  const { opened } = await session(system, secret);
  const halt = system.rootOfTrust.haltSwitch;
  const reason = 'إيقافٌ سياديٌّ — WL-673/LIVE-68';
  const stop = crownCommand({ action: 'stop-state', target: 'state:sovereign', reason });
  const stopped = await system.royalConsole.issue({
    command: 'cmd:halt',
    royalCommand: stop.command,
    signature: stop.signature,
    sovereignSession: opened.token,
    haltCommand: haltAuthority(halt, 'halt', reason, stop.command.id),
  });
  assert.equal(stopped.status, 'executed');
  return halt;
}

describe('WL-673 — LIVE-68: الجذرُ ينشرُ حدَّ العهدِ للقارئ', () => {
  test('① الإقلاعُ ينشرُ الحدّ، والإيقافُ يرفعُه، ومحوُ الثلاثيّةِ بعدَه يُقرأُ عندَ القارئِ موقوفاً', async () => {
    const root = tmpRoot();
    const floorFile = join(root, 'reader-floor');
    const keys = { ...fixedKeys(), socket: new TestFreshnessSocket(0n, 'wl673') };
    const { secret, factorSecrets } = testVault();
    const system = await boot(root, {
      keys,
      factorSecrets,
      extraEnv: { XUUX_HALT_EPOCH_FLOOR: floorFile },
    });
    try {
      assert.equal(floorOf(floorFile), '0', 'الإقلاعُ لم ينشرِ الحدَّ للقارئ.');
      const halt = await haltViaCrown(system, secret);
      const epoch = halt.read().epoch;
      assert.ok(epoch >= 1);
      assert.equal(Number(floorOf(floorFile)), epoch, 'الإيقافُ لم يرفعْ حدَّ القارئِ إلى عهدِه.');

      // قارئٌ كالعاملِ (‏`scripts/worker.mjs`): `readOnly` بحدِّ الملفِّ نفسِه.
      const reader = new HaltSwitch(halt.file, halt.king, {
        readOnly: true,
        epochFloor: readerEpochFloor(floorFile),
      });
      const bare = new HaltSwitch(halt.file, halt.king, { readOnly: true });
      assert.equal(reader.read().state, 'halted');
      eraseTriple(halt);
      // الطفرة: لو لم ينشرِ الجذرُ الحدَّ (‏أو نشرَ 0) لقرأَ القارئُ `running` كالقارئِ بلا حدّ.
      const after = reader.read();
      assert.equal(after.state, 'halted', JSON.stringify(after));
      assert.equal(after.problem, 'HALT_DIRECTIVE_MISSING');
      assert.equal(after.epoch, epoch);
      // توصيفُ الأصل: القارئُ بلا حدٍّ يقرأُ المحوَ نفسَه `running` — وهذا ما يسدُّه النشر.
      assert.equal(bare.read().state, 'running');
    } finally {
      await system.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('② النشرُ لا يُخفِّضُ أبداً، والملفُّ التالفُ يُستبدَلُ بالحدِّ المركَّب', async () => {
    const root = tmpRoot();
    const floorFile = join(root, 'reader-floor');
    const keys = { ...fixedKeys(), socket: new TestFreshnessSocket(0n, 'wl673b') };
    const extraEnv = { XUUX_HALT_EPOCH_FLOOR: floorFile };
    try {
      writeFileSync(floorFile, '41\n');
      let system = await boot(root, { keys, extraEnv });
      await system.close();
      assert.equal(floorOf(floorFile), '41', 'النشرُ خفَّضَ حدّاً قائماً أعلى.');
      writeFileSync(floorFile, 'تالف\n');
      system = await boot(root, { keys, extraEnv });
      await system.close();
      assert.equal(floorOf(floorFile), '0', 'ملفٌّ تالفٌ بقيَ ولم يُستبدَلْ بالحدِّ المركَّب.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('③ مسارٌ غيرُ مطلقٍ يُرَدُّ عندَ الإقلاع، وغيابُ المتغيّرِ لا يكتبُ شيئاً', async () => {
    const root = tmpRoot();
    const keys = { ...fixedKeys(), socket: new TestFreshnessSocket(0n, 'wl673c') };
    try {
      await assert.rejects(
        boot(root, { keys, extraEnv: { XUUX_HALT_EPOCH_FLOOR: 'relative/floor' } }),
        (error) => /HALT_READER_FLOOR_PATH_INVALID/u.test(`${error.code} ${error.message}`),
      );
      assert.equal(existsSync(join(process.cwd(), 'relative', 'floor')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
