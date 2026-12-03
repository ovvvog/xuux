// tests/authn/factor-secrets-credential-dir.test.mjs
//
// `LIVE-80` (‏`WL-673`): مزوِّدُ أسرارِ العاملِ الثاني من دليلِ اعتماد. كلُّ مسارِ رفضٍ برمزِه، ولا
// رسالةَ تحملُ المادّة، والتدويرُ استبدالُ ملفٍّ بلا إعادةِ تركيب؛ ثمّ مصادقةٌ حقيقيّةٌ عبرَ
// `KingAuthenticator` بالمزوِّدِ نفسِه. **المادّةُ مولَّدةٌ في زمنِ التشغيلِ في مجلدٍ مؤقّت — لا سرَّ إنتاجيّ.**

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

import {
  AUTHN_ERRORS,
  KingAuthenticator,
  factorCodeForStep,
  loadKingAuthPolicy,
} from '../../src/authn/index.mjs';
import {
  CREDENTIAL_DIR_ERRORS as E,
  createCredentialDirFactorSecrets,
} from '../../src/authn/factor-secrets-credential-dir.mjs';
import { KingIdentity, PersistentEventLog } from '../../src/root-of-trust/index.mjs';

const POLICY = loadKingAuthPolicy({ dir: path.join(process.cwd(), 'config') });
const NAMES = POLICY.devices.map((d) => d.factorRef);
const NAME = NAMES[0];
assert.ok(NAME !== undefined, 'السياسةُ بلا جهاز');

function credDir() {
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'wl673-cred-')));
  fs.chmodSync(dir, 0o700);
  return dir;
}

/** @param {string} dir @param {string} name @param {string | Buffer} material @param {number} [mode] */
function put(dir, name, material, mode = 0o400) {
  const file = path.join(dir, name);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, material, { mode: 0o600 });
  fs.chmodSync(file, mode);
  return file;
}

/**
 * يُثبِتُ الرفضَ برمزِه وأنّ الرسالةَ لا تحملُ المادّة.
 * @param {() => unknown} work @param {string} code @param {string | null} material
 */
function refuses(work, code, material) {
  try {
    work();
  } catch (error) {
    const e = /** @type {{ code?: string, message: string, stack?: string }} */ (error);
    assert.equal(e.code, code, e.message);
    if (material !== null) {
      assert.ok(!e.message.includes(material), 'الرسالةُ تحملُ المادّة');
      assert.ok(!(e.stack ?? '').includes(material), 'المكدّسُ يحملُ المادّة');
    }
    return;
  }
  assert.fail(`مرّ ولم يُرفَض (${code})`);
}

test('WL-673 ①: ملفٌّ 0400 يملكُه مستخدمُ العمليّة ⇒ المادّةُ بلا السطرِ الأخير؛ والتدويرُ استبدالُ ملفٍّ يُقرأُ في النداءِ التالي', () => {
  const dir = credDir();
  const a = randomBytes(32).toString('hex');
  put(dir, NAME, `${a}\n`);
  const p = createCredentialDirFactorSecrets({ dir, allowedNames: NAMES });
  assert.equal(p.read(NAME), a);
  const b = randomBytes(32).toString('hex');
  put(dir, NAME, b);
  assert.equal(p.read(NAME), b, 'التدويرُ لا يحتاجُ إعادةَ تركيب');
});

test('WL-673 ②: الدليلُ — غيرُ معلَنٍ أو نسبيٌّ أو غائبٌ أو يكتبُه غيرُ مالكِه ⇒ رفضٌ مسمّى', () => {
  refuses(
    () => createCredentialDirFactorSecrets({ dir: undefined, allowedNames: NAMES }),
    E.DIR_MISSING,
    null,
  );
  refuses(
    () => createCredentialDirFactorSecrets({ dir: 'rel/dir', allowedNames: NAMES }),
    E.DIR_UNSAFE,
    null,
  );
  const gone = path.join(credDir(), 'nope');
  refuses(
    () => createCredentialDirFactorSecrets({ dir: gone, allowedNames: NAMES }).read(NAME),
    E.DIR_MISSING,
    null,
  );
  for (const mode of [0o720, 0o702, 0o777]) {
    const dir = credDir();
    const m = randomBytes(32).toString('hex');
    put(dir, NAME, m);
    fs.chmodSync(dir, mode);
    refuses(
      () => createCredentialDirFactorSecrets({ dir, allowedNames: NAMES }).read(NAME),
      E.DIR_UNSAFE,
      m,
    );
  }
});

test('WL-673 ③: الاسمُ — غيرُ معلَنٍ في السياسة أو مسارٌ أو فارغ ⇒ رفضٌ قبلَ لمسِ القرص', () => {
  const dir = credDir();
  const m = randomBytes(32).toString('hex');
  put(dir, 'OTHER_SECRET', m);
  fs.writeFileSync(path.join(dir, '..', 'escape'), m);
  const p = createCredentialDirFactorSecrets({ dir, allowedNames: NAMES });
  for (const bad of ['OTHER_SECRET', '../escape', `${NAME}/x`, '', 'lower_case', 42]) {
    refuses(() => p.read(/** @type {any} */ (bad)), E.NAME_REFUSED, m);
  }
  refuses(
    () => createCredentialDirFactorSecrets({ dir, allowedNames: ['a/b'] }),
    E.NAME_REFUSED,
    null,
  );
  fs.rmSync(path.join(dir, '..', 'escape'), { force: true });
});

