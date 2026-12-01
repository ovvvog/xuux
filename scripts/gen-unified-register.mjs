#!/usr/bin/env node
// مولِّدُ السجلِّ الموحَّدِ للديونِ غيرِ المُعلَّمةِ بالإغلاق — `docs/roadmap/UNIFIED_DEBT_REGISTER.md` (‏`WL-648`).
//
// **ما يفعلُه:** يقرأُ `docs/roadmap/06-debt-register.md` **قراءةً فقط** فيأخذُ الصفوفَ التي لا تحملُ علامةَ
// إغلاقٍ صريحةً بمحلِّلِ `parseDebtRows` نفسِه الذي يعدُّ به `docs/HANDOFF.md` §2، ويضمُّ إلى كلٍّ خلايا صفِّه في
// مصفوفةِ §8 (‏`WL-580`)، ويُضيفُ تصنيفَ المالكِ الفعليِّ بعدَ التفويض. ولا يكتبُ في السجلِّ ولا يُغلِقُ دَيناً.
//
// **الاستعمال:** `node scripts/gen-unified-register.mjs --write` يكتبُ الوثيقة، و`--check` يقارنُها بايتاً ببايتٍ
// (‏`1` إن انزاحت)، وبلا خيارٍ يطبعُها.
//
// **حدٌّ معلَنٌ:** غيابُ العلامةِ لا يعني «مفتوحاً» (‏`DOC-23`)؛ والحكمُ لصفِّ السجلِّ لا لهذه الوثيقة. وتصنيفُ
// «سيادة المالك» قائمةٌ صريحةٌ هنا (‏`SOVEREIGN`) بسببٍ لكلِّ معرِّف، لا استنتاجٌ آليٌّ من النصّ.

import crypto from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseDebtRows, splitTableCells } from './lib/project-state.mjs';

export const REGISTER = 'docs/roadmap/06-debt-register.md';
export const OUTPUT = 'docs/roadmap/UNIFIED_DEBT_REGISTER.md';

/** أصنافُ §8 كما يعرّفُها السجلّ. @type {Readonly<Record<string, string>>} */
const CLASS_LABELS = {
  A: 'قابلٌ للإصلاحِ ضمنَ التفويض',
  B: 'منفَّذٌ جزئيّاً',
  C: 'يتطلّبُ قرارَ المالك',
  D: 'يتطلّبُ المجلسَ أو جهةً مستقلّة',
  E: 'يتطلّبُ بيئةً أو عتاداً',
  F: 'وصفٌ يُصحَّحُ بدليل',
};

/**
 * ما يبقى للمالكِ بعدَ التفويض: الملكيّةُ، والمفاتيحُ، والالتزاماتُ الخارجيّةُ الملزِمة، وشراءُ العتاد، والنشرُ
 * الإنتاجيّ. كلُّ معرِّفٍ هنا بسببِه؛ وما سواه «منفّذ (مفوَّض)».
 * @type {Readonly<Record<string, string>>}
 */
export const SOVEREIGN = {
  'R3-A-01': 'عتادُ TPM ومرجعُ حداثةٍ إنتاجيّ (‏`EXT-6`)',
  'DOC-19': 'ملكيّةُ المستودع: عموميّتُه وحمايةُ `main` (‏`EXT-1`)',
  'LIVE-24': 'مفاتيح: فصلُ مفتاحِ الأمرِ الملكيِّ وطقسُ توليدِه',
  'LIVE-28': 'مرجعُ حداثةٍ إنتاجيٌّ على عتاد (‏`LIVE-38`، `EXT-6`)',
  'LIVE-38': 'عتادٌ ومرجعٌ إنتاجيّ (‏`D2`/`EXT-6`)',
  'LIVE-39/PHYSICAL': 'شراءُ عتادٍ مخصّصٍ وإذنُ قطعٍ مُتلِف',
  'LIVE-75': 'إلزامُ السياجِ في الإنتاجِ وعتادُ المفاتيح',
  'LIVE-78/DIGEST-COVERAGE': 'توقيعُ البيانِ بمفتاح (‏والتغطيةُ نفسُها هندسيّةٌ مفوَّضة)',
  'EXT-1': 'ملكيّةُ المستودعِ وخطّةُ GitHub (‏`M0.06`)',
  'EXT-2': 'قرارٌ سياديٌّ موقَّع (‏`M11.09`)',
  'EXT-3': 'إعلانُ `G11`/«100%» — التزامٌ خارجيّ (‏المادة 8)',
  'EXT-6': 'عتادُ TPM وموافقاتُ ADR 0007',
  'RISK-0054': 'مصدرُ حداثةٍ إنتاجيٌّ وإقلاعٌ إنتاجيّ',
};

