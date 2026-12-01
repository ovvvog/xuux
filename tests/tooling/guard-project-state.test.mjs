// حاجزُ ذاكرةِ المشروعِ التنفيذيّةِ — `WL-329`.
//
// **السيناريو الذي يُغلَقُ:** وكيلٌ يُعدِّلُ `src/` ويدفعُ وينتهي رصيدُه، ثمّ يأتي آخرُ فيُحدِّثُ
// الوثائقَ في دفعةٍ لاحقة. كلُّ اختبارٍ هنا يبني **مستودعَ Git حقيقيّاً** في جذرٍ مؤقّتٍ بعقدِ
// `config/project-state.yaml` الحقيقيِّ نفسِه، ويُشغِّلُ الحاجزَ **عمليّةً منفصلةً** كما يُشغِّلُه
// الخطّافُ وCI، ويقرأُ رمزَ خروجِه ورموزَ القواعدِ في مخرَجِه — لا يستدعي دالّةً ويفترضُ مسارَها.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import {
  classifyPath,
  affectedFilesSection,
  declaredPaths,
  evaluateProjectState,
  parseManifest,
  parseWorkLog,
  entryText,
  parseDebtRows,
  renderHandoff,
  clipMarkdown,
  clipIsFaithful,
  clipIsClosed,
  clipFallback,
  gfmHazard,
  visibleNormalized,
  markdownProfile,
  splitTableCells,
} from '../../scripts/lib/project-state.mjs';
import { Parser as CmParser, HtmlRenderer as CmHtml } from 'commonmark';

const REPO = process.cwd();
const GUARD = path.join(REPO, 'scripts', 'guard-project-state.mjs');
const manifest = parseManifest(
  parse(readFileSync(path.join(REPO, 'config', 'project-state.yaml'), 'utf8')),
);

/** @type {string[]} */
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
}

/**
 * @param {string} root
 * @param {string} rel
 * @param {string} text
 */
function write(root, rel, text) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text, 'utf8');
}

const WL1 = `# سجل الأعمال

### [2026-10-01] — WL-001 — البداية

**المنفِّذُ:** اختبار · **الحالةُ بعدَ العملِ:** ✅

#### الملفات المتأثرة

\`src/app.mjs\`

---
`;

const DEBT = `# سجل الديون

| المعرّف | الوصف | المعيار | المالك |
| --- | --- | --- | --- |
| \`LIVE-1\` | دَينٌ مفتوحٌ للاختبار | يُغلَقُ بالإصلاح | منفِّذ |
| ~~\`LIVE-0\`~~ 🟢 | دَينٌ مُغلَق | — | ✅ منفِّذ |
`;

/**
 * @param {string} root
 * @param {string[]} [extra]
 */
function regenerateHandoff(root, extra = []) {
  const run = spawnSync(process.execPath, [GUARD, '--root', root, '--write-handoff', ...extra], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
}

/**
 * مستودعٌ أساسُه `main` بذاكرةٍ متّسقةٍ، ثمّ فرعُ `work` للتغيير.
 *
 * @returns {string}
 */
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'xuux-project-state-'));
  roots.push(root);
  git(root, ['init', '-q', '-b', 'main']);
  mkdirSync(path.join(root, 'config'), { recursive: true });
  copyFileSync(
    path.join(REPO, 'config', 'project-state.yaml'),
    path.join(root, 'config', 'project-state.yaml'),
  );
  write(root, 'AGENTS.md', '# نقطة الدخول\n');
  write(root, 'GOVERNANCE_RULE.md', '# القاعدة\n');
  write(root, 'PROJECT_STATUS.md', 'آخر تحديث: **2026-10-01** — `WL-001` — البداية.\n');
  write(root, 'docs/roadmap/05-work-log.md', WL1);
  write(root, 'docs/roadmap/06-debt-register.md', DEBT);
  write(root, 'docs/roadmap/03-roadmap-to-100.md', '# الخارطة\n');
  write(root, 'docs/roadmap/02-baseline-audit.md', '# الأساس\n');
  write(root, 'docs/roadmap/04-execution-playbook.md', '# الكتاب\n');
  write(root, 'version.json', '{"version":"0.1.0","completion":{"percent":10}}\n');
  write(root, 'config/work-log-ids.yaml', 'gaps: []\n');
  write(root, 'docs/audit/work-log-id-map.md', '# خريطة\n');
  write(
    root,
    'config/external-review.yaml',
    'findings:\n  - id: F-1\n    status: open\n  - id: F-2\n    status: closed\n',
  );
  write(root, 'docs/READINESS_REPORT.md', '# تقرير\n');
  write(root, 'docs/CURRENT_STATE.md', '# الحالة الحالية\n');
  write(root, 'README.md', '# المشروع\n');
  write(root, 'docs/THREAT_MODEL.md', '# نموذج التهديد\n');
  write(root, 'src/app.mjs', 'export const v = 1;\n');
  write(root, 'src/production/entry.mjs', 'export const p = 1;\n');
  regenerateHandoff(root);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'work']);
  return root;
}

/**
 * @param {string} root
 * @param {string} [base]
 */
function runGuard(root, base = 'main') {
  const env = { ...process.env };
  delete env['GITHUB_EVENT_NAME'];
  delete env['GITHUB_BASE_REF'];
  delete env['PROJECT_STATE_BASE'];
  const run = spawnSync(
    process.execPath,
    [GUARD, '--root', root, '--base', base, '--no-consistency'],
    {
      encoding: 'utf8',
      env,
    },
  );
  return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
}

/**
 * @param {string} root
 * @param {string} message
 */
function commit(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
}

/**
 * يُضيفُ مُدخلةً جديدةً في أعلى السجلّ.
 *
 * @param {string} root
 * @param {{ id?: string, title?: string, files: string[], extra?: string }} spec
 */
function addEntry(root, spec) {
  const id = spec.id ?? 'WL-002';
  const entry = `### [2026-10-02] — ${id} — ${spec.title ?? 'تغييرٌ في التطبيق'}

**المنفِّذُ:** اختبار · **الحالةُ بعدَ العملِ:** ✅ منفَّذ

#### ما تمَّ فعلاً

- تعديلٌ.
${spec.extra ?? ''}
#### الملفاتُ المتأثّرة

${spec.files.map((f) => `\`${f}\``).join(' · ')}

---

`;
  const rel = 'docs/roadmap/05-work-log.md';
  const text = readFileSync(path.join(root, rel), 'utf8');
  write(root, rel, text.replace('### [2026-10-01]', `${entry}### [2026-10-01]`));
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(
    root,
    'PROJECT_STATUS.md',
    `آخر تحديث: **2026-10-02** — \`${id}\` — ${spec.title ?? 'تغيير'}.\n${status}`,
  );
}

test('A — تغييرٌ تنفيذيٌّ بلا تحديثِ ذاكرةِ المشروعِ يُرفَضُ (‏PS2 + PS3)', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'code only');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS2\/NO-RECORD/u);
  assert.match(r.out, /PS3\/STATUS-STALE/u);
  assert.match(r.out, /`src\/app\.mjs`/u);
});

test('A — والدفعُ إلى main بالكودِ وحدَه يُرفَضُ في وضعِ CI لدفعٍ (‏الأساسُ HEAD^1)', () => {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'code pushed to main');
  const r = runGuard(root, 'HEAD^1');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS2\/NO-RECORD/u);
});

test('B — التغييرُ نفسُه مع ذاكرتِه في الحزمةِ نفسِها يمرُّ', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'code + memory');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /WL-002/u);
});

test('B — وأكثرُ من كوميتٍ في الطلبِ مقبولٌ ما دامت الحزمةُ عندَ الدمجِ متّسقة', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'code');
  assert.equal(runGuard(root).status, 1, 'الفرعُ بعدَ الكوميتِ الأوّلِ وحدَه غيرُ قابلٍ للدفع.');
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'memory');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
});

test('السيناريو القديم — توثيقٌ لاحقٌ لكودٍ دُمِجَ قبلَه يُرفَضُ (‏PS5: أثرٌ ليس في الفرق)', () => {
  const root = fixture();
  // الوكيلُ الأوّلُ: كودٌ وحدَه إلى main (‏تجاوزَ الحاجزَ — وهذا ما يرفضُه اختبارُ A).
  git(root, ['checkout', '-q', 'main']);
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'code only on main');
  // الوكيلُ الثاني: فرعُ توثيقٍ لاحقٍ يدّعي الأثرَ.
  git(root, ['checkout', '-qb', 'late-docs']);
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'late docs');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS5\/PHANTOM-CLAIM/u);
  assert.match(r.out, /`src\/app\.mjs`/u);
});

test('C — تعديلُ وثيقةٍ لا تحملُ حالةً لا يَطلُبُ تحديثَ شيءٍ', () => {
  const root = fixture();
  write(root, 'docs/THREAT_MODEL.md', '# نموذج التهديد\n\nتصحيحٌ لغويّ.\n');
  commit(root, 'typo');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /غيرُ مُطلَقةٍ/u);
});

test('C — والتصنيفُ: الوثائقُ محايدةٌ، والذاكرةُ ذاكرةٌ، والأصلُ تنفيذيٌّ', () => {
  assert.equal(classifyPath('docs/THREAT_MODEL.md', manifest), 'neutral');
  assert.equal(classifyPath('docs/external-review/skip-baseline.json', manifest), 'neutral');
  assert.equal(classifyPath('docs/roadmap/05-work-log.md', manifest), 'memory');
  assert.equal(classifyPath('docs/adr/0007-x.md', manifest), 'memory');
  assert.equal(classifyPath('config/external-review.yaml', manifest), 'memory');
  assert.equal(classifyPath('src/x.mjs', manifest), 'executive');
  assert.equal(classifyPath('.github/workflows/ci.yml', manifest), 'executive');
  assert.equal(
    classifyPath('a-new-dir/tool.py', manifest),
    'executive',
    'مجلّدٌ جديدٌ تنفيذيٌّ بلا تعديلِ العقد.',
  );
});

test('C — وطلبُ نشرِ أثرِ القياسِ (‏ملفّاتُ docs/external-review المولَّدةُ) يمرُّ بلا مُدخلة', () => {
  const r = evaluateProjectState({
    manifest,
    changed: [
      { status: 'M', path: 'docs/external-review/skip-baseline.json' },
      { status: 'M', path: 'docs/external-review/M11.05-round-1-plan.md' },
    ],
    headExists: () => true,
    baseWorkLog: WL1,
    headWorkLog: WL1,
    headDebtRegister: DEBT,
  });
  assert.equal(r.triggered, false);
  assert.deepEqual(r.violations, []);
});

test('D — العملُ تمَّ وصفُّ الدَّينِ ما زالَ يصفُ ما قبلَه يُرفَضُ (‏PS7)', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  addEntry(root, {
    title: '`LIVE-1`: الإصلاحُ منفَّذ',
    files: ['src/app.mjs', 'PROJECT_STATUS.md'],
  });
  regenerateHandoff(root);
  commit(root, 'fix without debt row');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS7\/DEBT-ROW-STALE/u);
  assert.match(r.out, /`LIVE-1`/u);

  // والإصلاحُ في الحزمةِ نفسِها: الصفُّ يذكرُ المُدخلةَ ويُسمّى في «الملفات المتأثرة».
  const debt = readFileSync(path.join(root, 'docs/roadmap/06-debt-register.md'), 'utf8');
  write(
    root,
    'docs/roadmap/06-debt-register.md',
    debt.replace(
      '| يُغلَقُ بالإصلاح |',
      '| يُغلَقُ بالإصلاح — **منفَّذٌ في `WL-002`، الإغلاقُ بعدَ المراجعة** |',
    ),
  );
  const log = readFileSync(path.join(root, 'docs/roadmap/05-work-log.md'), 'utf8');
  write(
    root,
    'docs/roadmap/05-work-log.md',
    log.replace(
      '`src/app.mjs` · `PROJECT_STATUS.md`',
      '`src/app.mjs` · `PROJECT_STATUS.md` · `docs/roadmap/06-debt-register.md`',
    ),
  );
  regenerateHandoff(root);
  commit(root, 'debt row');
  const ok = runGuard(root);
  assert.equal(ok.status, 0, ok.out);
});

test('D — وثيقةٌ تصفُ ما تغيَّرَ ولم تُحدَّثْ تُرفَضُ، والإعلانُ الصريحُ بسببٍ يقبلُها (‏PS8)', () => {
  const root = fixture();
  write(root, 'src/production/entry.mjs', 'export const p = 2;\n');
  addEntry(root, { files: ['src/production/entry.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'production change');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS8\/AFFECTED-DOC-STALE/u);
  assert.match(r.out, /docs\/CURRENT_STATE\.md/u);

  const log = readFileSync(path.join(root, 'docs/roadmap/05-work-log.md'), 'utf8');
  write(
    root,
    'docs/roadmap/05-work-log.md',
    log.replace(
      '- تعديلٌ.\n',
      '- تعديلٌ.\n- غيرُ متأثِّرٍ: `docs/CURRENT_STATE.md` — ثابتٌ داخليٌّ لا يغيّرُ المسارَ الإنتاجيَّ الموصوف.\n',
    ),
  );
  regenerateHandoff(root);
  commit(root, 'declare unaffected');
  const ok = runGuard(root);
  assert.equal(ok.status, 0, ok.out);
});

test('E — مُدخلةٌ تدّعي تنفيذَ ملفٍّ لا أثرَ له في الفرقِ تُرفَضُ (‏PS5)', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  addEntry(root, {
    files: ['src/app.mjs', 'src/feature.mjs', 'tests/feature.test.mjs', 'PROJECT_STATUS.md'],
  });
  regenerateHandoff(root);
  commit(root, 'claims more than done');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS5\/PHANTOM-CLAIM: .*`src\/feature\.mjs`/u);
  assert.match(r.out, /PS5\/PHANTOM-CLAIM: .*`tests\/feature\.test\.mjs`/u);
});

test('E — ومُدخلةٌ تُغفِلُ ملفّاً تغيَّرَ تُرفَضُ (‏PS4)، وبلا قسمِ «الملفات المتأثرة» (‏PS6)', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  write(root, 'src/other.mjs', 'export const o = 1;\n');
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'omits a file');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS4\/UNRECORDED-FILE: `src\/other\.mjs`/u);

  const v = evaluateProjectState({
    manifest,
    changed: [
      { status: 'M', path: 'src/app.mjs' },
      { status: 'M', path: 'PROJECT_STATUS.md' },
    ],
    headExists: () => true,
    baseWorkLog: WL1,
    headWorkLog: `### [2026-10-02] — WL-002 — بلا قسم\n\nنصٌّ.\n\n${WL1}`,
    headDebtRegister: DEBT,
  });
  assert.ok(v.violations.some((x) => x.code === 'PS6/NO-AFFECTED-SECTION'));
});

