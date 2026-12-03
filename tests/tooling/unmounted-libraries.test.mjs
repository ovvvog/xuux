// اختبارُ تصنيفِ المكتباتِ غيرِ المركَّبة — `LIVE-81` (‏`WL-669`).
//
// **ما يُقاس:** أنّ كلَّ وحدةٍ في `src/` لا يبلغُها أيُّ مسارٍ يُشغَّلُ مُصنَّفةٌ في
// `config/unmounted-libraries.yaml` بسببٍ وما يلزمُ لتركيبِها، وأنّ التصنيفَ لا يكذبُ: وحدةٌ
// صارت مبلوغةً وبقيت مُصنَّفةً ⇒ رسوب. والأداةُ تُنادى عمليّةً ابنةً ويُقاسُ رمزُ خروجِها.
//
// **وحاجزٌ لم يُرَ رافضاً لا يُعرَفُ أيَرفض:** ثلاثُ طفراتٍ على نسخةٍ مؤقّتةٍ من الملفّ:
//   ② حذفُ صفٍّ ⇒ وحدتُه في `unclassifiedZero`.
//   ③ تصنيفُ وحدةٍ مبلوغة (‏`persistence`) ⇒ `staleClassified`.
//   ④ سببٌ فارغ ⇒ `malformed`.
// و⑤ الأعدادُ الخامُّ على stdout لا يُغيِّرُها التصنيف (‏ليس إخفاءً).
// و⑥ انحدارٌ: بعدَ `npm run build` كانَ `.mjs` المولَّدُ يجعلُ `root-of-trust` صفراً كاذباً (‏رسبَ به ① في `pre-push`).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

import { registerTmpRoot } from '../helpers/tmp-roots.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(ROOT, 'scripts/measure-runtime-reach.mjs');
const CLASSIFIED = path.join(ROOT, 'config/unmounted-libraries.yaml');

/** كلُّ مسارٍ يُشغَّل: نصوصُ `scripts/` غيرُ الحواجزِ والعميل. */
const ENTRIES = [
  ...fs
    .readdirSync(path.join(ROOT, 'scripts'))
    .filter((f) => f.endsWith('.mjs') && !f.startsWith('guard-'))
    .map((f) => path.join('scripts', f)),
  'clients/state-reader/read-state.mjs',
];

/**
 * @param {string[]} extra
 * @returns {{ status: number | null, raw: Record<string, { total: number, reached: number }>, verdict: any }}
 */
function measure(extra) {
  const r = spawnSync(process.execPath, [TOOL, ...extra, ...ENTRIES], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const verdictLine = r.stderr.trim().split('\n').pop() ?? '';
  return {
    status: r.status,
    raw: JSON.parse(r.stdout.trim()),
    verdict: verdictLine.startsWith('{') ? JSON.parse(verdictLine) : null,
  };
}

/** @param {(doc: { entries: any[] }) => void} mutate */
function mutated(mutate) {
  const doc = YAML.parse(fs.readFileSync(CLASSIFIED, 'utf8'));
  mutate(doc);
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'xuux-wl669-')));
  const file = path.join(dir, 'unmounted.yaml');
  fs.writeFileSync(file, YAML.stringify(doc));
  return file;
}

test('① الشجرةُ القائمة: كلُّ وحدةٍ بصفرٍ مُصنَّفةٌ، ولا تصنيفَ قديمٌ ⇒ 0', () => {
  const r = measure(['--classified', CLASSIFIED]);
  assert.deepEqual(r.verdict, {
    unclassifiedZero: [],
    staleClassified: [],
    unknownClassified: [],
    malformed: [],
  });
  assert.equal(r.status, 0);
  const zero = Object.keys(r.raw).filter((m) => r.raw[m]?.reached === 0);
  assert.ok(zero.length > 0, 'لا وحدةَ بصفرٍ — فليُحذَفْ صفُّها من التصنيف');
});

test('② حذفُ صفِّ `egress` ⇒ رسوبٌ يُسمّيه', () => {
  const file = mutated((doc) => {
    doc.entries = doc.entries.filter((e) => e.module !== 'egress');
  });
  const r = measure(['--classified', file]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.verdict.unclassifiedZero, ['egress']);
});

test('③ تصنيفُ وحدةٍ مبلوغةٍ (‏`persistence`) ⇒ رسوبٌ بتصنيفٍ قديم', () => {
  const file = mutated((doc) => {
    doc.entries.push({ module: 'persistence', step: 'x', reason: 'x', mountRequires: 'x' });
  });
  const r = measure(['--classified', file]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.verdict.staleClassified, ['persistence']);
});

test('④ سببٌ فارغٌ ⇒ رسوبٌ بصفٍّ معيب', () => {
  const file = mutated((doc) => {
    for (const e of doc.entries) if (e.module === 'inference') e.reason = '  ';
  });
  const r = measure(['--classified', file]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.verdict.malformed, ['inference']);
  assert.ok(r.verdict.unclassifiedZero.includes('inference'));
});

test('⑤ الأعدادُ الخامُّ لا يُغيِّرُها التصنيف', () => {
  const plain = measure([]);
  assert.equal(plain.status, 0);
  assert.equal(plain.verdict, null);
  assert.deepEqual(measure(['--classified', CLASSIFIED]).raw, plain.raw);
});

test('⑥ `.mjs` مولَّدٌ بجوارِ مصدرِه `.mts` لا يجعلُ الوحدةَ صفراً كاذباً (‏ما بعدَ `npm run build`)', () => {
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'xuux-wl669-build-')));
  fs.mkdirSync(path.join(dir, 'src', 'built'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'built', 'x.mts'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'built', 'x.mjs'), 'export const x = 1;\n');
  fs.writeFileSync(
    path.join(dir, 'entry.mjs'),
    "import { x } from './src/built/x.mjs';\nvoid x;\n",
  );
  const r = spawnSync(process.execPath, [TOOL, 'entry.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), { built: { total: 1, reached: 1 } });
});
