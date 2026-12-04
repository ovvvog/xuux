// tests/sim/freshness-nv/swtpm-port-pair.test.mjs
//
// WL-676 — رسوبُ `SIM_NO_FREE_PORTS` في CI ‏47232145549 (‏`swtpm-nv-pinned-binding` B3، 7 ms):
// `bind(0)` في Linux يعطي منفذاً فرديّاً و`connect()` يأخذُ الزوجيّ، وأدواتُ tpm2 تتركُ مقابسَ عميلٍ في
// TIME_WAIT على المنافذِ الزوجيّةِ المؤقّتةِ كلِّها تقريباً، فـ`p+1` محجوزٌ في المحاولاتِ كلِّها. هذه
// الاختباراتُ لا تحتاجُ swtpm: (‏١) آليّةُ النواةِ نفسُها مقيسةٌ، (‏٢) نموذجُ التشبّعِ يُسقِطُ المسلكَ القديمَ
// وينجحُ الجديد، (‏٣) النداءُ الحقيقيُّ يعطي زوجاً حرّاً خارجَ المدى المؤقّت.

import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { test } from 'node:test';

import { ephemeralPortRange, freePortPair, PAIR_FLOOR } from '../../../sim/freshness-nv/swtpm-harness.mjs';

/** @param {number} port @returns {Promise<string>} */
const listenCode = (port) =>
  new Promise((resolve) => {
    const s = createServer();
    s.on('error', (/** @type {NodeJS.ErrnoException} */ e) => resolve(String(e.code)));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve('OK')));
  });

test('WL-676: مقبسُ عميلٍ في TIME_WAIT يمنعُ listen على منفذِه رغمَ SO_REUSEADDR — الآليّةُ التي أسقطَت CI', async (t) => {
  if (ephemeralPortRange() === null) {
    t.diagnostic('لا مدى مؤقّتٌ معروف (‏ليس Linux) — الآليّةُ خاصّةٌ بـLinux');
    return;
  }
  const srv = createServer((c) => c.on('end', () => c.end()));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(undefined)));
  t.after(() => srv.close());
  const address = /** @type {import('node:net').AddressInfo} */ (srv.address());
  const client = connect(address.port, '127.0.0.1');
  await new Promise((r) => client.on('connect', r));
  const local = client.localPort;
  assert.ok(typeof local === 'number', 'مقبسٌ متّصلٌ بلا منفذٍ محلّيّ');
  client.end(); // العميلُ يغلقُ أوّلاً ⇒ TIME_WAIT عندَه
  await new Promise((r) => client.on('close', r));
  assert.equal(await listenCode(local), 'EADDRINUSE', `المنفذُ ${local} في TIME_WAIT لم يمنعِ listen`);
});

test('WL-676: المنافذُ الزوجيّةُ المؤقّتةُ مشبَّعةٌ ⇒ المسلكُ القديمُ يرسبُ، والزوجُ يُختارُ خارجَ المدى فينجح', async () => {
  const range = { low: 32768, high: 60999 };
  // نموذجُ ما قيسَ أثناءَ B2: كلُّ زوجيٍّ في المدى المؤقّتِ محجوز، وbind(0) يعطي فرديّاً فيه.
  const isFree = async (/** @type {number} */ p) => !(p >= range.low && p <= range.high && p % 2 === 0);
  let odd = range.low + 1;
  const anyPort = async () => {
    odd += 2;
    return odd;
  };

  // المسلكُ القديمُ (‏بلا مدى معروف ⇒ bind(0)) — يرسبُ كما رسبَ في CI.
  await assert.rejects(freePortPair({ range: null, isFree, anyPort }), { code: 'SIM_NO_FREE_PORTS' });

  let calls = 0;
  const p = await freePortPair({
    range,
    isFree,
    anyPort: async () => {
      calls += 1;
      return anyPort();
    },
    random: () => 0.5,
  });
  assert.equal(calls, 0, 'المسلكُ الجديدُ لا يعتمدُ bind(0) حينَ يُعرَفُ المدى');
  assert.ok(p >= PAIR_FLOOR && p + 1 < range.low, `الزوجُ (${p}, ${p + 1}) ليسَ خارجَ المدى المؤقّت`);
  // الحافّتان: أصغرُ وأكبرُ اختيارٍ ممكن يبقيانِ تحتَ المدى.
  assert.equal(await freePortPair({ range, isFree, random: () => 0 }), PAIR_FLOOR);
  assert.equal(await freePortPair({ range, isFree, random: () => 0.999999 }), range.low - 2);
});

test('WL-676: النداءُ الحقيقيُّ يعطي زوجاً حرّاً فعلاً، وخارجَ المدى المؤقّتِ حينَ يُعرَف', async () => {
  const range = ephemeralPortRange();
  const p = await freePortPair();
  assert.equal(await listenCode(p), 'OK');
  assert.equal(await listenCode(p + 1), 'OK');
  if (range !== null && range.low - 2 >= PAIR_FLOOR) assert.ok(p + 1 < range.low, `(${p}, ${p + 1}) داخلَ المدى المؤقّت`);
});

test('WL-676: قراءةُ المدى المؤقّت — صالحٌ يُقرأ، وتالفٌ أو غائبٌ ⇒ null (‏فيُرجَعُ إلى bind(0))', () => {
  assert.deepEqual(
    ephemeralPortRange(() => '32768\t60999\n'),
    { low: 32768, high: 60999 },
  );
  assert.equal(
    ephemeralPortRange(() => 'x y'),
    null,
  );
  assert.equal(
    ephemeralPortRange(() => {
      throw new Error('ENOENT');
    }),
    null,
  );
});