/**
 * صفّانِ يُذكَرانِ ديناً مفتوحاً في الذاكرةِ وليس لهما صفٌّ في السجلّ — يُضافانِ بمصدرِهما لا بصياغةٍ جديدة.
 * @type {ReadonlyArray<{ id: string, cells: readonly string[] }>}
 */
export const SUPPLEMENTS = [
  {
    id: 'RISK-0054',
    cells: [
      '`NO-GO` (‏بلا صفٍّ في السجلّ؛ «لا تعريفَ في المستودع» — [`RISK-0054-freshness-source-decision.md`](../decisions/RISK-0054-freshness-source-decision.md) §1)',
      'الأدلّةُ ق1–ق5 لرفعِ `NO-GO` (‏المرجعُ نفسُه §8)',
      '`SUPPORTED_FRESHNESS_BACKENDS` فارغةٌ في `scripts/production-entry.mjs` (‏المرجعُ نفسُه، الرأس) · `WL-509` · `WL-510`',
      'مصفوفةُ القبولِ في ADR 0007 الملحق هـ §10: المستويان 1–2 قائمان، و3–4 على عتاد',
      '—',
      'جولاتُ المجلسِ على الملحقِ هـ (‏آخرُها `WL-449`، المرجعُ نفسُه §3)',
      'قرارُ المالكِ ق-1: تثبيتُ تعريفِه وشرطِ رفعِه (‏المرجعُ نفسُه §1، §9)',
      'قراراتُ §9 من المرجعِ ثمّ التنفيذُ على العتاد',
    ],
  },
  {
    id: 'WL-558',
    cells: [
      'السببُ مُثبَتٌ ومُصلَحٌ في الاختبار، والإغلاقُ بعدَ CI أخضرَ على التكامل (‏بلا صفٍّ في السجلّ؛ [`wl558-clean-environment-diagnosis`](../ops/wl558-clean-environment-diagnosis-2026-12-01.md)، `WL-646`)',
      'CI أخضرُ على فرعِ التكاملِ بعدَ دمجِ `WL-644`/`WL-646` (‏`WL-646` «ما لم يتمّ»)',
      'تجديدٌ يلتزمُ بعدَ `SIGKILL` و`killRoot` قرأَ الانقضاءَ قبلَه (‏المرجعُ نفسُه «السببُ الجذريّ») · `WL-558` · `WL-640` · `WL-644` · `WL-646`',
      '`tests/fence/sovereign-reaper-process.test.mjs`: اختبارُ انحدارِ «WL-558: تجديدٌ على الطريقِ عندَ SIGKILL…» بطفرة، و`afterEach` للعزل (‏`WL-644`)',
      '#654 · #658',
      'من العائلةِ نفسِها لا مستقلّة (‏`WL-646`: «مراجعةُ المنفِّذِ نفسِه لا تُحسَب»)',
      '`reaper_health` بلا `datname`: حدٌّ معلَنٌ مغلقٌ على الأمانِ بلا هجرة — قرارٌ هندسيٌّ مفوَّض (‏المرجعُ نفسُه)',
      'دمجُ الطلبين ثمّ CI أخضرُ على التكامل ⇒ إعلانُ الإغلاق',
    ],
  },
];

/**
 * يهرّبُ `|` غيرَ المهرَّبِ (‏GFM يقسمُ عليه ولو داخلَ الكود — `DOC-31`).
 * @param {string} cell
 * @returns {string}
 */
function escapeCell(cell) {
  return cell.replace(/(?<!\\)\|/gu, '\\|').trim() || '—';
}

/**
 * @param {string} text
 * @param {RegExp} pattern
 * @param {number} keep
 * @returns {string[]}
 */
function lastMentions(text, pattern, keep) {
  const nums = [...new Set([...text.matchAll(pattern)].map((m) => Number(m[1])))].sort(
    (a, b) => a - b,
  );
  return nums.slice(-keep).map(String);
}

/**
 * يقرأُ صفوفَ مصفوفةِ §8 بمعرِّفِها.
 * @param {string} text
 * @returns {Map<string, string[]>}
 */