test('ملخّصُ التسليمِ: تعديلُه بيدٍ أو نسيانُ توليدِه يُرفَضُ (‏PS9)', () => {
  const root = fixture();
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  commit(root, 'forgot handoff');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS9\/HANDOFF-STALE/u);
  regenerateHandoff(root);
  const handoff = readFileSync(path.join(root, 'docs/HANDOFF.md'), 'utf8');
  assert.match(handoff, /آخرُ مُدخلةٍ:\*\* `WL-002`/u);
  assert.match(handoff, /`LIVE-1`/u);
  assert.match(handoff, /مفتوحةٌ \*\*1\*\* من \*\*2\*\*/u);
});

test('العجزُ عن القياسِ رفضٌ لا مرورٌ (‏خروجٌ 2)', () => {
  const root = fixture();
  const r = runGuard(root, 'no-such-ref');
  assert.equal(r.status, 2, r.out);
});

test('ملفُّ ذاكرةٍ مُعلَنٌ غائبٌ يُرفَضُ (‏PS1)', () => {
  const root = fixture();
  rmSync(path.join(root, 'AGENTS.md'));
  addEntry(root, { files: ['AGENTS.md', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'delete entry point');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS1\/MISSING: .*AGENTS\.md/u);
});

test('المساراتُ المُعلَنةُ: بادئاتٌ وأنماطٌ وملفّات — ولا يُعَدُّ معرِّفٌ أو أمرٌ مساراً', () => {
  assert.deepEqual(
    declaredPaths(
      '`src/a.mjs` · `tests/` · `tests/helpers/wl-*.mjs` · `WL-002` · `npm run x` · `LIVE-1` · `v0.65.0`',
    ),
    ['src/a.mjs', 'tests/', 'tests/helpers/wl-*.mjs'],
  );
});

test('المستودعُ نفسُه: العقدُ يُقرأ، ونقطةُ الدخولِ وملخّصُ التسليمِ موجودان، والخطّافُ يُشغِّلُ الحاجز', () => {
  assert.equal(manifest.entryPoint, 'AGENTS.md');
  const agents = readFileSync(path.join(REPO, 'AGENTS.md'), 'utf8');
  assert.match(agents, /npm run guard:project-state/u);
  assert.match(agents, /docs\/HANDOFF\.md/u);
  const hook = readFileSync(path.join(REPO, 'scripts', 'hooks', 'pre-push'), 'utf8');
  assert.match(hook, /npm run --silent guard:project-state/u);
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['guard:project-state'], 'node scripts/guard-project-state.mjs');
  assert.equal(pkg.scripts.prepare, 'node scripts/install-hooks.mjs');
});

test('القسمُ يُقرأُ من ترويستِه لا من ذكرِه في نصِّ بندٍ (‏انكشفَ بتطبيقِ الحاجزِ على مُدخلتِه نفسِها)', () => {
  const body = [
    '#### ما تمَّ فعلاً',
    '',
    '- `PS4` ملفٌّ لا تُسمّيه «الملفات المتأثرة» — و`origin/main` أساسٌ.',
    '',
    '#### الملفاتُ المتأثّرة',
    '',
    '`src/a.mjs`',
    '',
    '#### الدليل',
    '',
    '`src/not-a-claim.mjs`',
  ].join('\n');
  assert.deepEqual(declaredPaths(String(affectedFilesSection(body))), ['src/a.mjs']);
  assert.deepEqual(
    declaredPaths(
      String(affectedFilesSection('**الملفات المتأثرة:** `x/y.mjs`\n\n**الدليل:** `z/w.mjs`')),
    ),
    ['x/y.mjs'],
  );
});

// ═══ الاستعادةُ (‏`WL-332`، `DOC-24`) ═══
//
// الحادثةُ: مُدخلةٌ دُمِجَت على `main` (‏`WL-330` في `#254`) ثمّ أسقطَها دمجٌ لاحقٌ (‏`#255`).
// فاستعادتُها حرفيّاً كانت تُرَدُّ بـ`PS5` لأنّ الحاجزَ يراها عملاً جديداً يدّعي ملفّاتٍ لا أثرَ
// لها في الفرق — فكانَ الحاجزُ يدفعُ إلى إعادةِ حذفِها. هنا: الاستعادةُ المُعلَنةُ المُطابِقةُ
// تمرُّ، وكلُّ صورةٍ تجعلُها باباً للتوثيقِ اللاحقِ تُرَدّ.

/**
 * `main`: مُدخلةُ `WL-002` مع كودِها تُدمَجُ (‏A)، ثمّ تسقطُ في دمجٍ لاحقٍ (‏B). يعيدُ جذرَ
 * المستودعِ على فرعِ `work` من B، وكوميتَ A، ونصَّ المُدخلةِ كما دُمِجَت.
 *
 * @returns {{ root: string, mergedSha: string, lost: string }}
 */
function lostEntryFixture() {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  addEntry(root, {
    id: 'WL-002',
    title: 'عملٌ دُمِجَ',
    files: ['src/app.mjs', 'PROJECT_STATUS.md'],
  });
  regenerateHandoff(root);
  commit(root, 'PR A: WL-002');
  const mergedSha = git(root, ['rev-parse', 'HEAD']).trim();
  const log = readFileSync(path.join(root, 'docs/roadmap/05-work-log.md'), 'utf8');
  const lost = entryText(parseWorkLog(log).find((e) => e.id === 'WL-002') ?? assert.fail('WL-002'));
  write(root, 'docs/roadmap/05-work-log.md', log.replace(lost, ''));
  regenerateHandoff(root);
  commit(root, 'PR B: rewrites the log and drops WL-002');
  git(root, ['checkout', '-qB', 'work']);
  return { root, mergedSha, lost };
}

/**
 * @param {string} root
 * @param {string} text
 */
function reinsert(root, text) {
  const rel = 'docs/roadmap/05-work-log.md';
  const log = readFileSync(path.join(root, rel), 'utf8');
  write(root, rel, log.replace('### [2026-10-01]', `${text}### [2026-10-01]`));
}

/**
 * @param {string} root
 * @param {Record<string, string>} decl
 */
function declareRestore(root, decl) {
  const lines = Object.entries(decl).map(([k, v]) => `    ${k}: ${v}`);
  lines[0] = `  - ${String(lines[0]).trimStart()}`;
  write(root, 'config/work-log-ids.yaml', `restored_entries:\n${lines.join('\n')}\n`);
}

test('استعادة — مُدخلةٌ دُمِجَت ثمّ سقطَت تُستعادُ حرفيّاً بإعلانٍ ومُدخلةٍ مالكةٍ فتمرّ', () => {
  const { root, mergedSha, lost } = lostEntryFixture();
  addEntry(root, {
    id: 'WL-003',
    title: 'استعادةُ WL-002',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  reinsert(root, lost);
  declareRestore(root, { id: 'WL-002', from: mergedSha, by: 'WL-003', reason: 'سقطَت في PR B' });
  regenerateHandoff(root);
  commit(root, 'restore');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /PS5|PS10/u);
  assert.match(r.out, /مُدخلاتٌ جديدةٌ: WL-003 /u, 'المُستعادةُ ليست عملاً جديداً.');
});

test('استعادة — بلا إعلانٍ تُحاكَمُ عملاً جديداً فتُرَدُّ بادّعاءِ ملفّاتٍ لا أثرَ لها (‏PS5)', () => {
  const { root, lost } = lostEntryFixture();
  addEntry(root, { id: 'WL-003', title: 'استعادة', files: ['PROJECT_STATUS.md'] });
  reinsert(root, lost);
  regenerateHandoff(root);
  commit(root, 'restore undeclared');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS5\/PHANTOM-CLAIM: .*src\/app\.mjs/u);
});

test('استعادة — نصٌّ مُعدَّلٌ ولو بحرفٍ يُرَدُّ (‏PS10/RESTORE-ALTERED): الاستعادةُ نسخٌ لا إعادةُ كتابة', () => {
  const { root, mergedSha, lost } = lostEntryFixture();
  addEntry(root, {
    id: 'WL-003',
    title: 'استعادة',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  reinsert(root, lost.replace('تعديلٌ.', 'تعديلٌ مُحسَّنٌ.'));
  declareRestore(root, { id: 'WL-002', from: mergedSha, by: 'WL-003', reason: 'سقطَت' });
  regenerateHandoff(root);
  commit(root, 'restore altered');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS10\/RESTORE-ALTERED/u);
});

test('استعادة — من كوميتٍ ليس سلفاً للأساسِ تُرَدُّ (‏PS10/RESTORE-NOT-HISTORY): لا توثيقَ لاحقاً متنكِّراً', () => {
  const root = fixture();
  // فرعٌ جانبيٌّ لم يُدمَج كتبَ مُدخلةً لكودٍ دُمِجَ على main وحدَه — ثمّ يُدّعى أنّها «مُستعادة».
  git(root, ['checkout', '-q', 'main']);
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'code only on main');
  git(root, ['checkout', '-qb', 'side']);
  addEntry(root, {
    id: 'WL-002',
    title: 'توثيقٌ لاحق',
    files: ['src/app.mjs', 'PROJECT_STATUS.md'],
  });
  commit(root, 'side entry');
  const sideSha = git(root, ['rev-parse', 'HEAD']).trim();
  git(root, ['checkout', '-q', 'main']);
  git(root, ['checkout', '-qB', 'work']);
  const sideLog = git(root, ['show', `${sideSha}:docs/roadmap/05-work-log.md`]);
  const text = entryText(parseWorkLog(sideLog).find((e) => e.id === 'WL-002') ?? assert.fail());
  addEntry(root, {
    id: 'WL-003',
    title: 'ادّعاءُ استعادة',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  reinsert(root, text);
  declareRestore(root, { id: 'WL-002', from: sideSha, by: 'WL-003', reason: 'ادّعاء' });
  regenerateHandoff(root);
  commit(root, 'disguised late docs');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS10\/RESTORE-NOT-HISTORY/u);
});

test('استعادة — إعلانٌ بلا مُدخلةٍ مالكةٍ جديدةٍ يُرَدُّ (‏PS10/RESTORE-UNOWNED)', () => {
  const { root, mergedSha, lost } = lostEntryFixture();
  reinsert(root, lost);
  declareRestore(root, { id: 'WL-002', from: mergedSha, by: 'WL-001', reason: 'سقطَت' });
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(root, 'PROJECT_STATUS.md', `آخر تحديث: **2026-10-03** — استعادة.\n${status}`);
  regenerateHandoff(root);
  commit(root, 'restore without owner entry');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS10\/RESTORE-UNOWNED/u);
});

// ═══ عدمُ فقدانِ التاريخِ (‏`WL-334`، `DOC-24`) — الحادثةُ الحقيقيّةُ أوّلاً ═══
//
// `#254` أدخلَ `WL-330`، وفرعُ `#255` بُنِيَ من حالةٍ أقدمَ وحجزَ `WL-330` فجوةً، ثمّ أُعيدَ
// تأسيسُه بحلِّ التعارضِ لصالحِه فسقطَت `WL-330` وسطرُ لوحتِها **وبقيَت الحواجزُ خضراءَ**.
// المُدخلاتُ وسطورُ اللوحةِ واستثناءُ الفجوةِ منسوخةٌ بايتاً ببايتٍ من الكوميتاتِ الحقيقيّة.

const INCIDENT = path.join(REPO, 'tests', 'fixtures', 'project-memory', 'incident-255');
/** @param {string} name */
const incident = (name) => readFileSync(path.join(INCIDENT, name), 'utf8');
const LOG = 'docs/roadmap/05-work-log.md';

/**
 * يُدرِجُ مُدخلةً في أعلى السجلِّ وسطرَها في أعلى اللوحة — كما يفعلُ كلُّ عملٍ.
 *
 * @param {string} root
 * @param {string} entry
 * @param {string} statusLine
 */
function recordOnTop(root, entry, statusLine) {
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace('### [', `${entry}### [`));
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(root, 'PROJECT_STATUS.md', `${statusLine}\n${status}`);
}

/**
 * أثرُ `#255` في الشجرةِ: الملفّاتُ التي تُسمّيها مُدخلتُه الحقيقيّةُ تتغيّرُ، واستثناءُ الفجوةِ.
 *
 * @param {string} root
 */
function applyPr255Work(root) {
  for (const rel of [
    'src/root-of-trust/clock.mts',
    'src/root-of-trust/production-runtime.mts',
    'src/production/entrypoint.mjs',
    'tests/root-of-trust/wl-331-clock-state.test.mjs',
    'docs/ROOT_OF_TRUST.md',
    'docs/audit/work-log-id-map.md',
  ]) {
    write(root, rel, `// ${rel} — LIVE-37\n`);
  }
  const debt = readFileSync(path.join(root, 'docs/roadmap/06-debt-register.md'), 'utf8');
  write(root, 'docs/roadmap/06-debt-register.md', `${debt}<!-- WL-331 -->\n`);
  write(root, 'config/work-log-ids.yaml', incident('wl-330.gap.yaml.txt'));
  recordOnTop(root, incident('wl-331.entry.txt'), incident('wl-331.status.txt').trimEnd());
}

/**
 * `main` بعدَ `#254`، وفرعُ `pr-255` مبنيٌّ من الأساسِ الأقدم.
 *
 * @returns {string}
 */
function incidentRepo() {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  git(root, ['checkout', '-qb', 'pr-255']);
  applyPr255Work(root);
  regenerateHandoff(root);
  commit(root, 'WL-331 on the older base');
  git(root, ['checkout', '-q', 'main']);
  recordOnTop(root, incident('wl-330.entry.txt'), incident('wl-330.status.txt').trimEnd());
  regenerateHandoff(root);
  commit(root, 'PR #254: WL-330');
  return root;
}

