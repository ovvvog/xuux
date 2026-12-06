// `WL-688` (‏م2 = ن1، ش3 = أ): سطحُ `RoyalConsole.attachGateway` — اختباراتٌ تكميليّةٌ لاختبارِ ⑦ب في
// `tests/door/production-door.test.mjs` (‏المعتمدِ ببصمتِه `14c2e6d2` فلا يُمَسّ). ⑦ب يقيسُ الفكَّ القديمَ
// بطبقتَين **مختلفتَين**، فتمرُّ معه طفرةُ نزعِ علَمِ `live` (‏المقارنةُ بالهويّةِ وحدَها تكفي هناك). وهنا تُقاسُ
// الحالةُ التي لا يكفي فيها إلّا العلَم: **الطبقةُ نفسُها** تُوصَلُ ثانيةً بعدَ فكِّها، ثمّ يُنادى الفكُّ القديم.
// وتُقاسُ معها حدودُ السطح: لا تبديلَ لطبقةٍ موصولة (‏حتّى بالكائنِ نفسِه)، والفكُّ يعيدُ الرفضَ المغلق،
// ومحاولةٌ مرفوضةٌ لا تُغيّرُ الوصلَ القائم.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONSOLE_ERRORS, RoyalConsole, loadConsolePolicy } from '../../src/console/index.mjs';
import { PersistentEventLog } from '../../src/root-of-trust/index.mjs';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

const POLICY = loadConsolePolicy({ dir: path.join(process.cwd(), 'config') });
const VIEW = POLICY.views[0];
if (VIEW === undefined) throw new Error('لا مشهدَ معلَنٌ في وثيقةِ الديوان.');

/** سجلٌّ دائمٌ حقيقيٌّ في دليلٍ مؤقّت: الديوانُ يرفضُ القراءةَ بلا أثر (‏`CONSOLE_AUDIT_REQUIRED`). */
const freshLog = () => {
  const directory = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'console-attach-')));
  return new PersistentEventLog(path.join(directory, 'events.log'), { fsync: false });
};
/** @param {unknown} gateway */
const consoleWith = (gateway) =>
  new RoyalConsole({ policy: POLICY, gateway: /** @type {never} */ (gateway), log: freshLog() });

/** @param {string} tag @param {string[][]} calls */
const fakeGateway = (tag, calls) => ({
  call: async (/** @type {{ route: string }} */ req) => {
    calls.push([tag, req.route]);
    return { route: req.route, policyId: null, session: tag, data: tag };
  },
});

const readView = (/** @type {RoyalConsole} */ rc) => rc.view({ view: VIEW.id });
const refusedClosed = (/** @type {RoyalConsole} */ rc) =>
  assert.rejects(
    readView(rc),
    (error) => /** @type {{ code?: string }} */ (error).code === CONSOLE_ERRORS.GATEWAY_REQUIRED,
  );

test('attachGateway: الفكُّ القديمُ لا يفكُّ وصلاً أحدثَ للطبقةِ نفسِها (‏علَمُ live)', async () => {
  assert.ok(VIEW !== undefined, 'لا مشهدَ معلَنٌ في وثيقةِ الديوان.');
  const rc = consoleWith(null);
  await refusedClosed(rc);
  /** @type {Array<[string, string]>} */
  const calls = [];
  const same = fakeGateway('S', calls);
  const detachOld = rc.attachGateway(same);
  detachOld();
  await refusedClosed(rc);
  const detachNew = rc.attachGateway(same);
  detachOld(); // فكٌّ قديمٌ مُكرَّرٌ والطبقةُ نفسُها موصولةٌ من جديد ⇒ بلا أثر.
  const read = await readView(rc);
  assert.equal(read.data, 'S');
  detachNew();
  await refusedClosed(rc);
  detachNew(); // مُكرَّرٌ بعدَ الفكّ ⇒ بلا أثرٍ ولا رمي.
  await refusedClosed(rc);
  assert.equal(calls.length, 1);
});

test('attachGateway: لا تبديلَ لطبقةٍ موصولة — ولا بالكائنِ نفسِه — والرفضُ لا يمسُّ الوصلَ القائم', async () => {
  /** @type {Array<[string, string]>} */
  const calls = [];
  const a = fakeGateway('A', calls);
  const rc = consoleWith(null);
  const detachA = rc.attachGateway(a);
  for (const other of [a, fakeGateway('B', calls)]) {
    assert.throws(
      () => rc.attachGateway(other),
      (error) => /** @type {{ code?: string }} */ (error).code === CONSOLE_ERRORS.GATEWAY_ATTACHED,
    );
  }
  const read = await readView(rc);
  assert.equal(read.data, 'A', 'وصلٌ مرفوضٌ بدّلَ الطبقةَ الموصولة.');
  detachA();
  await refusedClosed(rc);
  assert.deepEqual(calls, [['A', VIEW.route]]);
});

test('attachGateway: ديوانٌ رُكِّبَ بطبقةٍ يرفضُ الوصلَ فوقَها، وشكلٌ بلا call يُرفَضُ قبلَ أيِّ أثر', async () => {
  /** @type {Array<[string, string]>} */
  const calls = [];
  const rc = consoleWith(fakeGateway('C', calls));
  assert.throws(
    () => rc.attachGateway(fakeGateway('X', calls)),
    (error) => /** @type {{ code?: string }} */ (error).code === CONSOLE_ERRORS.GATEWAY_ATTACHED,
  );
  assert.equal((await readView(rc)).data, 'C');
  const bare = consoleWith(null);
  for (const bad of [null, undefined, {}, { call: 'x' }, 7, () => undefined]) {
    assert.throws(
      () => bare.attachGateway(/** @type {never} */ (bad)),
      (error) => /** @type {{ code?: string }} */ (error).code === CONSOLE_ERRORS.GATEWAY_REQUIRED,
      String(bad),
    );
  }
  await refusedClosed(bare);
});
