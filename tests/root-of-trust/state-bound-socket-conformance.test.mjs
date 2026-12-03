// tests/root-of-trust/state-bound-socket-conformance.test.mjs
//
// `WL-673` (‏`R3-A-01`/`EXT-6`): فحصُ العقدِ المستقلُّ عن المصدر يُقاسُ هنا على مرجعِ الاختبارِ
// القائم، وعلى مرجعٍ ملفّيٍّ للاختبارِ يدّعي الدوام، وعلى خمسةِ موائماتٍ مكسورةٍ عمداً — كلٌّ
// يجبُ أن يكشفَه بندٌ مسمّى. لا موائمَ إنتاجيٌّ هنا ولا اسمٌ يُضافُ إلى `SUPPORTED_FRESHNESS_BACKENDS`.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  FreshnessAdvanceError,
  FRESHNESS_GENESIS_ANCHOR,
  InMemoryFreshnessSocket,
  InMemoryStateBoundFreshnessSocket,
  judgeStateAdvance,
} from '../../src/root-of-trust/freshness-socket.mjs';
import {
  checkStateBoundContract,
  productionAdmissibility,
} from '../helpers/state-bound-socket-conformance.mjs';

/** مرجعٌ ملفّيٌّ للاختبارِ وحدَه: يدومُ عبرَ إعادةِ الفتح، ويُقيِّدُ الكتّابَ في العمليّةِ بطابور. */
class FileStateBoundSocket {
  stateBound = /** @type {const} */ (true);
  testFixture = true;
  /** @type {Promise<unknown>} */
  #queue = Promise.resolve();
  /** @param {string} file */
  constructor(file) {
    this.file = file;
  }
  async read() {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      return { epoch: BigInt(raw.epoch), anchor: raw.anchor };
    } catch {
      return { epoch: 0n, anchor: FRESHNESS_GENESIS_ANCHOR };
    }
  }
  /** @param {any} from @param {any} to */
  advanceState(from, to) {
    const run = this.#queue.then(async () => {
      const verdict = judgeStateAdvance(await this.read(), from, to);
      if (verdict === 'apply') {
        writeFileSync(
          `${this.file}.tmp`,
          JSON.stringify({ epoch: `${to.epoch}`, anchor: to.anchor }),
        );
        renameSync(`${this.file}.tmp`, this.file);
      }
      return this.read();
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

/** @returns {{ open(): Promise<any>, reopen(): Promise<any>, dir: string }} */
function fileFactory() {
  const dir = mkdtempSync(join(tmpdir(), 'xuux-wl673-'));
  let n = 0;
  /** @type {string} */
  let last = '';
  return {
    dir,
    async open() {
      n += 1;
      last = join(dir, `ref-${n}.json`);
      return new FileStateBoundSocket(last);
    },
    async reopen() {
      return new FileStateBoundSocket(last);
    },
  };
}

const memoryFactory = { open: async () => new InMemoryStateBoundFreshnessSocket() };

test('WL-673 ①: مرجعُ الاختبارِ في الذاكرة يطابقُ العقدَ C1–C9 — ويُرفَضُ إنتاجيّاً (‏testFixture، not-durable)', async () => {
  assert.deepEqual(await checkStateBoundContract(memoryFactory), []);
  assert.deepEqual(productionAdmissibility(await memoryFactory.open(), memoryFactory), [
    'testFixture',
    'not-durable',
  ]);
});

test('WL-673 ②: مرجعٌ ملفّيٌّ يدّعي الدوام يطابقُ C1–C10 — ويبقى مرفوضاً إنتاجيّاً بعَلَمِ الاختبار', async () => {
  const f = fileFactory();
  try {
    assert.deepEqual(await checkStateBoundContract(f), []);
    assert.deepEqual(productionAdmissibility(await f.open(), f), ['testFixture']);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('WL-673 ③ طفرة: موائمٌ أعمى عن المرساة (‏عدّادٌ يقارنُ العهدَ وحدَه) ⇒ C4 وC5', async () => {
  const factory = {
    open: async () => {
      const s = new InMemoryStateBoundFreshnessSocket();
      /** @type {any} */
      let cur = { epoch: 0n, anchor: FRESHNESS_GENESIS_ANCHOR };
      s.read = async () => cur;
      // يقارنُ العهدَ وحدَه: يتقدّمُ إن كانَ `to` التاليَ للمرجع، أيّاً كانت المرساتان.
      s.advanceState = async (from, to) => {
        if (to.anchor === '' || to.epoch !== from.epoch + 1n) {
          throw new FreshnessAdvanceError('FRESHNESS_ADVANCE_INVALID', cur);
        }
        if (from.epoch > cur.epoch)
          throw new FreshnessAdvanceError('FRESHNESS_REFERENCE_BEHIND', cur);
        if (cur.epoch >= to.epoch) return cur;
        cur = to;
        return cur;
      };
      return s;
    },
  };
  const v = await checkStateBoundContract(factory);
  assert.ok(
    v.some((x) => x.startsWith('C4-fork')),
    v.join('\n'),
  );
  assert.ok(
    v.some((x) => x.startsWith('C5-stale')),
    v.join('\n'),
  );
});

test('WL-673 ④ طفرة: تكرارٌ يتقدّمُ ثانية ⇒ C3', async () => {
  const factory = {
    open: async () => {
      const s = new InMemoryStateBoundFreshnessSocket();
      const advance = s.advanceState.bind(s);
      s.advanceState = async (from, to) => {
        const cur = await s.read();
        if (cur.epoch === to.epoch && cur.anchor === to.anchor) {
          s.force({ epoch: to.epoch + 1n, anchor: `${to.anchor}+` });
          return to;
        }
        return advance(from, to);
      };
      return s;
    },
  };
  const v = await checkStateBoundContract(factory);
  assert.ok(
    v.some((x) => x.startsWith('C3-idempotent')),
    v.join('\n'),
  );
});

test('WL-673 ⑤ طفرة: موائمٌ يدّعي الدوامَ ويعودُ إلى النشأةِ عندَ إعادةِ الفتح ⇒ C10', async () => {
  const factory = {
    open: async () => new InMemoryStateBoundFreshnessSocket(),
    reopen: async () => new InMemoryStateBoundFreshnessSocket(),
  };
  const v = await checkStateBoundContract(factory);
  assert.deepEqual(
    v.filter((x) => !x.startsWith('C10-durable')),
    [],
  );
  assert.ok(
    v.some((x) => x.startsWith('C10-durable')),
    v.join('\n'),
  );
});

test('WL-673 ⑥ طفرة: قراءةٌ ثمّ كتابةٌ بلا ذرّيّة (‏نافذةٌ بينهما) ⇒ C8', async () => {
  const factory = {
    open: async () => {
      const s = new InMemoryStateBoundFreshnessSocket();
      s.advanceState = async (from, to) => {
        const verdict = judgeStateAdvance(await s.read(), from, to);
        await new Promise((r) => setTimeout(r, 5));
        if (verdict === 'apply') s.force(to);
        return s.read();
      };
      return s;
    },
  };
  const v = await checkStateBoundContract(factory);
  assert.ok(
    v.some((x) => x.startsWith('C8-race')),
    v.join('\n'),
  );
});

test('WL-673 ⑦ طفرة: مقبسٌ قديمُ العقدِ (‏read/bump بلا ربطٍ بالحالة) ⇒ C1 ومرفوضٌ إنتاجيّاً', async () => {
  const legacy = new InMemoryFreshnessSocket();
  const factory = { open: async () => /** @type {any} */ (legacy) };
  /** @type {string[]} */
  let v;
  try {
    v = await checkStateBoundContract(factory);
  } catch (error) {
    v = [`C1-shape: رمى ${String(error)}`];
  }
  assert.ok(
    v.some((x) => x.startsWith('C1-shape')),
    v.join('\n'),
  );
  assert.ok(productionAdmissibility(legacy, factory).includes('not-state-bound'));
});
