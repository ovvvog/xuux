/**
 * `WL-686`/S-2 — الحاجزُ `I13` مقيسٌ بطفراتٍ لا مُدَّعىً: كلُّ طريقٍ بديلٍ إلى الشبكةِ من إغلاقِ
 * استيراداتِ `src/inference` يُسقِطُه برمزِ خروجٍ `1` وبرسالةِ `I13` (‏لا بغيرِه من القواعد).
 *
 * الطفراتُ تُكتَبُ في **نسخةٍ مؤقّتةٍ** من الشجرةِ ويُشغَّلُ عليها الحاجزُ بـ`--root`؛ فلا يُمَسُّ ملفٌّ
 * في المستودع. والضابطُ: النسخةُ بلا طفرةٍ تمرُّ (‏خروجٌ `0`)، فالرسوبُ أثرُ الطفرةِ لا أثرُ النسخ.
 *
 * و`I13` **فحصٌ ساكنٌ بأفضلِ جهدٍ لا عزل**: الضمانُ وقتَ التشغيلِ علامةُ البوابةِ الحقيقيّةِ (‏S-1).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUARD = path.join(ROOT, 'scripts', 'guard-inference.mjs');
const PROVIDERS = path.join('src', 'inference', 'providers.mjs');
const ADAPTER = path.join('src', 'inference', 'adapters', 'https.mjs');

/** @param {string} root */
const runGuard = (root) =>
  spawnSync(process.execPath, [GUARD, '--root', root], { encoding: 'utf8', timeout: 60_000 });

/** @type {Array<[string, string, string]>} [الوصف، الملفّ، السطرُ المُلحَق] */
const MUTATIONS = [
  ['C1: استيرادٌ ساكنٌ لـ`node:https`', PROVIDERS, "import 'node:https';"],
  ['C2: نداءُ `fetch(`', PROVIDERS, "export const c2 = () => fetch('https://x.invalid');"],
  [
    'M1: استيرادٌ ديناميكيٌّ بنصٍّ قالبيّ',
    PROVIDERS,
    'export const m1 = () => import(`node:https`);',
  ],
  [
    'M2: `createRequire` لـ`node:https`',
    PROVIDERS,
    "import { createRequire } from 'node:module'; export const m2 = () => createRequire(import.meta.url)('node:https');",
  ],
  [
    'M2b: `createRequire` لـ`https` في المُوائم',
    ADAPTER,
    "import { createRequire as cr } from 'node:module'; export const m2b = () => cr(import.meta.url)('https');",
  ],
  ['M3: `node:dns`', PROVIDERS, "import dns from 'node:dns'; export const m3 = dns;"],
  [
    'M4: فهرسةُ `globalThis` لبلوغِ `fetch`',
    ADAPTER,
    "export const m4 = (u) => globalThis['fe' + 'tch'].call(null, u);",
  ],
  [
    'M5: استيرادٌ ديناميكيٌّ بمتغيّر',
    ADAPTER,
    "const m5spec = 'node:' + 'https'; export const m5 = () => import(m5spec);",
  ],
  [
    'M6: `node:child_process`',
    ADAPTER,
    "import { execFile } from 'node:child_process'; export const m6 = execFile;",
  ],
  [
    'M7: `node:worker_threads`',
    PROVIDERS,
    "import { Worker } from 'node:worker_threads'; export const m7 = Worker;",
  ],
  ['M8: `node:vm`', PROVIDERS, "import vm from 'node:vm'; export const m8 = vm;"],
  ['M9: `process.binding`', PROVIDERS, "export const m9 = () => process.binding('tcp_wrap');"],
  ['M10: `require(`', PROVIDERS, "export const m10 = (require) => require('https');"],
];

test('I13: كلُّ طريقٍ بديلٍ إلى الشبكةِ يُسقِطُ الحاجزَ، والنسخةُ بلا طفرةٍ تمرّ', () => {
  const copy = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-i13-')));
  fs.cpSync(path.join(ROOT, 'src'), path.join(copy, 'src'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'config'), path.join(copy, 'config'), { recursive: true });
  for (const dir of ['inference', 'helpers']) {
    fs.cpSync(path.join(ROOT, 'tests', dir), path.join(copy, 'tests', dir), { recursive: true });
  }
  const control = runGuard(copy);
  assert.equal(
    control.status,
    0,
    `الضابط: النسخةُ بلا طفرةٍ تمرّ\n${control.stdout}${control.stderr}`,
  );

  for (const [label, file, line] of MUTATIONS) {
    const target = path.join(copy, file);
    const original = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, `${original}\n${line}\n`);
    try {
      const result = runGuard(copy);
      const output = `${result.stdout}${result.stderr}`;
      assert.equal(result.status, 1, `${label}: الحاجزُ يرسب\n${output}`);
      assert.match(
        output,
        new RegExp(`I13: \`${file.replaceAll('\\', '\\\\').replaceAll('.', '\\.')}\``, 'u'),
        `${label}: الرسوبُ من \`I13\` على الملفِّ المُطفَّر`,
      );
    } finally {
      fs.writeFileSync(target, original);
    }
  }
  assert.equal(runGuard(copy).status, 0, 'الاستعادةُ تمرّ');
});