export function parseMatrix(text) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^## 8\b/u.test(l));
  if (start === -1) return out;
  for (const line of lines.slice(start + 1)) {
    if (/^## /u.test(line)) break;
    if (!line.startsWith('| `')) continue;
    const cells = splitTableCells(line);
    const id = /^`([^`]+)`/u.exec(cells[0] ?? '');
    if (id !== null) out.set(String(id[1]), cells);
  }
  return out;
}

/**
 * @param {string} id
 * @param {string} decision
 * @param {string} cls
 * @returns {string}
 */
function effectiveOwner(id, decision, cls) {
  const reason = SOVEREIGN[id];
  if (reason !== undefined) return `**سيادة المالك** — ${reason}`;
  if (cls === 'D' || /مجلس|خارجي/u.test(decision)) {
    return 'منفّذ (مفوَّض) — **والإغلاقُ حكمُ المجلسِ أو المراجعِ المستقلّ** (‏لا يُفوَّض)';
  }
  return 'منفّذ (مفوَّض)';
}

/**
 * يولّدُ الوثيقةَ من نصِّ السجلّ.
 * @param {string} registerText
 * @returns {string}
 */
export function renderUnifiedRegister(registerText) {
  const rows = parseDebtRows(registerText);
  const open = rows.filter((r) => !r.closed);
  const matrix = parseMatrix(registerText);
  const lines = String(registerText).split('\n');
  const digest = crypto.createHash('sha256').update(registerText).digest('hex').slice(0, 16);

  /** @type {string[]} */
  const body = [];
  /** @type {Record<string, number>} */
  const tally = { sovereign: 0, delegated: 0, council: 0 };
  /** @type {string[]} */
  const missingMatrix = [];
  for (const row of open) {
    const m = matrix.get(row.id);
    if (m === undefined) missingMatrix.push(row.id);
    const cell = (/** @type {number} */ i) => (m?.[i] ?? '').trim() || '—';
    const cls = (m?.[12] ?? '').trim();
    const sec = (/^(\d+(?:\.\d+)?)/u.exec(row.section) ?? ['', '?'])[1];
    const lineNo = lines.indexOf(row.line) + 1;
    const wls = lastMentions(row.line, /\bWL-(\d{3})\b/gu, 3).map(
      (n) => `\`WL-${n.padStart(3, '0')}\``,
    );
    const prs = lastMentions(row.line, /#(\d{2,4})\b/gu, 3).map((n) => `#${n}`);
    const decision = cell(6);
    const owner = effectiveOwner(row.id, decision, cls);
    if (owner.startsWith('**سيادة')) tally['sovereign'] = (tally['sovereign'] ?? 0) + 1;
    else if (owner.includes('المجلس')) tally['council'] = (tally['council'] ?? 0) + 1;
    else tally['delegated'] = (tally['delegated'] ?? 0) + 1;
    const deps = cell(11);
    body.push(
      [
        `\`${row.id}\``,
        `بلا علامةِ إغلاق · صنف ${cls || '؟'} (‏${CLASS_LABELS[cls] ?? 'غيرُ مصنَّفٍ في §8'})`,
        cell(9),
        `§${sec} س${lineNo} · §8: ${cell(2)}${wls.length > 0 ? ` · آخرُ المذكور: ${wls.join(' ')}` : ''}`,
        cell(8),
        prs.length > 0 ? prs.join(' ') : '—',
        cell(10),
        decision,
        deps === '—' ? cell(7) : `${cell(7)} · **المانع:** ${deps}`,
        owner,
      ]
        .map(escapeCell)
        .join(' | '),
    );
  }
  for (const s of SUPPLEMENTS) {
    const owner = effectiveOwner(s.id, '', '');
    if (owner.startsWith('**سيادة')) tally['sovereign'] = (tally['sovereign'] ?? 0) + 1;
    else tally['delegated'] = (tally['delegated'] ?? 0) + 1;
    body.push([`\`${s.id}\``, ...s.cells, owner].map(escapeCell).join(' | '));
  }
  const openIds = new Set(open.map((r) => r.id));
  const extra = new Set(SUPPLEMENTS.map((s) => s.id));
  const staleSovereign = Object.keys(SOVEREIGN).filter((id) => !openIds.has(id) && !extra.has(id));

  const out = [
    '# السجلُّ الموحَّدُ للديونِ غيرِ المُعلَّمةِ بالإغلاق (‏`WL-648`)',
    '',
    '> ⛔ **مولَّدٌ لا مكتوبٌ بيدٍ:** `node scripts/gen-unified-register.mjs --write` (‏والتحقّقُ `--check`)، من',
    `> [\`06-debt-register.md\`](06-debt-register.md) قراءةً فقط (‏بصمةُ المصدر \`sha256:${digest}\`). **الحكمُ في كلِّ دَينٍ`,
    '> لصفِّه في السجلّ**؛ وهذه الوثيقةُ لا تُغلِقُ دَيناً ولا تُبدِّلُ مالكاً في السجلّ (‏`DOC-23`: غيابُ العلامةِ لا يعني «مفتوحاً»).',
    '',
    '**مصدرُ كلِّ عمود:** الصفُّ = كلُّ صفٍّ بلا علامةِ إغلاقٍ بمحلِّلِ `parseDebtRows` (‏كما في `docs/HANDOFF.md` §2) ·',
    '«الحالة» صنفُ §8 · «معيار الإغلاق» خليّةُ «دليلُ الإغلاق» في §8 (‏والمعيارُ الكاملُ في صفِّ §4/§6) · «الدليل» موضعُ',
    'الصفِّ (‏القسمُ ورقمُ السطر) ودليلُ وجودِه في §8 وآخرُ ثلاثِ مُدخلاتٍ مذكورةٍ في الصفّ · «الاختبارات» اختبارُ القبولِ في §8 ·',
    '«PR» آخرُ ثلاثةِ أرقامِ طلباتٍ مذكورةٍ في الصفّ · «المراجعة» خليّةُ «CI والمراجعة» · «القرار» قرارُ الصلاحيةِ في §8 ·',
    '«الخطوة التالية» الإصلاحُ المطلوبُ والمانع · «المالك الفعلي» تصنيفُ التفويضِ أدناه.',
    '',
    '**التفويض:** فوَّضَ المالكُ القراراتِ الهندسيّةَ والتحريريّةَ والتشغيليّةَ إلى المنفِّذ، وأبقى لنفسِه ما يمسُّ السيادة:',
    'الملكيّةَ والمفاتيحَ والالتزاماتِ الخارجيّةَ الملزِمةَ وشراءَ العتادِ والنشرَ الإنتاجيّ. **والتفويضُ لا ينقلُ حكمَ المراجعة:**',
    'المنفِّذُ ليس المراجعَ (‏المادة 11، [`AGENTS.md`](../../AGENTS.md) §1)، فصفٌّ إغلاقُه للمجلسِ يبقى كذلك. وقائمةُ «سيادة المالك»',
    'صريحةٌ بسببٍ لكلِّ معرِّفٍ في `SOVEREIGN` من المولِّد.',
    '',
    `**العدد:** ${open.length} صفّاً من السجلّ + ${SUPPLEMENTS.length} بلا صفٍّ فيه (‏\`RISK-0054\` و\`WL-558\`) — سيادة المالك ${tally['sovereign']} ·`,
    `منفّذ (مفوَّض) ${tally['delegated']} · منفّذ (مفوَّض) والإغلاقُ للمجلس ${tally['council']}.` +
      (missingMatrix.length > 0
        ? ` **بلا صفٍّ في §8:** ${missingMatrix.map((id) => `\`${id}\``).join(' ')}.`
        : '') +
      (staleSovereign.length > 0
        ? ` **في \`SOVEREIGN\` وليس مفتوحاً:** ${staleSovereign.map((id) => `\`${id}\``).join(' ')}.`
        : ''),
    '',
    '| ID | الحالة | معيار الإغلاق | الدليل | الاختبارات | PR | المراجعة | القرار | الخطوة التالية | المالك الفعلي |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...body.map((b) => `| ${b} |`),
    '',
  ];
  return out.join('\n');
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = process.cwd();
  const text = renderUnifiedRegister(readFileSync(path.join(root, REGISTER), 'utf8'));
  const args = process.argv.slice(2);
  if (args.includes('--write')) {
    writeFileSync(path.join(root, OUTPUT), text, 'utf8');
    console.log(`✅ كُتِبَ \`${OUTPUT}\` من \`${REGISTER}\`.`);
  } else if (args.includes('--check')) {
    const current = readFileSync(path.join(root, OUTPUT), 'utf8');
    if (current !== text) {
      console.error(`❌ \`${OUTPUT}\` منزاحٌ عن \`${REGISTER}\` — أعِدْ توليدَه بـ\`--write\`.`);
      process.exit(1);
    }
    console.log(`✅ \`${OUTPUT}\` يطابقُ مصدرَه.`);
  } else {
    process.stdout.write(text);
  }
}