test('الحادثةُ #255 — إعادةُ تأسيسٍ بحلِّ التعارضِ لصالحِ الفرعِ تُسقِطُ WL-330 فيُرَدُّ الطلب (‏PS11) رغمَ استثناءِ الفجوة', () => {
  const root = incidentRepo();
  git(root, ['checkout', '-q', 'pr-255']);
  git(root, ['rebase', '-q', '-X', 'theirs', 'main']);
  regenerateHandoff(root);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'regenerate handoff after rebase']);
  const log = readFileSync(path.join(root, LOG), 'utf8');
  assert.doesNotMatch(log, /— WL-330 —/u, 'شرطُ الاستنساخ: العمليّةُ نفسُها أسقطَت المُدخلة.');
  assert.match(log, /— WL-331 —/u);
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-330`/u);
  assert.match(r.out, /PS11\/STATUS-HISTORY-LOST: سطرُ «آخر تحديث» لـ`WL-330`/u);
  assert.doesNotMatch(
    r.out,
    /PS(4|5|6|7|8|9)\//u,
    'السقوطُ وحدَه سببُ الردّ — سائرُ الحزمةِ متّسق.',
  );
});

test('الحادثةُ #255 — الطلبُ نفسُه بحلٍّ يُبقي WL-330 وسطرَها يمرّ', () => {
  const root = incidentRepo();
  git(root, ['checkout', '-qb', 'pr-255-kept', 'main']);
  applyPr255Work(root);
  // الحلُّ الصحيحُ: الفجوةُ لم يبقَ لها محلٌّ (‏صارَ لـ`WL-330` عنوانٌ) فلا تُنسَخ.
  write(root, 'config/work-log-ids.yaml', 'allowed_gaps: []\n');
  regenerateHandoff(root);
  commit(root, 'WL-331 rebased with WL-330 kept');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /كلُّ مُدخلةٍ وسطرِ لوحةٍ على الأساسِ باقٍ في المرشَّح/u);
  assert.match(r.out, /مُدخلاتٌ جديدةٌ: WL-331 /u);
});

test('التاريخ — إعادةُ كتابةِ مُدخلةٍ قديمةٍ تُرَدُّ (‏PS12)، وتغيُّرُ ذيلِها وحدَه حينَ تُضافُ جارتُها لا يُرَدّ', () => {
  const root = fixture();
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  const log = readFileSync(path.join(root, LOG), 'utf8');
  // ذيلُ WL-001 (‏الفاصلُ) يتغيّرُ — ليس تعديلاً.
  write(root, LOG, log.replace(/\n---\n$/u, '\n'));
  regenerateHandoff(root);
  commit(root, 'tail only');
  assert.equal(runGuard(root).status, 0);
  const now = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, now.replace('— البداية', '— البدايةُ المُصحَّحة'));
  regenerateHandoff(root);
  commit(root, 'rewrite WL-001 title');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-001`/u);
});

