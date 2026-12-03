// قاعدةُ بقاءِ التاريخِ لخطّافِ `pre-push` (‏`WL-674`).
//
// **الفجوةُ المقيسة (‏WL-673):** `guard:project-state` يقيسُ بقاءَ التاريخِ على القاعدةِ الحرفيّةِ في CI
// (‏`origin/<GITHUB_BASE_REF>`، `WL-584`) أمّا محلّيّاً فلا يقيسُه إلا بـ`PROJECT_STATE_HISTORY_BASE` صراحةً —
// والخطّافُ لم يكن يمرّرُه. فدفعُ فرعٍ فوقَ فرعِ التكاملِ كانَ يمرُّ محلّيّاً بما يرسبُ في CI (‏حذفُ مُدخلةٍ على
// التكاملِ لم تبلغْ `main`). والحاجزُ نفسُه لا يُغيَّر: «بلا قاعدةٍ صريحةٍ لا قياسَ خارجَ CI» توكيدٌ قائم
// (‏`WL-584`، `tests/tooling/guard-project-state.test.mjs`) — فالخطّافُ هو الذي يختار.
//
// **القاعدة:** قيمةٌ صريحةٌ غيرُ فارغةٍ تُحترَم كما هي. وإلا فأوّلُ فرعٍ غيرِ `main` من `on.push.branches` في
// `.github/workflows/ci.yml` (‏فروعُ التكاملِ المصرَّحة — مصدرٌ واحد، لا قائمةٌ ثانية) نسختُه البعيدةُ
// `origin/<b>` موجودةٌ وسلفٌ لـ`HEAD`. وإلا لا شيء (‏فرعٌ فوقَ `main` مباشرةً: قياسُ `main` وحدَه يكفي).
//
// **حدٌّ معلَن:** في المكدَّسِ (‏فرعٌ فوقَ فرعٍ فوقَ التكامل) يُقاسُ على التكاملِ لا على الأبِ المباشر —
// CI يقيسُ على الأب. فالخطّافُ يُضيِّقُ الفجوةَ ولا يُغلقُها كلَّها؛ والحكمُ النهائيُّ لـCI.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * فروعُ التكاملِ المصرَّحةُ في سيرِ العمل: `on.push.branches` بلا `main`، بترتيبِها.
 * @param {string} ciYamlText
 * @returns {string[]}
 */
export function integrationBranches(ciYamlText) {
  const doc = parse(ciYamlText);
  const branches = doc?.on?.push?.branches;
  if (!Array.isArray(branches)) return [];
  return branches.filter((b) => typeof b === 'string' && b !== '' && b !== 'main');
}

/**
 * @param {{ explicit?: string | undefined, candidates: string[],
 *           exists: (ref: string) => boolean, isAncestor: (ref: string) => boolean }} input
 * @returns {string | null}
 */
export function pickHistoryBase({ explicit, candidates, exists, isAncestor }) {
  if (explicit !== undefined && explicit !== '') return explicit;
  for (const b of candidates) {
    const ref = `origin/${b}`;
    if (exists(ref) && isAncestor(ref)) return ref;
  }
  return null;
}

/** @param {string} cwd */
export function resolveForRepo(cwd) {
  /** @param {string[]} args */
  const ok = (args) => {
    try {
      execFileSync('git', args, { cwd, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  let text;
  try {
    text = readFileSync(path.join(cwd, '.github/workflows/ci.yml'), 'utf8');
  } catch {
    text = '';
  }
  return pickHistoryBase({
    explicit: process.env['PROJECT_STATE_HISTORY_BASE'],
    candidates: text === '' ? [] : integrationBranches(text),
    exists: (ref) => ok(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]),
    isAncestor: (ref) => ok(['merge-base', '--is-ancestor', ref, 'HEAD']),
  });
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const r = resolveForRepo(process.cwd());
  if (r !== null) process.stdout.write(`${r}\n`);
}