test('WL-673 ④: الملفُّ — غائب، رابطٌ رمزيّ، دليل، صلاحيّاتٌ غيرُ 400، مالكٌ آخر ⇒ رفضٌ مسمّى بلا مادّة', () => {
  const dir = credDir();
  const p = createCredentialDirFactorSecrets({ dir, allowedNames: NAMES });
  refuses(() => p.read(NAME), E.ABSENT, null);

  const m = randomBytes(32).toString('hex');
  const target = put(dir, 'REAL', m);
  fs.symlinkSync(target, path.join(dir, NAME));
  refuses(() => p.read(NAME), E.NOT_REGULAR, m);
  fs.rmSync(path.join(dir, NAME));

  fs.mkdirSync(path.join(dir, NAME));
  refuses(() => p.read(NAME), E.NOT_REGULAR, null);
  fs.rmdirSync(path.join(dir, NAME));

  for (const mode of [0o600, 0o440, 0o404, 0o444, 0o500, 0o000]) {
    put(dir, NAME, m, mode);
    // 000 لا يُفتَحُ لغيرِ الجذر ⇒ غائبٌ أو لا يُقرأ؛ والجذرُ يفتحُه ⇒ صلاحيّات.
    const expected = mode === 0o000 && process.getuid?.() !== 0 ? E.ABSENT : E.MODE;
    refuses(() => p.read(NAME), expected, m);
  }

  put(dir, NAME, m);
  const uid = process.getuid?.() ?? 0;
  const other = createCredentialDirFactorSecrets({
    dir,
    allowedNames: NAMES,
    expectedUid: uid + 1,
  });
  refuses(() => other.read(NAME), E.OWNER, m);
});

test('WL-673 ⑤: المادّةُ — قصيرةٌ أو فارغةٌ أو أكبرُ من 4096 أو بمحارفِ تحكّمٍ أو فراغٍ في طرفيها أو UTF-8 فاسد ⇒ رفض', () => {
  const dir = credDir();
  const p = createCredentialDirFactorSecrets({ dir, allowedNames: NAMES });
  /** @type {Array<[string, string | Buffer]>} */
  const cases = [
    [E.SIZE, ''],
    [E.SIZE, '\n'],
    [E.SIZE, 'x'.repeat(31)],
    [E.SIZE, `${'x'.repeat(31)}\n`],
    [E.SIZE, 'x'.repeat(4097)],
    [E.ENCODING, `${'x'.repeat(32)}\n\n`],
    [E.ENCODING, `${'x'.repeat(16)}\u0000${'x'.repeat(16)}`],
    [E.ENCODING, ` ${'x'.repeat(32)}`],
    [E.ENCODING, Buffer.concat([Buffer.from('x'.repeat(32)), Buffer.from([0xff, 0xfe])])],
  ];
  for (const [code, material] of cases) {
    put(dir, NAME, material);
    refuses(
      () => p.read(NAME),
      /** @type {string} */ (code),
      material.length >= 8 ? String(material) : null,
    );
  }
  put(dir, NAME, 'y'.repeat(4096));
  assert.equal(p.read(NAME).length, 4096, 'الحدُّ الأعلى مقبول');
});

test('WL-673 ⑥: مصادقةٌ حقيقيّةٌ عبرَ KingAuthenticator بالمزوِّد — الصحيحُ يُقبَل، والخطأُ والغيابُ يُرفَضانِ ولا يُسجَّلُ السرّ', async () => {
  const dir = credDir();
  const secret = randomBytes(32).toString('hex');
  put(dir, NAME, secret);
  const logDir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'wl673-log-')));
  const logFile = path.join(logDir, 'events.log');
  const log = new PersistentEventLog(logFile, { fsync: false });
  const king = new KingIdentity();
  const auth = new KingAuthenticator({
    policy: /** @type {never} */ (POLICY),
    king,
    log,
    factorSecrets: createCredentialDirFactorSecrets({ dir, allowedNames: NAMES }),
  });
  const device = POLICY.devices.find((d) => d.factorRef === NAME);
  assert.ok(device);
  const { stepSeconds, digits, algorithm } = POLICY.secondFactor;
  const code = (/** @type {string} */ s) =>
    factorCodeForStep({
      secret: s,
      step: Math.floor(Date.now() / 1000 / stepSeconds),
      digits,
      algorithm,
    });

  const session = await auth.authenticate({
    actorId: king.id,
    deviceId: device.id,
    factorCode: code(secret),
  });
  assert.ok(session && typeof session === 'object');

  await assert.rejects(
    auth.authenticate({
      actorId: king.id,
      deviceId: device.id,
      factorCode: code(randomBytes(32).toString('hex')),
    }),
  );

  fs.chmodSync(path.join(dir, NAME), 0o600);
  await assert.rejects(
    auth.authenticate({ actorId: king.id, deviceId: device.id, factorCode: code(secret) }),
    (/** @type {any} */ e) =>
      e.code === AUTHN_ERRORS.SECRET_MISSING && !String(e.message).includes(secret),
  );
  fs.rmSync(path.join(dir, NAME));
  await assert.rejects(
    auth.authenticate({ actorId: king.id, deviceId: device.id, factorCode: code(secret) }),
    (/** @type {any} */ e) => e.code === AUTHN_ERRORS.SECRET_MISSING,
  );
  log.close?.();
  assert.ok(!fs.readFileSync(logFile, 'utf8').includes(secret), 'السجلُّ يحملُ السرّ');
});