test('التاريخ — حذفٌ مقصودٌ يمرُّ بإعلانٍ جديدٍ تملكُه مُدخلةٌ جديدة؛ وبلا مالكٍ يُرَدُّ (‏PS13)', () => {
  const root = fixture();
  addEntry(root, {
    id: 'WL-002',
    title: 'حذفُ WL-001 مقصوداً',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace(/### \[2026-10-01\][\s\S]*$/u, ''));
  const decl = (/** @type {string} */ by) =>
    `history_amendments:\n  - id: WL-001\n    action: remove\n    by: ${by}\n    reason: مُدخلةٌ مكرَّرةٌ مقيسة\n`;
  write(root, 'config/work-log-ids.yaml', decl('WL-001'));
  regenerateHandoff(root);
  commit(root, 'remove with unowned declaration');
  const bad = runGuard(root);
  assert.equal(bad.status, 1, bad.out);
  assert.match(bad.out, /PS13\/AMENDMENT-UNOWNED/u);
  assert.match(bad.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-001`/u);
  write(root, 'config/work-log-ids.yaml', decl('WL-002'));
  regenerateHandoff(root);
  commit(root, 'owned declaration');
  const ok = runGuard(root);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /تعديلٌ مُعلَنٌ: WL-001/u);
});

test('التاريخ — إعلانٌ قديمٌ على الأساسِ لا يُعفي حذفاً جديداً', () => {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  addEntry(root, { id: 'WL-002', title: 'عمل', files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  write(
    root,
    'config/work-log-ids.yaml',
    'history_amendments:\n  - id: WL-001\n    action: remove\n    by: WL-002\n    reason: إعلانٌ قديم\n',
  );
  regenerateHandoff(root);
  commit(root, 'old declaration on main');
  git(root, ['checkout', '-qB', 'work']);
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace(/### \[2026-10-01\][\s\S]*$/u, ''));
  regenerateHandoff(root);
  commit(root, 'silent removal under an old declaration');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-001`/u);
});

// ═══ `DOC-24` (‏`WL-584`) — طفرتانِ في `verifyHistoryPreserved` نجتا من كلِّ اختبارٍ أعلاه ═══
//
// مقيسٌ بالطفراتِ على رأسِ فرعِ التكاملِ `fd9c687e`: (أ) الحكمُ بالفقدِ حينَ تغيبُ المُدخلةُ
// كلُّها وحدَه (‏`now.length === 0` بدلَ `now.length < count`) — فنسخةٌ من مُدخلةٍ مكرَّرةٍ على
// الأساسِ تُحذَفُ بصمتٍ، وهو صنفُ حادثتَي `WL-087` و`WL-140`؛ (ب) إعلانُ `amend` يُعفي
// الحذفَ أيضاً — فإعلانُ تعديلٍ يُصيرُ رخصةَ محوٍ.

test('التاريخ — مُدخلةٌ مكرَّرةٌ على الأساسِ تُحذَفُ منها نسخةٌ واحدةٌ فيُرَدُّ (‏PS11): العدُّ لا الحضور', () => {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  const base = readFileSync(path.join(root, LOG), 'utf8');
  const original = /### \[2026-10-01\][\s\S]*$/u.exec(base)?.[0] ?? '';
  assert.ok(original.length > 0, 'شرطُ الاستنساخ: مُدخلةُ WL-001 حاضرةٌ على الأساس.');
  write(root, LOG, `${base.trimEnd()}\n\n${original}`);
  commit(root, 'duplicated WL-001 on main (historical class)');
  git(root, ['checkout', '-qB', 'work']);
  write(root, LOG, base);
  regenerateHandoff(root);
  commit(root, 'drop one copy silently');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(
    r.out,
    /PS11\/HISTORY-LOST: مُدخلةُ `WL-001` على الأساسِ \(‏2\) غائبةٌ عن المرشَّحِ \(‏1\)/u,
  );
});

test('التاريخ — إعلانُ `amend` لا يُعفي حذفاً (‏PS11): التعديلُ ليس رخصةَ محو', () => {
  const root = fixture();
  addEntry(root, {
    id: 'WL-002',
    title: 'تعديلُ WL-001 مُعلَناً',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace(/### \[2026-10-01\][\s\S]*$/u, ''));
  write(
    root,
    'config/work-log-ids.yaml',
    'history_amendments:\n  - id: WL-001\n    action: amend\n    by: WL-002\n    reason: تصحيحُ صياغة\n',
  );
  regenerateHandoff(root);
  commit(root, 'remove under an amend declaration');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-001`/u);
  assert.doesNotMatch(r.out, /PS13\//u, 'الإعلانُ نفسُه سليمٌ ومملوك — الردُّ للحذفِ وحدَه.');
});

// ═══ `DOC-25` (‏`WL-335`) — فقودٌ حقيقيّةٌ على `main` تُكتشَفُ ثمّ تُستعادُ حرفيّاً ═══
//
// لكلِّ حادثةٍ: النصُّ الأصلُ والنصُّ التالفُ منسوخانِ بايتاً ببايتٍ من الكوميتَين الحقيقيَّين
// (‏`tests/fixtures/project-memory/doc-25/README.md`). يُقيَّدُ الأصلُ على `main`، ثمّ يُطبَّقُ التلفُ
// كما وقع، فيُشترَطُ أن يُرَدّ؛ ثمّ تُستعادُ النسخةُ الأصلُ بإعلانٍ ومُدخلةٍ مالكةٍ فتمرّ.

const DOC25 = path.join(REPO, 'tests', 'fixtures', 'project-memory', 'doc-25');
/** @param {string} name */
const doc25 = (name) => readFileSync(path.join(DOC25, name), 'utf8');
const DOC25_IDS = ['wl-283', 'wl-282', 'wl-222', 'wl-115'];

/**
 * @param {string} root
 * @param {'original' | 'damaged'} from
 * @param {'original' | 'damaged'} to
 * @param {string[]} [ids]
 */
function swapEntries(root, from, to, ids = DOC25_IDS) {
  let log = readFileSync(path.join(root, LOG), 'utf8');
  for (const id of ids) {
    const was = doc25(`${id}.${from}.txt`);
    assert.ok(log.includes(was), `شرطُ الاستنساخ: نصُّ ${id} (${from}) في السجلّ`);
    log = log.replace(was, doc25(`${id}.${to}.txt`));
  }
  write(root, LOG, log);
}

/**
 * `main`: الأصولُ مُقيَّدةٌ (‏كوميتُ `src`) ثمّ التلفُ كما وقعَ على `main` (‏كوميتُ `damage`).
 *
 * @returns {{ root: string, src: string }}
 */
function doc25Repo() {
  const root = fixture();
  git(root, ['checkout', '-q', 'main']);
  const log = readFileSync(path.join(root, LOG), 'utf8');
  const originals = DOC25_IDS.map((id) => `${doc25(`${id}.original.txt`)}\n---\n\n`).join('');
  write(root, LOG, log.replace('### [2026-10-01]', `${originals}### [2026-10-01]`));
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(root, 'PROJECT_STATUS.md', `${doc25('wl-291.status.txt')}${status}`);
  regenerateHandoff(root);
  commit(root, 'history as merged');
  const src = git(root, ['rev-parse', 'HEAD']).trim();
  return { root, src };
}

/**
 * يُطبِّقُ التلفَ الحقيقيَّ: المتونُ التالفةُ، وسطرُ `WL-292` مكانَ سطرِ `WL-291` (‏`d6e591b4`).
 *
 * @param {string} root
 */
function applyDoc25Damage(root) {
  swapEntries(root, 'original', 'damaged');
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(
    root,
    'PROJECT_STATUS.md',
    status.replace(doc25('wl-291.status.txt'), doc25('wl-292.status.txt')),
  );
  // سطرُ `WL-292` جديدٌ فمصدرُه مُدخلتُه — كما في الكوميتِ الحقيقيّ.
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(
    root,
    LOG,
    `${log.replace('### [', '### [2026-10-01] — WL-292 — جولةُ مجلس\n\n- **الملفات المتأثرة:** `PROJECT_STATUS.md`\n\n---\n\n### [')}`,
  );
}

/**
 * @param {string} root
 * @param {string} src
 * @param {{ entries?: string[], status?: boolean, by?: string }} [opts]
 */
function declareDoc25(root, src, opts = {}) {
  const by = opts.by ?? 'WL-335';
  const entries = (opts.entries ?? DOC25_IDS).map(
    (id) => `  - id: ${id.toUpperCase()}\n    from: ${src}\n    by: ${by}\n    reason: DOC-25\n`,
  );
  const status =
    opts.status === false
      ? ''
      : `restored_status_lines:\n  - id: WL-291\n    from: ${src}\n    by: ${by}\n    reason: DOC-25\n`;
  write(root, 'config/work-log-ids.yaml', `restored_entries:\n${entries.join('')}${status}`);
}

/** @param {string} root */
function restoreStatusLine(root) {
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(
    root,
    'PROJECT_STATUS.md',
    status.replace(
      doc25('wl-292.status.txt'),
      `${doc25('wl-292.status.txt')}${doc25('wl-291.status.txt')}`,
    ),
  );
}

/**
 * `main` تالفٌ (‏كما هو اليومَ) وفرعُ `work` منه.
 *
 * @returns {{ root: string, src: string }}
 */
function damagedMain() {
  const { root, src } = doc25Repo();
  applyDoc25Damage(root);
  regenerateHandoff(root);
  commit(root, 'damage as it happened');
  git(root, ['checkout', '-qB', 'work']);
  return { root, src };
}

test('DOC-25 — التلفُ الحقيقيُّ يُكتشَفُ قبلَ الاستعادةِ: بترُ WL-282/WL-283 وتعديلُ WL-222 وWL-115 (‏عنوانٌ قديم) وسقوطُ سطرِ WL-291', () => {
  const { root, src } = doc25Repo();
  git(root, ['checkout', '-qb', 'damage']);
  applyDoc25Damage(root);
  regenerateHandoff(root);
  commit(root, 'damage');
  const r = runGuard(root, src);
  assert.equal(r.status, 1, r.out);
  for (const id of ['WL-283', 'WL-282', 'WL-222', 'WL-115']) {
    assert.match(r.out, new RegExp(`PS12/HISTORY-REWRITTEN: مُدخلةُ \`${id}\``, 'u'));
  }
  // النسبةُ صحيحةٌ: تعديلُ `WL-115` لا يُنسَبُ إلى مُدخلةٍ قبلَها (‏`DOC-27`).
  assert.doesNotMatch(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-001`/u);
  assert.match(r.out, /PS11\/STATUS-HISTORY-LOST: سطرُ «آخر تحديث» لـ`WL-291`/u);
});

test('DOC-25 — الاستعادةُ الحرفيّةُ بإعلانٍ ومُدخلةٍ مالكةٍ تمرّ، والمُستعادُ ليس عملاً جديداً', () => {
  const { root, src } = damagedMain();
  swapEntries(root, 'damaged', 'original');
  restoreStatusLine(root);
  addEntry(root, {
    id: 'WL-335',
    title: 'DOC-25',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  declareDoc25(root, src);
  regenerateHandoff(root);
  commit(root, 'restore');
  const r = runGuard(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /مُستعادٌ: WL-283 WL-282 WL-222 WL-115 \+ 1 سطرَ لوحة/u);
  assert.match(r.out, /مُدخلاتٌ جديدةٌ: WL-335 /u);
  assert.doesNotMatch(r.out, /PS4|PS5|PS10|PS11|PS12/u);
});

test('DOC-25 — بلا إعلانٍ تُرَدُّ الاستعادةُ نفسُها (‏PS12)، وسطرُ اللوحةِ بلا مصدرٍ يُرَدُّ (‏PS10/STATUS-UNSOURCED)', () => {
  const { root } = damagedMain();
  swapEntries(root, 'damaged', 'original');
  restoreStatusLine(root);
  addEntry(root, { id: 'WL-335', title: 'DOC-25', files: ['PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'restore undeclared');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-283`/u);
  assert.match(r.out, /PS10\/STATUS-UNSOURCED: سطرُ «آخر تحديث» لـ`WL-291`/u);
});

test('DOC-25 — «استعادةُ» نصٍّ جديدٍ ليس في التاريخِ تُرَدُّ (‏PS10/RESTORE-ALTERED): مُدخلةٌ بجملةٍ زائدةٍ، وسطرُ لوحةٍ مُختلَق', () => {
  const { root, src } = damagedMain();
  swapEntries(root, 'damaged', 'original');
  const log = readFileSync(path.join(root, LOG), 'utf8');
  const original = doc25('wl-283.original.txt');
  write(
    root,
    LOG,
    log.replace(original, original.replace(/\n$/u, '\n- **أُضيفَ لاحقاً:** دليلٌ لم يُقيَّد.\n')),
  );
  const status = readFileSync(path.join(root, 'PROJECT_STATUS.md'), 'utf8');
  write(
    root,
    'PROJECT_STATUS.md',
    status.replace(
      doc25('wl-292.status.txt'),
      `${doc25('wl-292.status.txt')}${doc25('wl-291.status.txt').replace('**2026-10-01**', '**2026-10-02**')}`,
    ),
  );
  addEntry(root, {
    id: 'WL-335',
    title: 'DOC-25',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  declareDoc25(root, src);
  regenerateHandoff(root);
  commit(root, 'restore with invented text');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS10\/RESTORE-ALTERED: `WL-283`/u);
  assert.match(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-283`/u, 'لا إعفاءَ لنصٍّ لم يُتحقَّق.');
  assert.match(r.out, /PS10\/RESTORE-ALTERED: سطرُ «آخر تحديث» المُستعادُ لـ`WL-291`/u);
  assert.match(r.out, /PS10\/STATUS-UNSOURCED: سطرُ «آخر تحديث» لـ`WL-291`/u);
  assert.doesNotMatch(r.out, /`WL-282`|`WL-222`|`WL-115`/u, 'الاستعاداتُ الصحيحةُ لا تُرَدّ.');
});

test('DOC-25 — والإعلانُ نفسُه لا يصيرُ إعفاءً عامّاً: بلا مُدخلةٍ مالكةٍ يُرَدُّ، ولا يُعفي من PS4/PS5', () => {
  const { root, src } = damagedMain();
  swapEntries(root, 'damaged', 'original');
  restoreStatusLine(root);
  write(root, 'src/app.mjs', 'export const v = 9;\n');
  addEntry(root, {
    id: 'WL-335',
    title: 'DOC-25',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  declareDoc25(root, src, { by: 'WL-001' });
  regenerateHandoff(root);
  commit(root, 'unowned restore + undeclared code change');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS10\/RESTORE-UNOWNED: استعادةُ WL-283/u);
  assert.match(r.out, /PS10\/RESTORE-UNOWNED: استعادةُ سطر WL-291/u);
  assert.match(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-283`/u);
  assert.match(
    r.out,
    /PS4\/[A-Z-]+: .*src\/app\.mjs/u,
    'كودٌ لم تُسمِّه المُدخلةُ يُرَدُّ رغمَ الاستعادة.',
  );
});

test('DOC-25 — حذفٌ جديدٌ متخفٍّ خلفَ allowed_gaps لا يمرّ (‏PS11) ولو أُعلِنَ معرِّفُه فجوةً', () => {
  const { root } = damagedMain();
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace(`${doc25('wl-283.damaged.txt')}\n---\n\n`, ''));
  assert.doesNotMatch(readFileSync(path.join(root, LOG), 'utf8'), /— WL-283 —/u, 'شرطُ الاستنساخ');
  write(
    root,
    'config/work-log-ids.yaml',
    'allowed_gaps:\n  - id: WL-283\n    reason: >-\n      محجوزٌ لطلبٍ مفتوح\n',
  );
  addEntry(root, {
    id: 'WL-335',
    title: 'عمل',
    files: ['config/work-log-ids.yaml', 'PROJECT_STATUS.md'],
  });
  regenerateHandoff(root);
  commit(root, 'drop WL-283 behind a gap');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-283`/u);
});

test('التاريخ — سطرٌ فارغٌ أو فاصلٌ في وسطِ مُدخلةٍ قديمةٍ تغييرٌ (‏DOC-27: البصمةُ تُهمِلُ الذيلَ وحدَه)', () => {
  const root = fixture();
  addEntry(root, { files: ['src/app.mjs', 'PROJECT_STATUS.md'] });
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(
    root,
    LOG,
    log.replace(
      '**المنفِّذُ:** اختبار · **الحالةُ بعدَ العملِ:** ✅\n\n#### الملفات المتأثرة',
      '**المنفِّذُ:** اختبار · **الحالةُ بعدَ العملِ:** ✅\n#### الملفات المتأثرة',
    ),
  );
  regenerateHandoff(root);
  commit(root, 'drop a blank line inside WL-001');
  const r = runGuard(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PS12\/HISTORY-REWRITTEN: مُدخلةُ `WL-001`/u);
});

// ── `DOC-29` (‏`WL-338`): معرِّفٌ بنقطةٍ، وحالةُ §4.3 من العقدِ في ملخّصِ التسليم ──

const DOC29_TABLE = [
  '### 4.3 نتائجُ المراجعةِ المستقلّة',
  '',
  '| المعرِّفُ | الشدّةُ | المعالجةُ المُقيَّدةُ | الإغلاقُ |',
  '| --- | --- | --- | --- |',
  '| `M11.04-F05` | عالية | مُعالَجةٌ | مجلس |',
  '| ~~`M11.04-F01`~~ 🟢 | عالية | مُعالَجةٌ · مُغلَقةٌ في العقد | مجلس |',
  '| `R4-B-01` | متوسطة | مُعالَجةٌ | مجلس |',
  '',
].join('\n');

test('DOC-29 — parseDebtRows يقرأُ معرِّفاً بنقطةٍ (‏`M11.04-F05`) ولا يُسقِطُه، وكانَ يُسقِطُه', () => {
  const rows = parseDebtRows(DOC29_TABLE);
  const ids = rows.map((r) => r.id);
  assert.deepEqual(ids, ['M11.04-F05', 'M11.04-F01', 'R4-B-01']);
  // المفتوحُ يبقى مفتوحاً: الإصلاحُ يُضيفُ المعرِّفَ ولا يُغيِّرُ حكمَ علامتِه.
  assert.equal(rows.find((r) => r.id === 'M11.04-F05')?.closed, false);
  // المُعلَّمُ بالشطبِ و🟢 مُغلَقٌ ولو كانَ بنقطة.
  assert.equal(rows.find((r) => r.id === 'M11.04-F01')?.closed, true);
  // والنمطُ القديمُ (‏بلا نقطةٍ) كانَ يُسقِطُ الصفَّين — شاهدُ الانحدار.
  const oldPattern = /^(~~)?`([A-Z][A-Z0-9]*(?:[-/][A-Za-z0-9]+)*)`(~~)?/u;
  assert.equal(oldPattern.exec('`M11.04-F05`'), null);
});

test('DOC-29 — المستودعُ نفسُه: كلُّ صفٍّ في §4.3 يحملُ علامةَ إغلاقٍ بقدرِ ما في العقدِ لا أكثر', () => {
  const debt = readFileSync(path.join(REPO, manifest.debtRegister), 'utf8');
  const contract = parse(readFileSync(path.join(REPO, 'config', 'external-review.yaml'), 'utf8'));
  /** @type {Array<{id: string, status: string}>} */
  const findings = contract.findings;
  const rows = parseDebtRows(debt).filter((r) => r.section.startsWith('4.3'));
  assert.equal(rows.length, findings.length, 'كلُّ نتيجةٍ في العقدِ صفٌّ في §4.3 تقرؤُه الدالّة');
  for (const f of findings) {
    const row = rows.find((r) => r.id === f.id);
    assert.ok(row, `«${f.id}» غائبٌ عن قراءةِ §4.3`);
    assert.equal(
      row.closed,
      f.status === 'closed',
      `«${f.id}»: علامةُ الصفِّ تُخالِفُ \`${f.status}\``,
    );
  }
  assert.ok(rows.some((r) => r.id === 'M11.04-F05' && !r.closed));
  assert.ok(rows.some((r) => r.id === 'M11.04-F07' && !r.closed));
});

test('DOC-29 — ملخّصُ التسليمِ: المفتوحتانِ بنقطةٍ تظهرانِ، والمُغلَقُ في العقدِ لا يُعرَضُ بلا علامة، والعددُ المفتوحُ من العقدِ', () => {
  const read = (/** @type {string} */ f) => readFileSync(path.join(REPO, f), 'utf8');
  const contract = parse(read('config/external-review.yaml'));
  const handoff = renderHandoff({
    manifest,
    workLog: read(manifest.workLog),
    status: read(manifest.status),
    debtRegister: read(manifest.debtRegister),
    externalReview: contract,
    version: JSON.parse(read('version.json')),
  });
  assert.equal(handoff, read(manifest.handoff), 'الملخّصُ المُلتزَمُ مولَّدٌ من مصادرِه الحاليّة');
  const section2 = handoff.split('## 2 —')[1]?.split('## 3 —')[0] ?? '';
  const section3 = handoff.split('## 3 —')[1]?.split('## 4 —')[0] ?? '';
  for (const id of ['M11.04-F05', 'M11.04-F07']) {
    assert.ok(section2.includes(`\`${id}\``), `«${id}» مفتوحةٌ ويجبُ أن تظهرَ في §2`);
  }
  /** @type {Array<{id: string, status: string}>} */
  const findings = contract.findings;
  for (const f of findings.filter((x) => x.status === 'closed')) {
    assert.ok(
      !section2.includes(`\`${f.id}\``),
      `«${f.id}» مُغلَقةٌ في العقدِ وتُعرَضُ في §2 بلا علامة`,
    );
  }
  const openCount = findings.filter((x) => x.status !== 'closed').length;
  assert.match(
    section3,
    new RegExp(`مفتوحةٌ \\*\\*${openCount}\\*\\* من \\*\\*${findings.length}\\*\\*`, 'u'),
  );
});

// ── `DOC-30` (‏`WL-340`): علامةُ الإغلاقِ من خليّةِ المعرِّفِ لا من السطرِ كلِّه ──

const DOC30_TABLE = [
  '### 4.6 ديونٌ مكتشفةٌ حيّةٌ لم تُصلَحْ',
  '',
  '| المعرِّفُ | الدَينُ (مقيسٌ) | معيارُ الإغلاقِ | مَن |',
  '| --- | --- | --- | --- |',
  '| `LIVE-99` | دَينٌ مفتوحٌ — وصفُه يذكرُ 🟢 في متنِه | يُغلَقُ بالإصلاح | منفِّذ |',
  '| ~~`LIVE-98`~~ | دَينٌ مُغلَقٌ بالشطبِ وحدَه — وصفُه بلا رمزٍ | — | منفِّذ |',
  '| ~~`LIVE-97`~~ 🟢 | دَينٌ مُغلَقٌ بالشطبِ والرمزِ معاً | — | منفِّذ |',
  '| `DOC-99` | دَينٌ بلا علامةٍ في المعرِّفِ و🟢 في عمودٍ آخر | — | منفِّذ |',
  '',
].join('\n');

test('DOC-30 — 🟢 في الوصفِ أو أيِّ خليّةٍ أخرى لا يُغلقُ الصفَّ، وكانَ يُغلقُه', () => {
  const rows = parseDebtRows(DOC30_TABLE);
  // `LIVE-99`: 🟢 في الوصفِ فقط — لا يُغلَقُ.
  const live99 = rows.find((r) => r.id === 'LIVE-99');
  assert.ok(live99, 'LIVE-99 غائبٌ');
  assert.equal(live99.closed, false, '🟢 في الوصفِ أغلقَ الصفَّ — وهو الخللُ الذي يُصلِحُه DOC-30');
  // `LIVE-98`: مشطوبٌ بلا 🟢 — يُغلَقُ بالشطبِ.
  const live98 = rows.find((r) => r.id === 'LIVE-98');
  assert.ok(live98, 'LIVE-98 غائبٌ');
  assert.equal(live98.closed, true, 'الشطبُ وحدَه لا يُغلقُ — وهو خطأٌ');
  // `LIVE-97`: مشطوبٌ وفيه 🟢 في خليّةِ المعرِّفِ — يُغلَقُ.
  const live97 = rows.find((r) => r.id === 'LIVE-97');
  assert.ok(live97, 'LIVE-97 غائبٌ');
  assert.equal(live97.closed, true, 'الشطبُ والرمزُ في المعرِّفِ لا يُغلقُ — وهو خطأٌ');
  // `DOC-99`: 🟢 في عمودٍ آخر لا المعرِّف — لا يُغلَقُ.
  const doc99 = rows.find((r) => r.id === 'DOC-99');
  assert.ok(doc99, 'DOC-99 غائبٌ');
  assert.equal(
    doc99.closed,
    false,
    '🟢 في عمودٍ آخر أغلقَ الصفَّ — وهو الخللُ الذي يُصلِحُه DOC-30',
  );
});

test('DOC-30 — الشطبُ في خليّةِ المعرِّفِ يُغلقُ الصفَّ بلا 🟢 (‏انحدارُ OPS-1/R6-REMEASURE)', () => {
  const table = [
    '### 6 — ما لا يملكُ المنفِّذُ إغلاقَه — يُرفَعُ إلى المالكِ',
    '',
    '| المعرِّفُ | الدَينُ | لماذا | كيفَ |',
    '| --- | --- | --- | --- |',
    '| ~~`OPS-1/R6-REMEASURE`~~ | ~~جُمودٌ مقيسٌ~~ 🟢 **أُغلِقَ في `WL-247`** | — | — |',
    '',
  ].join('\n');
  const rows = parseDebtRows(table);
  const row = rows.find((r) => r.id === 'OPS-1/R6-REMEASURE');
  assert.ok(row, 'OPS-1/R6-REMEASURE غائبٌ');
  assert.equal(row.closed, true, 'المعرِّفُ المشطوبُ لا يُغلقُ — وهو خطأٌ في الانحدار');
});

test('DOC-30 — المستودعُ نفسُه: صفٌّ مفتوحٌ يذكرُ 🟢 في وصفِه لا يُحكَمُ بإغلاقٍ، وOPS-1/R6-REMEASURE يبقى مُغلَقاً', () => {
  const debt = readFileSync(path.join(REPO, manifest.debtRegister), 'utf8');
  const rows = parseDebtRows(debt);
  const lines = debt.split('\n');
  // ‏`WL-580`: كانَ الشاهدُ `DOC-23`؛ أُغلِقَ بقياسٍ على فرعِ التكامل (‏معرِّفٌ مشطوبٌ + 🟢) فصارَ الشاهدُ
  // `DOC-30` نفسَه — معرِّفُه غيرُ مشطوبٍ وصفُّه يذكرُ 🟢 — والإغلاقُ يُقرأُ من خليّةِ المعرِّفِ وحدَها.
  const doc30 = rows.find((r) => r.id === 'DOC-30');
  assert.ok(doc30, 'DOC-30 غائبٌ عن السجلِّ');
  const doc30Line = lines.find((l) => l.startsWith('| `DOC-30` |')) ?? '';
  assert.ok(doc30Line.includes('🟢'), 'صفُّ DOC-30 لم يَعُدْ يذكرُ 🟢 — الشاهدُ لم يَعُدْ شاهداً');
  assert.equal(
    doc30.closed,
    false,
    'DOC-30 يُحكَمُ مُغلَقاً من 🟢 في وصفِه — وهو الخللُ الذي يُصلِحُه DOC-30',
  );
  // وDOC-23 مُغلَقٌ بخليّةِ معرِّفِه (‏شطبٌ + 🟢)، لا بما في وصفِه.
  const doc23 = rows.find((r) => r.id === 'DOC-23');
  assert.ok(doc23, 'DOC-23 غائبٌ عن السجلِّ');
  assert.equal(doc23.closed, true, 'DOC-23 المشطوبُ بـ🟢 لا يُحكَمُ مُغلَقاً');
  assert.ok(
    lines.some((l) => l.startsWith('| ~~`DOC-23`~~ 🟢 |')),
    'خليّةُ DOC-23 بلا العلامةِ الموحَّدة',
  );
  // OPS-1/R6-REMEASURE: معرِّفُه مشطوبٌ — يبقى مُغلَقاً بالشطبِ.
  const opsR6 = rows.find((r) => r.id === 'OPS-1/R6-REMEASURE');
  assert.ok(opsR6, 'OPS-1/R6-REMEASURE غائبٌ عن السجلِّ');
  assert.equal(
    opsR6.closed,
    true,
    'OPS-1/R6-REMEASURE المشطوبُ لا يُحكَمُ مُغلَقاً — وهو خطأٌ في الانحدار',
  );
});

// ── `DOC-31` (‏`WL-342`): الخليّةُ بتعريفِ `R4` — `|` داخلَ كودٍ لا يُقسَم ──

/** تعريفُ `R4` في `scripts/guard-doc-counts.mjs` حرفاً: عددُ الخلايا بعدَ نزعِ الكود. */
const r4CellCount = (/** @type {string} */ line) =>
  line.replace(/`[^`]*`/g, '§').split('|').length - 2;

const DOC31_TABLE = [
  '### 4.6 ديونٌ مكتشفةٌ حيّةٌ لم تُصلَحْ',
  '',
  '| المعرِّفُ | الدَينُ (مقيسٌ) | معيارُ الإغلاقِ | مَن |',
  '| --- | --- | --- | --- |',
  "| `LIVE-96` | كودٌ مُهرَّبٌ: `a === 'x' \\|\\| b` في الوصف | يُغلَقُ بالإصلاح | منفِّذ |",
  '| `LIVE-95` | كودٌ غيرُ مُهرَّبٍ: `/(?:\\s|^-{3,}$)+$/` في الوصف | معيارٌ بـ`x|y` | مالك |',
  '',
].join('\n');

test('DOC-31 — `|` داخلَ كودٍ (‏مُهرَّباً أو لا) لا يُقسَمُ، والمالكُ عمودُ «مَن» لا نصُّ الوصف', () => {
  const rows = parseDebtRows(DOC31_TABLE);
  const live96 = rows.find((r) => r.id === 'LIVE-96');
  const live95 = rows.find((r) => r.id === 'LIVE-95');
  assert.ok(live96 && live95, 'الصفّانِ غائبانِ');
  // كانَ يُقرأُ `b` في الوصفِ مالكاً لـ`LIVE-96`، و`^-{3,}$)+$/` لـ`LIVE-95` — الخللُ الذي يُصلِحُه DOC-31.
  assert.equal(live96.owner, 'منفِّذ');
  assert.equal(live95.owner, 'مالك');
  // والكودُ يُعادُ حرفاً كما كُتِب.
  assert.deepEqual(splitTableCells(DOC31_TABLE.split('\n')[4] ?? ''), [
    '`LIVE-96`',
    "كودٌ مُهرَّبٌ: `a === 'x' \\|\\| b` في الوصف",
    'يُغلَقُ بالإصلاح',
    'منفِّذ',
  ]);
});

test('DOC-31 — `splitTableCells` وتعريفُ `R4` متطابقانِ عدداً في كلِّ صفٍّ من كلِّ جدولٍ في السجلِّ', () => {
  const debt = readFileSync(path.join(REPO, manifest.debtRegister), 'utf8');
  const rows = debt.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(rows.length > 100, 'السجلُّ بلا صفوف');
  const differ = rows.filter((l) => splitTableCells(l).length !== r4CellCount(l));
  assert.deepEqual(differ, [], 'تعريفانِ للخليّةِ يفترقانِ — وهو الخللُ الذي يُصلِحُه DOC-31');
});

test('DOC-31 — المستودعُ نفسُه: مالكا DOC-30 وDOC-27 من عمودِ «مَن»، ولا مالكَ في §2 من HANDOFF نصُّ كود', () => {
  const debt = readFileSync(path.join(REPO, manifest.debtRegister), 'utf8');
  const rows = parseDebtRows(debt);
  const doc30 = rows.find((r) => r.id === 'DOC-30');
  const doc27 = rows.find((r) => r.id === 'DOC-27');
  assert.ok(doc30 && doc27, 'DOC-30 أو DOC-27 غائبٌ');
  assert.equal(doc30.owner, 'منفِّذ', 'مالكُ DOC-30 نصٌّ من وصفِه');
  assert.match(doc27.owner, /^منفِّذ/u, 'مالكُ DOC-27 نصٌّ من معيارِه');
  for (const r of rows) {
    assert.doesNotMatch(
      r.owner,
      /line\.includes|اختبارٌ يُثبِتُ النسبةَ/u,
      `${r.id}: مالكٌ من نصِّ الوصف`,
    );
  }
  const handoff = readFileSync(path.join(REPO, 'docs', 'HANDOFF.md'), 'utf8');
  assert.doesNotMatch(
    handoff,
    /\| line\.includes|\| اختبارٌ يُثبِتُ النسبةَ/u,
    'HANDOFF يعرضُ نصّاً من وصفِ DOC-30 مالكاً',
  );
});

test('WL-450 — طلبٌ مركَّبٌ في CI يُقاسُ على origin/main لا على قاعدتِه: طبقةٌ سفلى لم تُقَسْ على main لا تَعبُرُ بأخضرِ ما فوقَها', () => {
  const root = fixture();
  // الطبقةُ السفلى: كودٌ بلا ذاكرةٍ على فرعِ مكدّسٍ لم يُقَسْ على main.
  git(root, ['checkout', '-q', '-b', 'stack-base', 'main']);
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  commit(root, 'lower layer: code only');
  // الطبقةُ العليا: تعديلُ وثيقةٍ محايدةٍ فوقَها.
  git(root, ['checkout', '-q', '-b', 'stack-top']);
  write(root, 'docs/THREAT_MODEL.md', '# نموذج التهديد\n\nتصحيحٌ لغويّ.\n');
  commit(root, 'upper layer: neutral doc');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
  git(root, ['update-ref', 'refs/remotes/origin/stack-base', 'stack-base']);
  const env = { ...process.env };
  delete env['PROJECT_STATE_BASE'];
  env['GITHUB_EVENT_NAME'] = 'pull_request';
  env['GITHUB_BASE_REF'] = 'stack-base';
  const run = spawnSync(process.execPath, [GUARD, '--root', root, '--no-consistency'], {
    encoding: 'utf8',
    env,
  });
  const out = `${run.stdout}\n${run.stderr}`;
  assert.match(out, /الأساسُ: origin\/main/u, out);
  assert.equal(run.status, 1, out);
  assert.match(out, /PS2\/NO-RECORD/u);
  // والقياسُ القديمُ على القاعدةِ الحرفيّةِ كانَ يُمرِّرُ الطبقةَ نفسَها:
  assert.equal(runGuard(root, 'origin/stack-base').status, 0, 'فرقُ الطبقةِ العليا وحدَه محايد.');
});

/**
 * فرعُ تكاملٍ فوقَ `main` يحملُ مُدخلةً لم تبلغْ `main`، وطلبٌ إليه — كما على المستودعِ اليوم.
 *
 * @returns {string}
 */
function integrationRepo() {
  const root = fixture();
  git(root, ['checkout', '-q', '-b', 'integration', 'main']);
  addEntry(root, {
    id: 'WL-002',
    title: 'عملٌ على فرعِ التكامل',
    files: ['src/app.mjs', 'PROJECT_STATUS.md'],
  });
  write(root, 'src/app.mjs', 'export const v = 2;\n');
  regenerateHandoff(root);
  commit(root, 'WL-002 on integration only');
  git(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
  git(root, ['update-ref', 'refs/remotes/origin/integration', 'integration']);
  git(root, ['checkout', '-q', '-b', 'pr-to-integration', 'integration']);
  return root;
}

/**
 * الحاجزُ كما يُشغِّلُه CI لطلبِ دمجٍ قاعدتُه `baseRef`.
 *
 * @param {string} root
 * @param {string} baseRef
 */
function runGuardAsPr(root, baseRef) {
  const env = { ...process.env };
  delete env['PROJECT_STATE_BASE'];
  delete env['PROJECT_STATE_HISTORY_BASE'];
  env['GITHUB_EVENT_NAME'] = 'pull_request';
  env['GITHUB_BASE_REF'] = baseRef;
  const run = spawnSync(process.execPath, [GUARD, '--root', root, '--no-consistency'], {
    encoding: 'utf8',
    env,
  });
  return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
}

test('WL-584 (‏DOC-24) — طلبٌ إلى فرعِ التكاملِ يحذفُ مُدخلةً لم تبلغْ main يُرَدُّ (‏PS11) على القاعدةِ الحرفيّة', () => {
  const root = integrationRepo();
  // الحذفُ الصامتُ: المُدخلةُ وسطرُها كأنْ لم يكونا (‏حادثةُ `WL-577` المقيسةُ على `fd9c687e`).
  git(root, ['checkout', '-q', 'main', '--', 'docs/roadmap/05-work-log.md', 'PROJECT_STATUS.md']);
  regenerateHandoff(root);
  commit(root, 'silently drop WL-002');
  const r = runGuardAsPr(root, 'integration');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /الأساسُ: origin\/main/u, 'WL-450 باقٍ: الحزمةُ تُقاسُ على main.');
  assert.match(
    r.out,
    /التاريخُ: كلُّ مُدخلةٍ وسطرِ لوحةٍ على الأساسِ باقٍ/u,
    'وعلى main وحدَه لا فقدَ — وهو عينُ الثغرة.',
  );
  assert.match(
    r.out,
    /التاريخُ على القاعدةِ الحرفيّةِ: origin\/integration = [0-9a-f]{12} · ساقطٌ/u,
  );
  assert.match(
    r.out,
    /PS11\/HISTORY-LOST: مُدخلةُ `WL-002`[^\n]*على القاعدةِ الحرفيّةِ `origin\/integration`/u,
  );
  assert.match(r.out, /PS11\/STATUS-HISTORY-LOST: سطرُ «آخر تحديث» لـ`WL-002`/u);
});

test('WL-584 (‏DOC-24) — الطلبُ نفسُه بلا حذفٍ يمرُّ على القاعدتَين، وقاعدةٌ حرفيّةٌ لا تُحَلُّ عجزٌ لا تخطٍّ', () => {
  const root = integrationRepo();
  write(root, 'docs/THREAT_MODEL.md', '# نموذج التهديد\n\nتصحيحٌ لغويّ.\n');
  commit(root, 'neutral doc on top of integration');
  const ok = runGuardAsPr(root, 'integration');
  assert.equal(ok.status, 0, ok.out);
  assert.match(
    ok.out,
    /التاريخُ على القاعدةِ الحرفيّةِ: origin\/integration = [0-9a-f]{12} · كلُّ مُدخلةٍ/u,
  );
  // طلبٌ قاعدتُه main: لا قاعدةَ حرفيّةً ثانيةً (‏هي نفسُها) — لا سطرَ ولا قياسَ مكرَّر.
  assert.doesNotMatch(runGuardAsPr(root, 'main').out, /القاعدةِ الحرفيّةِ/u);
  const lost = runGuardAsPr(root, 'no-such-branch');
  assert.equal(lost.status, 2, lost.out);
  assert.match(lost.out, /قاعدةُ التاريخِ الحرفيّةُ `origin\/no-such-branch` لا تُحَلُّ/u);
});

/**
 * الحاجزُ كما يُشغِّلُه CI لحدثٍ بلا طلب (‏`push` أو `workflow_dispatch`).
 *
 * @param {string} root
 * @param {string} event
 */
function runGuardAsEvent(root, event) {
  const env = { ...process.env };
  delete env['PROJECT_STATE_BASE'];
  delete env['PROJECT_STATE_HISTORY_BASE'];
  delete env['GITHUB_BASE_REF'];
  env['GITHUB_EVENT_NAME'] = event;
  const run = spawnSync(process.execPath, [GUARD, '--root', root, '--no-consistency'], {
    encoding: 'utf8',
    env,
  });
  return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
}

test('WL-585 — كوميتُ دمجٍ في فرعِ التكاملِ يُسقِطُ مُدخلةً لم تبلغْ main: push يرُدُّه (‏PS11 على HEAD^1)، والتشغيلُ اليدويُّ لا يراه', () => {
  const root = integrationRepo();
  // طلبٌ يُسقِطُ `WL-002` (‏على التكاملِ وحدَه) ويُضيفُ عملَه `WL-003` — حلُّ تعارضٍ خاطئٌ.
  git(root, ['checkout', '-q', 'main', '--', 'docs/roadmap/05-work-log.md', 'PROJECT_STATUS.md']);
  addEntry(root, {
    id: 'WL-003',
    title: 'عملٌ يُدمَجُ في التكامل',
    files: ['src/app.mjs', 'src/other.mjs', 'PROJECT_STATUS.md'],
  });
  write(root, 'src/other.mjs', 'export const w = 1;\n');
  regenerateHandoff(root);
  commit(root, 'WL-003, silently dropping WL-002');
  git(root, ['checkout', '-q', 'integration']);
  git(root, ['merge', '-q', '--no-ff', '-m', 'Merge pr-to-integration', 'pr-to-integration']);
  // `push` إلى فرعِ التكامل: الأساسُ الأبُ الأوّلُ — رأسُ التكاملِ قبلَ الدمج.
  const push = runGuardAsEvent(root, 'push');
  assert.equal(push.status, 1, push.out);
  assert.match(push.out, /الأساسُ: HEAD\^1/u, push.out);
  assert.match(push.out, /PS11\/HISTORY-LOST: مُدخلةُ `WL-002`/u, push.out);
  assert.match(push.out, /PS11\/STATUS-HISTORY-LOST: سطرُ «آخر تحديث» لـ`WL-002`/u, push.out);
  // `workflow_dispatch` (‏الطريقُ الوحيدُ قبلَ `WL-585`): يقيسُ على `merge-base HEAD origin/main`،
  // و`WL-002` لم يبلغْ `main` — فيمرُّ الكوميتُ نفسُه أخضرَ. هذا عينُ الثغرةِ لا سلوكٌ مقصود.
  const dispatch = runGuardAsEvent(root, 'workflow_dispatch');
  assert.equal(dispatch.status, 0, dispatch.out);
  assert.match(dispatch.out, /التاريخُ: كلُّ مُدخلةٍ وسطرِ لوحةٍ على الأساسِ باقٍ/u, dispatch.out);
});

test('WL-621 (‏`DOC-33`) — طلبٌ إلى التكاملِ يُغيِّرُ ما تصفُه وثيقةٌ حدّثَها طلبٌ سابقٌ لم يبلغْ main: PS8 على فرقِ الطبقة كما يراه push بعدَ الدمج', () => {
  const root = integrationRepo();
  // طلبٌ سابقٌ مدموجٌ في التكاملِ حدّثَ `docs/CURRENT_STATE.md` — فهو في فرقِ `origin/main` لكلِّ طلبٍ لاحق.
  git(root, ['checkout', '-q', 'integration']);
  write(root, 'docs/CURRENT_STATE.md', '# الحالة\n\nوصفٌ حدّثَه WL-003.\n');
  addEntry(root, {
    id: 'WL-003',
    title: 'وصفٌ على التكامل',
    files: ['docs/CURRENT_STATE.md', 'PROJECT_STATUS.md'],
  });
  regenerateHandoff(root);
  commit(root, 'WL-003 updates CURRENT_STATE on integration');
  git(root, ['update-ref', 'refs/remotes/origin/integration', 'integration']);
  git(root, ['checkout', '-q', '-B', 'pr-to-integration', 'integration']);
  // الطلبُ: تغييرٌ إنتاجيٌّ بلا تحديثِ الوثيقةِ ولا إعلانِ «غيرُ متأثِّر» (‏حادثةُ `#633`/`ci.yml`).
  write(root, 'src/production/entry.mjs', 'export const p = 3;\n');
  addEntry(root, { id: 'WL-004', files: ['src/production/entry.mjs', 'PROJECT_STATUS.md'] });
  regenerateHandoff(root);
  commit(root, 'WL-004 production change, CURRENT_STATE untouched');
  const pr = runGuardAsPr(root, 'integration');
  assert.equal(pr.status, 1, pr.out);
  assert.match(pr.out, /الأساسُ: origin\/main/u, 'WL-450 باقٍ: الحزمةُ تُقاسُ على main أيضاً.');
  assert.match(
    pr.out,
    /PS8\/AFFECTED-DOC-STALE: `docs\/CURRENT_STATE\.md`[^\n]*على فرقِ الطبقةِ فوقَ `origin\/integration`/u,
    pr.out,
  );
  assert.match(pr.out, /فرقُ الطبقةِ فوقَ القاعدةِ الحرفيّةِ: origin\/integration = [0-9a-f]{12}/u);
  // الشاهدُ المستقلّ: الشجرةُ نفسُها مدموجةً يرُدُّها `push` (‏الأساسُ HEAD^1) بالرمزِ نفسِه.
  git(root, ['checkout', '-q', 'integration']);
  git(root, ['merge', '-q', '--no-ff', '-m', 'Merge pr-to-integration', 'pr-to-integration']);
  const push = runGuardAsEvent(root, 'push');
  assert.equal(push.status, 1, push.out);
  assert.match(push.out, /PS8\/AFFECTED-DOC-STALE: `docs\/CURRENT_STATE\.md`/u, push.out);
  // والإعلانُ الصريحُ في مُدخلةِ الطلبِ يُرضي القياسَين.
  git(root, ['reset', '-q', '--hard', 'origin/integration']);
  git(root, ['checkout', '-q', '-B', 'pr-to-integration', 'integration']);
  write(root, 'src/production/entry.mjs', 'export const p = 3;\n');
  addEntry(root, {
    id: 'WL-004',
    files: ['src/production/entry.mjs', 'PROJECT_STATUS.md'],
    extra:
      '- غيرُ متأثِّرٍ: `docs/CURRENT_STATE.md` — ثابتٌ داخليٌّ لا يغيّرُ المسارَ الإنتاجيَّ الموصوف.\n',
  });
  regenerateHandoff(root);
  commit(root, 'declare unaffected');
  const ok = runGuardAsPr(root, 'integration');
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /فرقُ الطبقةِ فوقَ القاعدةِ الحرفيّةِ: [^\n]*متّسق/u, ok.out);
});

test('WL-540 — ملخّصُ التسليم: لا تسقطُ مُدخلةٌ جزئيّةٌ من السلسلةِ المتّصلةِ من الأحدث، والحدُّ الأدنى ثمانٍ', () => {
  const entry = (/** @type {number} */ n, /** @type {string} */ state) =>
    `### [2026-01-01] — WL-${n} — **عنوان ${n}**\n\n- **الحالةُ بعدَ العمل:** ${state}\n`;
  const render = (/** @type {string[]} */ states) =>
    renderHandoff({
      manifest,
      workLog: states.map((st, i) => entry(900 - i, st)).join('\n'),
      status: '',
      debtRegister: '',
      externalReview: null,
      version: null,
    });
  const ids = (/** @type {string} */ text) =>
    [...text.matchAll(/^\| `(WL-\d+)` \|/gmu)].map((m) => m[1]);
  // عشرُ جزئيّاتٍ متّصلةٌ ثمّ مُغلَقة: العشرُ كلُّها تظهر، والمُغلَقةُ الأقدمُ لا.
  const long = ids(render([...Array(10).fill('🟨 جزئي'), '🟩 مكتمل', '🟩 مكتمل']));
  assert.equal(long.length, 10);
  assert.ok(long.includes('WL-891') && !long.includes('WL-890'), JSON.stringify(long));
  // سلسلةٌ قصيرة: الحدُّ الأدنى ثمانٍ كما كان.
  assert.equal(ids(render(['🟨 جزئي', '🟩 مكتمل', ...Array(10).fill('🟩 مكتمل')])).length, 8);
  // جزئيّةٌ بعدَ مُغلَقةٍ ليست في السلسلةِ المتّصلة.
  assert.equal(
    ids(render([...Array(9).fill('🟨 جزئي'), '🟩 مكتمل', ...Array(5).fill('🟨 جزئي')])).length,
    9,
  );
});

// مراجعةُ `#601` على `830a0ad6` (‏N1، N3): المسارُ الصريحُ (‏الخطّافُ المحلّيُّ لا يعرفُ قاعدةَ الطلب) بلا اختبار،
// وسطرُ الحرفيّةِ كانَ يقولُ «باقٍ» عن فقدٍ مكرَّرٍ مع `main`.

/**
 * الحاجزُ خارجَ CI بقاعدةٍ حرفيّةٍ صريحة.
 *
 * @param {string} root
 * @param {{ flag?: string, env?: string }} how
 */
function runGuardExplicit(root, how) {
  const env = { ...process.env };
  for (const k of [
    'PROJECT_STATE_BASE',
    'PROJECT_STATE_HISTORY_BASE',
    'GITHUB_EVENT_NAME',
    'GITHUB_BASE_REF',
  ])
    delete env[k];
  if (how.env !== undefined) env['PROJECT_STATE_HISTORY_BASE'] = how.env;
  const args = [GUARD, '--root', root, '--no-consistency'];
  if (how.flag !== undefined) args.push('--history-base', how.flag);
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', env });
  return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
}

test('WL-584 (‏DOC-24) — `--history-base` و`PROJECT_STATE_HISTORY_BASE` خارجَ CI يقيسانِ القاعدةَ الحرفيّة، وبلاهما لا قياس', () => {
  const root = integrationRepo();
  git(root, ['checkout', '-q', 'main', '--', 'docs/roadmap/05-work-log.md', 'PROJECT_STATUS.md']);
  regenerateHandoff(root);
  commit(root, 'silently drop WL-002');
  const none = runGuardExplicit(root, {});
  // ‏خارجَ CI الحزمةُ تُقاسُ على main (‏فـ`src/app.mjs` من فرعِ التكاملِ يُسمّى PS2 هنا)، والتاريخُ على main وحدَه.
  assert.doesNotMatch(none.out, /القاعدةِ الحرفيّةِ/u, none.out);
  assert.doesNotMatch(
    none.out,
    /HISTORY-LOST: مُدخلةُ `WL-002`/u,
    'شرطُ الاستنساخ: الثغرةُ بلا قاعدةٍ صريحة.',
  );
  for (const how of [{ flag: 'origin/integration' }, { env: 'origin/integration' }]) {
    const r = runGuardExplicit(root, how);
    assert.equal(r.status, 1, `${JSON.stringify(how)}\n${r.out}`);
    assert.match(
      r.out,
      /PS11\/HISTORY-LOST: مُدخلةُ `WL-002`[^\n]*على القاعدةِ الحرفيّةِ `origin\/integration`/u,
    );
  }
  for (const how of [{ flag: 'no-such-ref' }, { env: 'deadbeefdead' }]) {
    const r = runGuardExplicit(root, how);
    assert.equal(r.status, 2, `${JSON.stringify(how)}\n${r.out}`);
  }
});

test('WL-584 (‏DOC-24) — فقدٌ على القاعدتَين يُعَدُّ مرّةً، وسطرُ الحرفيّةِ لا يقولُ «باقٍ»', () => {
  const root = integrationRepo();
  const log = readFileSync(path.join(root, LOG), 'utf8');
  write(root, LOG, log.replace(/### \[2026-10-01\][\s\S]*$/u, ''));
  regenerateHandoff(root);
  commit(root, 'drop WL-001 (on main and on integration)');
  const r = runGuardAsPr(root, 'integration');
  assert.equal(r.status, 1, r.out);
  assert.match(
    r.out,
    /التاريخُ على القاعدةِ الحرفيّةِ: origin\/integration = [0-9a-f]{12} · ساقطٌ/u,
  );
  assert.doesNotMatch(r.out, /القاعدةِ الحرفيّةِ: [^\n]*باقٍ/u);
  const lost = r.out.match(/PS11\/HISTORY-LOST: مُدخلةُ `WL-001`/gu) ?? [];
  assert.equal(lost.length, 1, `الفقدُ نفسُه مرّةً واحدةً لا مرّتين:\n${r.out}`);
});

/**
 * مدقِّقٌ مرجعيٌّ مستقلٌّ عن `tokenizeInline` (‏`DOC-32`، `WL-619`) بقاعدةِ CommonMark لـcode spans: سلسلةُ backtick
 * بطولِ k (‏غيرُ مسبوقةٍ بهروب) لا يُغلِقُها إلّا أوّلُ سلسلةٍ بعدَها **بالطولِ نفسِه**. يُعيدُ الأكوادَ بطولِ
 * محدِّدِها ومحتواها، والسلاسلَ اليتيمة، وعددَ `**` خارجَ الكودِ والهروب.
 * @param {string} md
 */
function inlineFacts(md) {
  /** @type {Array<{ k: number, body: string }>} */
  const codes = [];
  /** @type {number[]} */
  const orphans = [];
  let stars = 0;
  let trailingOpenerAfterSpace = false;
  const re = /\\[!-/:-@[-`{-~]|`+|\*+/gu;
  /** @type {RegExpExecArray | null} */
  let m;
  while ((m = re.exec(md)) !== null) {
    const tok = m[0];
    if (tok.startsWith('\\')) continue;
    if (tok.startsWith('*')) {
      stars += Math.floor(tok.length / 2);
      if (m.index + tok.length === md.length && /\s$/u.test(md.slice(0, m.index)))
        trailingOpenerAfterSpace = true;
      continue;
    }
    const k = tok.length;
    const from = m.index + k;
    const closeRe = /`+/gu;
    closeRe.lastIndex = from;
    /** @type {RegExpExecArray | null} */
    let c;
    let found = -1;
    while ((c = closeRe.exec(md)) !== null) {
      if (c[0].length === k) {
        found = c.index;
        break;
      }
    }
    if (found === -1) orphans.push(k);
    else {
      codes.push({ k, body: md.slice(from, found) });
      re.lastIndex = found + k;
    }
  }
  return { codes, orphans, stars, trailingOpenerAfterSpace };
}

/**
 * سليمٌ إن لم يبقَ محدِّدُ كودٍ يتيم، وتزاوجَت `**`، ولم يأتِ مُغلِقٌ بعدَ فراغ. وإن أُعطيَ الأصلُ: كلُّ كودٍ في
 * المقصوصِ بطولِ محدِّدِ نظيرِه في الأصلِ ومحتواه بادئةٌ من محتواه — لا يكفي أن يكونَ عددُ العلاماتِ زوجيّاً.
 * @param {string} clipped @param {string} [original]
 */
function markdownSound(clipped, original) {
  const c = inlineFacts(clipped);
  if (c.orphans.length > 0 || c.stars % 2 !== 0 || c.trailingOpenerAfterSpace) return false;
  if (original === undefined) return true;
  const o = inlineFacts(original);
  return c.codes.every(
    (x, i) =>
      o.codes[i] !== undefined && o.codes[i].k === x.k && o.codes[i].body.startsWith(x.body),
  );
}

test('DOC-32 — ملخّصُ التسليم: القصُّ لا يتركُ `**` ولا علامةَ كودٍ مفتوحةً قبلَ فاصلِ العمود (‏ولا في الملخّصِ المُلتزَم)', () => {
  const balanced = markdownSound;
  const long = `**${'كلمةٌ '.repeat(20)}\`LIVE-75/C1-RACE\` (‏\`A\` ${'تتمّة '.repeat(30)}**`;
  const handoff = renderHandoff({
    manifest,
    workLog: `### [2026-01-01] — WL-900 — ${long}\n\n- **الحالةُ بعدَ العمل:** 🟡 ${'حالةٌ '.repeat(40)}\n`,
    status: `آخر تحديث: **2026-01-01** — \`WL-900\` — **${'سطرٌ '.repeat(100)}**`,
    debtRegister: '',
    externalReview: null,
    version: null,
  });
  const row = handoff.split('\n').find((l) => l.startsWith('| `WL-900`'));
  assert.ok(row, handoff);
  for (const cell of splitTableCells(row))
    assert.ok(balanced(cell), `خليّةٌ غيرُ متوازنة: «${cell}»`);
  const head = handoff.split('\n').find((l) => l.startsWith('- **سطرُ اللوحةِ الأوّلُ:**')) ?? '';
  assert.ok(balanced(head), head);
  // ‏القصُّ عندَ نصفِ \`**\` أو داخلَ كود، والنصُّ القصيرُ لا يُمَسّ.
  assert.equal(clipMarkdown('**ab**cd', 5), '**ab**');
  assert.equal(clipMarkdown('x `code` y', 5), 'x `co`');
  assert.equal(clipMarkdown('**قصير**', 50), '**قصير**');
  // ‏والملخّصُ المُلتزَمُ نفسُه: كلُّ صفٍّ في جدولِ §1 متوازن.
  const committed = readFileSync(path.join(REPO, manifest.handoff), 'utf8');
  const rows = committed.split('\n').filter((l) => /^\| `WL-\d+` \|/u.test(l));
  assert.ok(rows.length >= 8);
  for (const r of rows)
    for (const cell of splitTableCells(r))
      assert.ok(balanced(cell), `${r.slice(0, 40)}: «${cell}»`);
});

/**
 * السلوكُ القديمُ حرفيّاً (‏قبلَ `WL-619`) — يبقى هنا ليُثبِتَ أنّ المدقِّقَ يُسقِطُه، لا ليُستعمَل.
 * @param {string} text @param {number} n
 */
function legacyClipMarkdown(text, n) {
  if (text.length <= n) return text;
  let s = text.slice(0, n);
  while (s.endsWith('*') || s.endsWith('\\')) s = s.slice(0, -1);
  if ((s.match(/`/gu) ?? []).length % 2 === 1) s += '`';
  if ((s.replace(/`[^`]*`/gu, '').match(/\*\*/gu) ?? []).length % 2 === 1) s += '**';
  return s;
}

const DOC32_CORPUS = [
  'x `code` y',
  'x ``co`de`` y',
  'a ```t`` `x``` z',
  '**bold `c` more** tail',
  '\\`not code\\` and `code`',
  '**a** and **b `x` c** `d` **e**',
  '**a\\*b** `c`',
  '🟨 **جزئي** `a` 🟢 ``b``',
  '**حكمُ `#632`: فحصُ `InitPlan` مرّةً ``x`y`` و`RISK-0054 = NO-GO`**',
];

test('DOC-32/WL-619 — القصُّ عندَ كلِّ حدٍّ يُبقي محدِّداتِ الكودِ بأطوالِها والتوكيدَ مُغلَقاً', () => {
  // ‏المثالُ المضادُّ: القصُّ بعدَ backtick الافتتاحيّةِ مباشرةً لا يُنتِجُ «``» إغلاقاً لمحدِّدٍ مفرد.
  assert.equal(clipMarkdown('x `code`', 3), 'x');
  assert.notEqual(clipMarkdown('x `code`', 3), 'x ``');
  // ‏قبلَ المحدِّد · داخلَه · بعدَ الإغلاق · عندَ الحدِّ نفسِه.
  assert.equal(clipMarkdown('ab `cd` ef', 2), 'ab');
  assert.equal(clipMarkdown('ab `cd` ef', 5), 'ab `c`');
  assert.equal(clipMarkdown('ab `cd` ef', 7), 'ab `cd`');
  assert.equal(clipMarkdown('ab `cd`', 7), 'ab `cd`');
  // ‏محدِّداتٌ بطولِ 2 و3 تُغلَقُ بطولِها، ولا تُغلَقُ بسلسلةٍ أقصرَ داخلَها.
  assert.equal(clipMarkdown('a ``co`de`` b', 8), 'a ``co`d``');
  assert.equal(clipMarkdown('a ``co`de`` b', 6), 'a ``co``');
  assert.equal(clipMarkdown('a ```t`` x``` z', 10), 'a ```t`` x```');
  // ‏القصُّ داخلَ سلسلةٍ لا يُقسِمُها.
  assert.equal(clipMarkdown('a ``co`de`` b', 3), 'a');
  // ‏backtick مُهرَّبةٌ ليست محدِّداً، والهروبُ لا يُقسَم.
  assert.equal(clipMarkdown('\\`a\\` b', 4), '\\`a');
  assert.equal(clipMarkdown('\\`a\\` b', 3), '\\`a');
  // ‏التوكيدُ مع الكود: الكودُ يُغلَقُ أوّلاً ثمّ `**`، ولا مُغلِقَ بعدَ فراغ، ولا توكيدَ فارغ.
  assert.equal(clipMarkdown('**a `bc` d**', 6), '**a `b`**');
  assert.equal(clipMarkdown('**a b c**', 4), '**a**');
  // ‏‏`WL-620`: ‏`**` قبلَ فراغٍ ليست فاتحةً في CommonMark (‏ليست left-flanking) — الأصلُ يُعرَضُ «x **   y**» حرفيّاً،
  // ‏فالقصُّ الأمينُ «x **» لا «x» (‏توقّعُ WL-619 كانَ على نموذجِ التبديل). المرجعُ يحكمُ لا التوقّع.
  assert.equal(clipMarkdown('x **   y**', 5), 'x **');
  assert.ok(oracleFaithful('x **   y**', 'x **'));
  // ‏لا يُقسَمُ زوجٌ بديل.
  assert.equal(clipMarkdown('ab🟨cd', 3), 'ab');

  for (const s of DOC32_CORPUS)
    for (let n = 0; n <= s.length; n += 1) {
      const r = clipMarkdown(s, n);
      assert.ok(markdownSound(r, s), `${JSON.stringify(s)} @${n} ⇒ ${JSON.stringify(r)}`);
      assert.ok(!/[\ud800-\udbff]$/u.test(r), `زوجٌ بديلٌ مقسوم: ${JSON.stringify(r)}`);
    }
});

test('DOC-32/WL-619 — المدقِّقُ يُسقِطُ السلوكَ القديم (‏زوجيّةُ العددِ ليست تطابقاً)', () => {
  // ‏مخرجُ القديمِ زوجيُّ العلاماتِ لكنّه غيرُ صالح: ‏«``» حرفيّةٌ و`d` وحدَه كود.
  assert.equal(legacyClipMarkdown('a ``co`de`` b', 8), 'a ``co`d`');
  assert.equal(('a ``co`d`'.match(/`/gu) ?? []).length % 2, 0);
  assert.equal(markdownSound('a ``co`d`', 'a ``co`de`` b'), false);
  assert.equal(legacyClipMarkdown('x `code`', 3), 'x ``');
  assert.equal(markdownSound('x ``', 'x `code`'), false);
  let caught = 0;
  for (const s of DOC32_CORPUS)
    for (let n = 0; n <= s.length; n += 1)
      if (!markdownSound(legacyClipMarkdown(s, n), s)) caught += 1;
  assert.ok(caught > 0, 'المدقِّقُ لا يُميِّزُ القديم');
});

test('DOC-32/WL-619 — الملخّصُ المُلتزَم: سطرُ اللوحةِ الأوّلُ وكلُّ خليّةٍ في الجداولِ سليمة', () => {
  const committed = readFileSync(path.join(REPO, manifest.handoff), 'utf8');
  const head = committed.split('\n').find((l) => l.startsWith('- **سطرُ اللوحةِ الأوّلُ:**'));
  assert.ok(head);
  assert.ok(markdownSound(head), head);
  assert.doesNotMatch(committed, /``\*\*/u);
  const rows = committed.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---'));
  assert.ok(rows.length >= 8);
  for (const r of rows)
    for (const cell of splitTableCells(r))
      assert.ok(markdownSound(cell), `${r.slice(0, 40)}: «${cell}»`);
});

/**
 * ‏`WL-649`: المرجعُ يقيسُ **السياقَ السطريّ** (‏خليّةُ جدول) بقاعدةٍ مستقلّةٍ عن تعبيرِ `BLOCK_START` في الإنتاج: إن لم تكن
 * الكتلةُ الأولى فقرةً هُرِّبَ ما يصنعُها — علامةُ الترقيمِ بعدَ الأرقامِ في قائمةٍ مرقّمة، وإلّا أوّلُ حرف.
 * @param {string} md
 * @returns {string}
 */
function oracleInline(md) {
  const s = md.replace(/^[ \t]+/u, '');
  const first = new CmParser().parse(s).firstChild;
  if (s === '' || (first !== null && first.type === 'paragraph')) return s;
  // ‏كتلةُ HTML في البداية (‏مراجعةُ D1): في الخليّةِ HTML سطريٌّ لا نصٌّ حرفيّ — يُسبَقُ بـ`&#8203;` (‏كيانٌ لحرفٍ عرضُه صفر) فتصيرُ
  // الكتلةُ فقرةً ويبقى الوسمُ وسماً؛ والحرفُ يُحذَفُ من ملمحِ المرجع (‏`htmlOracle`).
  if (first?.type === 'html_block') return `&#8203;${s}`;
  const digits = /^\d+/u.exec(s);
  if (first?.type === 'list' && digits !== null)
    return `${digits[0]}\\${s.slice(digits[0].length)}`;
  return `\\${s}`;
}

/**
 * ‏`DOC-32` (‏`WL-620`): مرجعٌ مستقلٌّ عن `markdownProfile` — يُخرِجُ CommonMark HTML ثمّ يُفكِّكُه وسماً وسماً
 * (‏`<strong>` `<em>` `<code>` `<a>`)، فلا يتّكئُ على مشّاءِ الشجرةِ الذي في الوحدة. لكلِّ حرفٍ ظاهرٍ وسمُه.
 * @param {string} md
 * @returns {Array<[string, string]>}
 */
function htmlOracle(md) {
  const html = new CmHtml().render(new CmParser().parse(oracleInline(md)));
  const ent = /** @type {Record<string, string>} */ ({
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
  });
  const names = /** @type {Record<string, string>} */ ({ strong: 's', em: 'e', code: 'c', a: 'l' });
  /** @type {string[]} */
  const open = [];
  /** @type {Array<[string, string]>} */
  const out = [];
  for (const m of html.matchAll(
    /<!--[\s\S]*?-->|<(\/?)([a-z0-9]+)[^>]*>|(&[a-z#0-9]+;)|([^<&])/gu,
  )) {
    if (m[0].startsWith('<!--')) continue;
    if (m[2] !== undefined) {
      const t = names[m[2]];
      if (t === undefined) continue;
      if (m[1] === '/') open.splice(open.lastIndexOf(t), 1);
      else open.push(t);
      continue;
    }
    const ch = m[3] !== undefined ? (ent[m[3]] ?? m[3]) : String(m[4]);
    if (ch === '\n' || (ch === '\u200b' && out.length === 0)) continue;
    out.push([ch, [...open].sort().join('')]);
  }
  return out;
}

/** @param {string} orig @param {string} clip */
function oracleFaithful(orig, clip) {
  const o = htmlOracle(orig);
  const c = htmlOracle(clip);
  return c.length <= o.length && c.every(([ch, f], i) => o[i]?.[0] === ch && o[i]?.[1] === f);
}

const DOC32_EMPHASIS = [
  '***bold*** tail text',
  '*a **b** c* d',
  '**a *b* c** d',
  '***a* b** c',
  '***a** b* c',
  '**a** *b* c',
  '*a* **b** ***c*** d',
  'a*b*c and more',
  '2 * 3 * 4 = 24',
  '**x**y z',
  '_u_ and __s__ x',
  '**a `*x*` b** c',
  '*a \\* b* c',
  '[link *t*](http://x) **m**',
  '&amp; **b** &lt;',
  '**جزئي *مائل* ``a*b``** 🟨 ذيل',
];

test('DOC-32/WL-620 — التوكيد: كلُّ حدٍّ في المدوّنتَين يُطابِقُ مرجعَ CommonMark HTML حرفاً ووسماً', () => {
  // ‏أمثلةُ المراجعةِ الخارجيّة حرفيّاً (‏`***bold***`، التداخل، نقاطُ القصِّ الطرفيّة).
  assert.equal(clipMarkdown('***bold*** tail text', 5), '***bo***');
  assert.equal(clipMarkdown('***bold*** tail text', 12), '***bold*** t');
  assert.equal(clipMarkdown('*a **b** c* d', 8), '*a **b***');
  assert.equal(clipMarkdown('**a *b* c** d', 7), '**a *b***');
  assert.equal(clipMarkdown('2 * 3 * 4 = 24', 5), '2 * 3');
  assert.equal(clipMarkdown('x', 0), '');
  let fallbacks = 0;
  let total = 0;
  for (const s of [...DOC32_EMPHASIS, ...DOC32_CORPUS])
    for (let n = 0; n <= s.length + 1; n += 1) {
      const r = clipMarkdown(s, n);
      total += 1;
      const exact = oracleFaithful(s, r);
      // ‏الاحتياطُ وحدَه يُسقِطُ تنسيقاً (‏ولا يُضيفُه): نصٌّ ظاهرٌ مُهرَّبٌ بلا علامةٍ واحدة. يُعَدُّ ويُحَدّ.
      const plain = !/[*_`[\]<]/u.test(r.replace(/\\./gu, ''));
      if (!exact && n >= 6 && !s.startsWith('[')) fallbacks += 1;
      assert.ok(
        exact || (plain && clipIsFaithful(s, r, 'subset')),
        `${JSON.stringify(s)} @${n} ⇒ ${JSON.stringify(r)}`,
      );
      assert.ok(clipIsClosed(r), `علامةٌ يتيمةٌ تُزاوِجُ ما بعدَها: ${JSON.stringify(r)}`);
      assert.ok(
        n >= s.length || htmlOracle(r).length <= n,
        `يزيدُ الظاهرُ على الحدّ: ${JSON.stringify(r)}`,
      );
    }
  // ‏الاحتياطُ لا يُبلَغُ عندَ حدٍّ ≥ 6 إلّا داخلَ رابطٍ أوّل (‏لا بادئةَ أمينةً قبلَه) — لا يُصبحُ مَهرَباً عامّاً.
  assert.equal(fallbacks, 0, `احتياطٌ خارجَ الرابط: ${fallbacks}/${total}`);
});

test('DOC-32/WL-620 — المرجعُ يُسقِطُ منطقَ التبديلِ في WL-619 على التوكيد (‏طفرة)', () => {
  // ‏ناتجُ WL-619 حرفيّاً على حالاتِ المراجعة: علاماتٌ زائدةٌ تظهرُ حرفاً أو تُزاوَجُ خطأً.
  for (const [orig, bad] of /** @type {Array<[string, string]>} */ ([
    ['***bold*** tail text', '***bold*** t******'],
    ['*a **b** c* d', '*a **b*'],
    ['2 * 3 * 4 = 24', '2 * 3*'],
  ])) {
    assert.equal(oracleFaithful(orig, bad), false, bad);
    assert.equal(clipIsFaithful(orig, bad), false, bad);
  }
  // ‏والمرجعانِ متّفقانِ على كلِّ حدٍّ (‏مشّاءُ الوحدةِ ليسَ أكرمَ من HTML).
  for (const s of DOC32_EMPHASIS)
    for (let n = 0; n <= s.length; n += 1) {
      const cand = s.slice(0, n);
      assert.equal(clipIsFaithful(s, cand), oracleFaithful(s, cand), `${JSON.stringify(s)} @${n}`);
    }
});

/**
 * ‏`DOC-32` (‏`WL-630`، مراجعةُ 2026-11-28: r1-5 وr2-K1 وr3-D5): عقدُ الاحتياطِ مفحوصاً لا موصوفاً. مولِّدٌ حتميٌّ
 * (‏بذرةٌ ثابتة) من أبجديّةٍ تُكثِرُ العلاماتِ وأسطرَ HTML الخامّ والفراغاتِ البادئة.
 * @param {number} count @param {number} seed
 * @returns {string[]}
 */
function doc32Fuzz(count, seed) {
  let x = seed >>> 0;
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
  const alphabet = [
    '*',
    '**',
    '`',
    '_',
    '[',
    ']',
    '(',
    ')',
    '<!b',
    '>',
    '\n',
    ' ',
    '  ',
    'a',
    'bc',
    'ـ',
    '😀',
    '\\',
    '#',
    '-',
    '1.',
    '&amp;',
    '!',
  ];
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < count; i += 1) {
    let s = '';
    const len = 1 + Math.floor(rand() * 14);
    for (let j = 0; j < len; j += 1) s += alphabet[Math.floor(rand() * alphabet.length)];
    out.push(s);
  }
  return out;
}

/** @param {string} text @param {number} n @param {string} r */
function assertFallbackContract(text, n, r) {
  const where = `${JSON.stringify(text)} @${n} ⇒ ${JSON.stringify(r)}`;
  assert.ok(r.length <= n, `الطولُ فوقَ الحدّ: ${where}`);
  assert.ok(!/[\r\n]/u.test(r), `سطرٌ جديدٌ خامّ: ${where}`);
  assert.ok(!/^\s/u.test(r), `فراغٌ بادئ: ${where}`);
  assert.ok(
    visibleNormalized(text).startsWith(visibleNormalized(r)),
    `ليسَ بادئةَ الظاهر: ${where}`,
  );
  assert.equal(
    visibleNormalized(r),
    markdownProfile(r).text.join(''),
    `الظاهرُ يتغيّرُ بالتطبيع: ${where}`,
  );
  assert.ok(
    markdownProfile(r).fmt.every((f) => f === ''),
    `تنسيقٌ مُضاف: ${where}`,
  );
  assert.ok(clipIsClosed(r), `علامةٌ يتيمة: ${where}`);
}

test('DOC-32/WL-630 — الاحتياط: الطولُ ≤ n، سطرٌ واحد، بلا فراغٍ بادئ، وبادئةُ الظاهرِ المُطبَّع (‏حالاتُ المراجعة وfuzz)', () => {
  // ‏حالاتُ المراجعةِ حرفيّاً (‏r2-K1 وr3-D5)، وحالةُ الطولِ المضاعف.
  const reviewed = /** @type {Array<[string, number]>} */ ([
    ['` `)*(\\b`!)[ *\\_', 11],
    ['\nـ <!b\n][\n😀 [ …', 13],
    ['[!!!!!!!!!!!!!!!!!!!!](u)', 10],
  ]);
  for (const [text, n] of reviewed) assertFallbackContract(text, n, clipFallback(text, n));
  let fallbacks = 0;
  let total = 0;
  for (const text of doc32Fuzz(1500, 20261128))
    for (const n of [1, 2, 3, 5, 8, 13, 21]) {
      total += 1;
      assertFallbackContract(text, n, clipFallback(text, n));
      if (text.length <= n) continue;
      const r = clipMarkdown(text, n);
      if (r === clipFallback(text, n) && !(clipIsFaithful(text, r) && clipIsClosed(r))) {
        fallbacks += 1;
        continue;
      }
      assert.ok(
        clipIsFaithful(text, r) && clipIsClosed(r),
        `${JSON.stringify(text)} @${n} ⇒ ${JSON.stringify(r)}`,
      );
      assert.ok(r.length <= n + 6, `فوقَ الحدِّ بأكثرَ من المُغلِقات: ${JSON.stringify(r)}`);
    }
  // ‏الاحتياطُ يُبلَغُ فعلاً في هذا المولِّد — وإلّا لم يُختبَرْ عقدُه عبرَ `clipMarkdown`.
  assert.ok(fallbacks > 0, `لم يُبلَغِ الاحتياطُ عبرَ clipMarkdown (‏${total} حالة)`);
});

/**
 * ‏`DOC-32`/`DOC-33` (‏`WL-649`): الحالاتُ الأربعُ المعروفةُ للقصّ مقيسةً بعقدِ **الخليّةِ السطريّة في GFM**. الطفرةُ
 * حاضرةٌ في الاختبارِ نفسِه: المرشَّحُ الخطِرُ أمينٌ عندَ CommonMark (‏`clipIsFaithful` وحدَه يقبلُه)، فلولا `gfmHazard`
 * لخرجَ كما هو — والتوكيدُ يُثبِتُ الأمرَين.
 */
test('DOC-32/WL-649 — P1: HTML خامٌّ لا يُقَصُّ داخلَه، والاحتياطُ يُسقِطُ الوسومَ (‏طفرة)', () => {
  for (const [orig, n, bad] of /** @type {Array<[string, number, string]>} */ ([
    ['abc <kbd>Ctrl</kbd> and more text here', 12, 'abc <kbd>Ctr'],
    ['see <span>inner text</span> after', 15, 'see <span>inner'],
  ])) {
    assert.equal(clipIsFaithful(orig, bad), true, `CommonMark وحدَه يقبلُ ${bad}`);
    assert.equal(gfmHazard(orig, bad, bad.length), true, bad);
    const r = clipMarkdown(orig, n);
    assert.ok(!/</u.test(r), `وسمٌ في الناتج: ${r}`);
    assert.ok(visibleNormalized(orig).startsWith(visibleNormalized(r)), r);
    assertFallbackContract(orig, n, r);
  }
});

test('DOC-32/WL-649 — P2 ومراجعة D3/D4: أيُّ `~` مرفوضٌ في المرشَّح، والاحتياطُ يقفُ قبلَ أوّلِ `~` (‏طفرة)', () => {
  const orig = 'a ~~struck~~ tail text';
  assert.equal(clipIsFaithful(orig, 'a ~~struck'), true, 'CommonMark وحدَه يقبلُه');
  assert.equal(gfmHazard(orig, 'a ~~struck', 10), true);
  assert.equal(
    gfmHazard(orig, 'a ~~struck~~', 12),
    true,
    'مزدوجٌ مغلقٌ أيضاً: قواعدُ جوارِ GFM غيرُ منمذجة',
  );
  // ‏مقيسٌ بعرضِ GitHub: الأصلُ يشطبُ أو يُبقي `~` بحسبِ الجوار؛ وما قبلَ أوّلِ `~` واحدٌ في الحالَين.
  for (const [s, n, want] of /** @type {Array<[string, number, string]>} */ ([
    [orig, 10, 'a'],
    ['a ~b~ c and some more words here', 4, 'a'],
    ['<kbd>K</kbd> a ~~ b ~~ c then more text long text', 30, 'K a'],
    ['<kbd>K</kbd> x ~~b~~ and `a~~b` y and more text here', 30, 'K x'],
  ])) {
    const r = clipMarkdown(s, n);
    assert.equal(r, want, s);
    assert.ok(!r.includes('~'), r);
  }
});

test('DOC-32/WL-649 — الرابطُ الآليُّ المجرَّد لا يُقَصُّ داخلَه (‏GitHub كانَ يربطُ البادئةَ إلى هدفٍ آخر)', () => {
  for (const [orig, n] of /** @type {Array<[string, number]>} */ ([
    ['see https://example.com/path end', 20],
    ['see www.example.com/x end', 18],
    ['go http://a.b/c/d/e/f now', 12],
  ])) {
    const bad = orig.slice(0, n);
    assert.equal(clipIsFaithful(orig, bad), true, `CommonMark وحدَه يقبلُ ${bad}`);
    assert.equal(gfmHazard(orig, bad, n), true, bad);
    const r = clipMarkdown(orig, n);
    // ‏إمّا قَطعٌ قبلَ الرابط، وإمّا احتياطٌ مُهرَّبٌ لا يربطُه GFM (‏`https\:\/\/`، `www\.`).
    assert.ok(!/(?:https?:\/\/|www\.)/u.test(r), r);
    assert.ok(visibleNormalized(orig).startsWith(visibleNormalized(r)), r);
  }
  // ‏قصٌّ بعدَ نهايةِ الرابطِ آمن.
  assert.equal(gfmHazard('see https://x.y done', 'see https://x.y do', 18), false);
});

test('DOC-32/WL-649 — P4: علامةُ الكتلةِ في البداية تُقاسُ سطريّاً؛ السياجُ لا يُخرِجُ قصّاً فارغاً (‏طفرة)', () => {
  const fence = '```js code here and more';
  const r = clipMarkdown(fence, 10);
  assert.ok(visibleNormalized(r).length > 0, `قصٌّ فارغ: ${JSON.stringify(r)}`);
  assert.ok(visibleNormalized(fence).startsWith(visibleNormalized(r)), r);
  assert.equal(visibleNormalized(fence).slice(0, 3), '```');
  for (const s of [
    '# heading text',
    '- list item x',
    '1. numbered y',
    '> quoted text',
    '--- an end',
  ]) {
    assert.ok(visibleNormalized(s).startsWith(s.slice(0, 2)), s);
    const c = clipMarkdown(`${s} padding padding`, 10);
    assert.ok(visibleNormalized(`${s} padding padding`).startsWith(visibleNormalized(c)), c);
    assert.ok(visibleNormalized(c).length > 0, s);
  }
});

/**
 * ‏`DOC-32` (‏`WL-649`، مراجعةُ `doc32_33_reviewer` على `48978907`): D1 كتلةُ HTML في البداية ⇒ قصٌّ فارغ؛ D2 البريدُ يُقطَعُ فيُربَطُ
 * إلى هدفٍ آخر (‏والهروبُ لا يمنعُ ربطَه)؛ D5 ‏`\|` داخلَ كودِ العنوانِ يُظهِرُ شرطةً مائلةً زائدة. النواتجُ المنتظرةُ مقيسةٌ بعرضِ
 * GitHub (‏`gh api markdown -f mode=gfm` في خليّةِ جدول) قبلَ تثبيتِها هنا.
 */
test('DOC-32/WL-649 — D1/D2/D5: HTML بادئ، وبريدٌ لا يُقطَع، و`\\|` في خليّة (‏طفرة)', () => {
  for (const [
    s,
    n,
    want,
    ctx,
  ] of /** @type {Array<[string, number, string, { cell?: boolean }]>} */ ([
    ['<!-- note --> a long title text goes here and continues', 20, 'a long title text go', {}],
    ['<p>para</p> a long title text goes here and continues', 20, 'para a long title te', {}],
    ['mail foo@example.com now and then more text', 18, 'mail', {}],
    ['<kbd>K</kbd> mail foo@example.com and more text long', 22, 'K mail', {}],
    ['see mailto:foo@example.com and more text', 14, 'see', {}],
    [
      '<kbd>K</kbd> run `a\\|b` and more text long text',
      30,
      'K run a\\|b and more text long',
      { cell: true },
    ],
    ['run `a\\|b` and more text long text here', 12, 'run `a\\|b` a', { cell: true }],
  ])) {
    const r = clipMarkdown(s, n, ctx);
    assert.equal(r, want, `${JSON.stringify(s)} @${n}`);
    assert.ok(visibleNormalized(s, ctx).startsWith(visibleNormalized(r, ctx)), r);
  }
  // ‏الطفرةُ في الاختبارِ نفسِه: بلا سياقِ الخليّةِ يظهرُ `\` زائداً.
  assert.equal(visibleNormalized('`a\\|b`', { cell: true }), 'a|b');
  assert.equal(visibleNormalized('`a\\|b`'), 'a\\|b');
});
