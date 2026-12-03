#!/usr/bin/env node
// WL-666 (‏مصفوفةُ الرؤية، المهمّة 5): يقيسُ أيُّ وحداتِ `src/` تُبلَغُ بالاستيرادِ الساكنِ من
// نقاطِ دخولٍ معطاة — «منفَّذٌ ومختبَرٌ» لا يعني «مركَّبٌ في مسارٍ يُشغَّل». قياسٌ لا حاجز:
// يقرأُ `import … from` و`import()` النصّيّةَ النسبيّةَ وحدَها (‏لا تحميلَ ديناميكيّاً بمتغيّر).
// الاستعمال: node scripts/measure-runtime-reach.mjs scripts/production-entry.mjs scripts/worker.mjs
//
// WL-669 (‏LIVE-81): `--classified <ملف>` يُضيفُ حكماً ولا يُغيِّرُ القياس — السطرُ على stdout هو
// الأعدادُ الخامُّ نفسُها، والحكمُ على stderr: وحدةٌ بصفرٍ بلا تصنيفٍ، أو تصنيفٌ لوحدةٍ مبلوغةٍ
// (‏تصنيفٌ قديم)، أو تصنيفٌ لوحدةٍ لا وجودَ لها ⇒ خروجٌ بـ1.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import YAML from 'yaml';

const IMPORT_RE =
  /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gmu;

/**
 * يحلُّ مُحدِّداً نسبيّاً إلى ملفٍّ قائم؛ و`.mjs` المولَّدُ يُقرأُ مصدرُه `.mts` إن وُجِد.
 * @param {string} from
 * @param {string} spec
 * @returns {string | null}
 */
function resolveSpec(from, spec) {
  if (!spec.startsWith('.')) return null;
  let target = path.resolve(path.dirname(from), spec);
  const mts = target.replace(/\.mjs$/u, '.mts');
  // WL-669: المصدرُ `.mts` يُقدَّمُ **ولو وُجِدَ** `.mjs` المولَّد — فالعدُّ أدناه يعدُّ المصدرَ
  // وحدَه، وبعدَ `npm run build` كانَ الاستيرادُ يُحلُّ إلى المولَّدِ فتُحسَبُ الوحدةُ صفراً كاذباً.
  if (target.endsWith('.mjs') && fs.existsSync(mts)) target = mts;
  return fs.existsSync(target) ? target : null;
}

/** @type {Set<string>} */
const seen = new Set();

/** @param {string} file */
function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(IMPORT_RE)) {
    const next = resolveSpec(file, match[1] ?? match[2] ?? match[3] ?? '');
    if (next !== null) walk(next);
  }
}

const argv = process.argv.slice(2);
/** @type {string | null} */
let classifiedFile = null;
const classifiedAt = argv.indexOf('--classified');
if (classifiedAt !== -1) {
  classifiedFile = argv[classifiedAt + 1] ?? null;
  if (classifiedFile === null) {
    console.error('--classified يتطلّبُ مسارَ ملفّ');
    process.exit(2);
  }
  argv.splice(classifiedAt, 2);
}
const entries = argv;
if (entries.length === 0) {
  console.error('الاستعمال: node scripts/measure-runtime-reach.mjs <نقطةُ دخول>…');
  process.exit(2);
}
for (const entry of entries) walk(path.resolve(entry));

/** @type {Record<string, { total: number, reached: number }>} */
const modules = {};
for (const rel of /** @type {string[]} */ (fs.readdirSync('src', { recursive: true }))) {
  if (!/\.(mjs|mts)$/u.test(rel) || rel.endsWith('.d.mts')) continue;
  const full = path.resolve('src', rel);
  // `.mjs` المولَّدُ بجوارِ `.mts` يُعَدُّ مرّةً واحدة (‏بمصدرِه).
  if (rel.endsWith('.mjs') && fs.existsSync(full.replace(/\.mjs$/u, '.mts'))) continue;
  const top = rel.split(path.sep)[0] ?? rel;
  const entry = (modules[top] ??= { total: 0, reached: 0 });
  entry.total += 1;
  if (seen.has(full)) entry.reached += 1;
}
console.log(JSON.stringify(modules));

if (classifiedFile !== null) {
  const doc = YAML.parse(fs.readFileSync(classifiedFile, 'utf8'));
  /** @type {Array<{ module?: unknown, reason?: unknown, mountRequires?: unknown }>} */
  const rows = Array.isArray(doc?.entries) ? doc.entries : [];
  /** @type {string[]} */
  const malformed = [];
  /** @type {Set<string>} */
  const classified = new Set();
  for (const row of rows) {
    const name = typeof row?.module === 'string' ? row.module : '';
    const ok =
      name !== '' &&
      typeof row.reason === 'string' &&
      row.reason.trim() !== '' &&
      typeof row.mountRequires === 'string' &&
      row.mountRequires.trim() !== '';
    if (!ok || classified.has(name)) malformed.push(name || '⟨بلا اسم⟩');
    else classified.add(name);
  }
  const verdict = {
    unclassifiedZero: Object.keys(modules)
      .filter((m) => modules[m]?.reached === 0 && !classified.has(m))
      .sort(),
    staleClassified: [...classified].filter((m) => (modules[m]?.reached ?? 0) > 0).sort(),
    unknownClassified: [...classified].filter((m) => !(m in modules)).sort(),
    malformed,
  };
  console.error(JSON.stringify(verdict));
  const failed = Object.values(verdict).some((list) => list.length > 0);
  process.exit(failed ? 1 : 0);
}
