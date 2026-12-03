// tests/sim/freshness-nv/swtpm-nv-conformance.test.mjs
//
// `WL-673` (‏`R3-A-01`/`EXT-6`): فحصُ العقدِ المستقلُّ عن المصدر (‏C1–C10) على مقبسِ NV في
// **محاكي** TPM (‏swtpm). كلُّ `open()` زوجُ فهارسَ جديدٌ مُهيَّأ، و`reopen()` مقبسٌ جديدٌ على
// الفهرسَين نفسَيهما **بعدَ إعادةِ تشغيلِ المحاكي** — فالدوامُ مقيسٌ عبرَ دورةِ تشغيلٍ لا في الذاكرة.
//
// **حدٌّ مُعلَن:** محاكٍ لا عتاد — `simulationOnly`، فيُرفَضُ إنتاجيّاً وهذا مُثبَتٌ أدناه. الغرضُ أنّ
// الفحصَ الذي سيُطلَبُ من موائمِ العتادِ (‏W-B/W-A/L) يعملُ على الشكلِ الذي سيأخذُه ذلك الموائم.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SwtpmInstance, toolsAvailable } from '../../../sim/freshness-nv/swtpm-harness.mjs';
import { SwtpmNvStateBoundSocket } from '../../../sim/freshness-nv/nv-state-bound-socket.mjs';
import {
  checkStateBoundContract,
  productionAdmissibility,
} from '../../helpers/state-bound-socket-conformance.mjs';
import { registerTmpRoot } from '../../helpers/tmp-roots.mjs';

const enabled = process.env.XUUX_TPM_SIM === '1' && (await toolsAvailable());
const skip = enabled ? false : 'يتطلّبُ XUUX_TPM_SIM=1 معَ swtpm وtpm2-tools (‏scripts/tpm-sim-ci.sh)';

test('WL-673 NV: مقبسُ NV في المحاكي يطابقُ العقدَ C1–C10 (‏الدوامُ عبرَ إعادةِ تشغيلِ المحاكي) ويُرفَضُ إنتاجيّاً', { skip }, async () => {
  const base = registerTmpRoot(mkdtempSync(join(tmpdir(), 'wl673-nv-')));
  const sw = new SwtpmInstance({ stateDir: join(base, 'swtpm-state') });
  mkdirSync(sw.stateDir, { recursive: true });
  await sw.start();
  try {
    let n = 0;
    /** @type {{ counterIndex: string, recordIndex: string } | null} */
    let last = null;
    const make = (/** @type {{ counterIndex: string, recordIndex: string }} */ idx) =>
      new SwtpmNvStateBoundSocket({
        tools: () => sw.tools(),
        ...idx,
        lockDir: join(base, `locks-${idx.counterIndex}`),
      });
    const factory = {
      async open() {
        n += 1;
        last = {
          counterIndex: `0x015001${(2 * n).toString(16).padStart(2, '0')}`,
          recordIndex: `0x015001${(2 * n + 1).toString(16).padStart(2, '0')}`,
        };
        const s = make(last);
        await s.provision();
        return /** @type {any} */ (s);
      },
      async reopen() {
        await sw.restart();
        return /** @type {any} */ (make(/** @type {any} */ (last)));
      },
    };
    assert.deepEqual(await checkStateBoundContract(factory), []);
    assert.deepEqual(productionAdmissibility(await factory.open(), factory), [
      'testFixture',
      'simulationOnly',
    ]);
  } finally {
    await sw.dispose();
    rmSync(base, { recursive: true, force: true });
  }
});
