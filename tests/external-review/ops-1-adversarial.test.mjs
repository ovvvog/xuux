// اختباراتٌ عدائيّةٌ لعقدِ هويّةِ خطِّ أساسِ التخطّي (‏`OPS-1`).
//
// **كلُّ اختبارٍ هنا يُثبِتُ رفضاً برمزِهِ لا مروراً.** فحاجزٌ يَحرُسُ وجودَ ردٍّ ولا
// يَحرُسُ صحّتَهُ لا يَحرُسُ، واختبارٌ يمرُّ لأنَّ الخاصيّةَ لم تُقَسْ ليسَ نجاحاً
// بل سَتراً. ولذلكَ يُقابَلُ **رمزُ الرفضِ بعينِهِ** لا مجرَّدُ فشلٍ.
//
// وفيه ثلاثُ لحظاتِ سباقٍ مقيسةٌ صريحاً (‏شرطُ المالكِ):
//   س١ — قياسٌ على M0 ثمَّ تحرُّكُ main **خارجَ** النطاقِ ⇒ النشرُ يَمضي.
//   س٢ — قياسٌ على M0 ثمَّ تحرُّكُ main **داخلَ** النطاقِ ⇒ النشرُ يُمنَعُ.
//   س٣ — طلبُ دمجٍ مفتوحٌ ثمَّ تحرُّكُ main ⇒ `R8/BASE-DRIFT`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { registerTmpRoot } from '../helpers/tmp-roots.mjs';
import {
  initFixtureRepo,
  commitFiles,
  setOriginMain,
  tapText,
  guardFailureBlock,
  foreignFailureBlock,
  writeFile,
  git,
} from '../helpers/skip-baseline-fixture.mjs';
import { computeScopeDigest } from '../../scripts/lib/skip-baseline-scope.mjs';
import { declaredReviewedCommits } from '../../scripts/fetch-reviewed-commits.mjs';
import { allowSelfStaleOnly } from '../../scripts/measure-skip-baseline.mjs';
import { verifyArtifact } from '../../scripts/verify-skip-baseline-artifact.mjs';
import { checkSkipBaseline } from '../../scripts/guard-skip-baseline.mjs';
import { judgeBotPrCi, REQUIRED_CONTEXT, BOT_ACTOR } from '../../scripts/verify-bot-pr-ci.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TOOL = path.join(REPO_ROOT, 'scripts', 'measure-skip-baseline.mjs');
const ARTIFACT_REL = 'docs/external-review/skip-baseline.json';
const PLAN_REL = 'docs/external-review/M11.05-round-1-plan.md';

/** @returns {string} */
function makeRoot() {
  return registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'xuux-ops1-')));
}

/**
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runTool(args) {
  try {
    const stdout = execFileSync('node', [TOOL, ...args], {
      encoding: 'utf8',
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = /** @type {{ status?: number, stdout?: string, stderr?: string }} */ (err);
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

/** @param {{ tap?: string }} [options] */
function scene(options = {}) {
  const measuredRoot = makeRoot();
  const artifactRoot = makeRoot();
  const measuredSha = initFixtureRepo(measuredRoot);
  initFixtureRepo(artifactRoot);
  const tapPath = path.join(makeRoot(), 'run.tap');
  writeFileSync(tapPath, options.tap ?? tapText(), 'utf8');
  return { measuredRoot, artifactRoot, measuredSha, tapPath };
}

/**
 * @param {{ measuredRoot: string, artifactRoot: string, measuredSha: string, tapPath: string }} s
 * @param {Record<string, string>} [overrides]
 */
function args(s, overrides = {}) {
  /** @type {Record<string, string>} */
  const flags = {
    engagement: 'M11.05',
    plan: PLAN_REL,
    command: 'env -u DATABASE_URL npm test',
    'measured-root': s.measuredRoot,
    'artifact-root': s.artifactRoot,
    'expect-commit': s.measuredSha,
    'expect-main-head': s.measuredSha,
    'test-exit': '0',
    date: '2026-09-22',
    ...overrides,
  };
  const out = [s.tapPath];
  for (const [k, v] of Object.entries(flags)) {
    if (v === '') continue;
    out.push(`--${k}`, v);
  }
  return out;
}

// ════════════════════ هجماتٌ على الأداةِ (A1…A10) ════════════════════

test('ع١ — `--expect-commit` لا يُطابِقُ رأسَ جذرِ القياسِ ⇒ MEASURE_COMMIT_MISMATCH', () => {
  const s = scene();
  const other = commitFiles(s.measuredRoot, { 'src/core.mjs': 'export const value = 7;\n' });
  git(s.measuredRoot, ['reset', '--hard', '--quiet', s.measuredSha]);
  const run = runTool(args(s, { 'expect-commit': other, 'expect-main-head': other }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_COMMIT_MISMATCH/);
});

test('ع٢ — شجرةُ قياسٍ مُوَسَّخةٌ ⇒ MEASURE_TREE_DIRTY', () => {
  const s = scene();
  writeFile(s.measuredRoot, 'src/injected.mjs', 'export const evil = 1;\n');
  const run = runTool(args(s));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_TREE_DIRTY/);
});

test('ع٣ — مرجعٌ تاريخيٌّ: المقاسُ ليسَ رأسَ main ⇒ MEASURE_NOT_MAIN_HEAD', () => {
  const s = scene();
  const newer = commitFiles(s.measuredRoot, { 'src/core.mjs': 'export const value = 3;\n' });
  git(s.measuredRoot, ['reset', '--hard', '--quiet', s.measuredSha]);
  const run = runTool(args(s, { 'expect-main-head': newer }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_NOT_MAIN_HEAD/);
});

test('ع٤ — بصمةٌ مُختصَرةٌ أو اسمُ فرعٍ ⇒ MEASURE_SHA_MALFORMED', () => {
  const s = scene();
  for (const bad of [s.measuredSha.slice(0, 8), 'main', 'HEAD', `${s.measuredSha}0`]) {
    const run = runTool(args(s, { 'expect-commit': bad, 'expect-main-head': bad }));
    assert.equal(run.status, 1, `المُدخَلُ ${bad} يجبُ أن يُرَدَّ.`);
    assert.match(run.stderr, /MEASURE_SHA_MALFORMED/);
  }
});

test('ع٥ — رمزُ خروجٍ صفرٌ وTAP يقولُ إخفاقاً ⇒ MEASURE_EXIT_TAP_DIVERGENT', () => {
  const tap = tapText({
    tests: 4,
    pass: 2,
    fail: 1,
    skipped: 1,
    extraLines: guardFailureBlock(4, 'R6/STALE'),
  });
  const s = scene({ tap });
  const run = runTool(args(s, { 'test-exit': '0' }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_EXIT_TAP_DIVERGENT/);
});

test('ع٥ب — رمزُ خروجٍ غيرُ صفرٍ وTAP يقولُ نجاحاً ⇒ MEASURE_EXIT_TAP_DIVERGENT', () => {
  const s = scene();
  const run = runTool(args(s, { 'test-exit': '1' }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_EXIT_TAP_DIVERGENT/);
});

test('ع٦ — TAP بلا مُلخَّصٍ ختاميٍّ ⇒ رفضٌ لا تخمينٌ', () => {
  const s = scene({ tap: 'TAP version 13\nok 1 - alpha\n' });
  const run = runTool(args(s));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /مُلخَّصٍ ختاميٍّ|MEASURE_TAP/);
});

test('ع٧ — TAP مفقودٌ أصلاً ⇒ MEASURE_TAP_MISSING', () => {
  const s = scene();
  const run = runTool(args({ ...s, tapPath: path.join(makeRoot(), 'ghost.tap') }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_TAP_MISSING/);
});

test('ع٨ — إخفاقٌ أجنبيٌّ **بجانبِ** `R6/STALE` ⇒ MEASURE_FOREIGN_FAILURE', () => {
  const tap = tapText({
    tests: 5,
    pass: 2,
    fail: 2,
    skipped: 1,
    extraLines: [...guardFailureBlock(4, 'R6/STALE'), ...foreignFailureBlock(5)],
  });
  const s = scene({ tap });
  const run = runTool(args(s, { 'test-exit': '1' }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_FOREIGN_FAILURE/);
});

test('ع٩ — إخفاقٌ أجنبيٌّ **بجانبِ** `R7/SCOPE-DRIFT` ⇒ MEASURE_FOREIGN_FAILURE', () => {
  const tap = tapText({
    tests: 5,
    pass: 2,
    fail: 2,
    skipped: 1,
    extraLines: [...guardFailureBlock(4, 'R7/SCOPE-DRIFT'), ...foreignFailureBlock(5)],
  });
  const s = scene({ tap });
  const run = runTool(args(s, { 'test-exit': '1' }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /MEASURE_FOREIGN_FAILURE/);
});

test('ع١٠ — `R8/BASE-DRIFT` وحدَهُ **لا يُستثنى** ⇒ MEASURE_FOREIGN_FAILURE', () => {
  const tap = tapText({
    tests: 4,
    pass: 2,
    fail: 1,
    skipped: 1,
    extraLines: guardFailureBlock(4, 'R8/BASE-DRIFT'),
  });
  const s = scene({ tap });
  const run = runTool(args(s, { 'test-exit': '1' }));
  assert.equal(
    run.status,
    1,
    'استثناءُ R8 ذاتيّاً يَفتحُ المنفَذَ الذي أُغلِقَ بـLIVE-16 — فلا استثناءَ لهُ.',
  );
  assert.match(run.stderr, /MEASURE_FOREIGN_FAILURE/);
  const decision = allowSelfStaleOnly(guardFailureBlock(1, 'R8/BASE-DRIFT').join('\n'), 1);
  assert.equal(decision.allowed, false);
});

test('ع١١ — تبايُنٌ: `# fail 2` وكتلةٌ ذاتيّةٌ واحدةٌ ⇒ رفضٌ (‏`WL-242`)', () => {
  const tap = tapText({
    tests: 4,
    pass: 1,
    fail: 2,
    skipped: 1,
    extraLines: guardFailureBlock(4, 'R6/STALE'),
  });
  const s = scene({ tap });
  const run = runTool(args(s, { 'test-exit': '1' }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /تبايُنٌ|MEASURE_FOREIGN_FAILURE/);
});

test('ع١١ب — `--commit` محذوفٌ: تمريرُهُ يُسقِطُ الأداةَ صريحاً', () => {
  const s = scene();
  const run = runTool(args(s, { commit: 'f'.repeat(40) }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--commit محذوفٌ/);
});

// ════════════════════ هجماتٌ على المُتحقِّقِ (V1…V7) ════════════════════

/**
 * يَبني مشهدَ نشرٍ: جذرٌ موثوقٌ على M0، و`origin/main` مُثبَّتٌ، وأثرٌ مُطابِقٌ.
 * @returns {{ trustedRoot: string, m0: string, artifactText: string, sha256: string }}
 */
function publishScene() {
  const trustedRoot = makeRoot();
  const m0 = initFixtureRepo(trustedRoot);
  setOriginMain(trustedRoot, m0);
  const artifact = {
    generatedBy: 'npm run measure:skip-baseline',
    contractVersion: 2,
    measurements: [
      {
        engagement: 'M11.05',
        plan: PLAN_REL,
        command: 'env -u DATABASE_URL npm test',
        commit: m0,
        mainHeadAtMeasure: m0,
        scopeDigest: computeScopeDigest(trustedRoot, m0),
        measuredOn: '2026-09-22',
        verdict: 'success',
        testFileCount: 1,
        tests: 3,
        pass: 2,
        fail: 0,
        skipped: 1,
        skipLines: 1,
        topLevelSkipPoints: 1,
        attributedToDatabaseUrl: 1,
        otherReasons: [],
      },
    ],
  };
  const artifactText = `${JSON.stringify(artifact, null, 2)}\n`;
  return {
    trustedRoot,
    m0,
    artifactText,
    sha256: createHash('sha256').update(artifactText, 'utf8').digest('hex'),
  };
}

/**
 * @param {{ trustedRoot: string, m0: string, artifactText: string, sha256: string }} p
 * @param {Partial<Parameters<typeof verifyArtifact>[0]>} [overrides]
 */
function verify(p, overrides = {}) {
  return verifyArtifact({
    artifactText: p.artifactText,
    expectedArtifactSha256: p.sha256,
    measuredSha: p.m0,
    mainHeadAtMeasure: p.m0,
    trustedRoot: p.trustedRoot,
    ...overrides,
  });
}

test('ع١٢ — أثرٌ مُعدَّلٌ بايتاً بعدَ رفعِهِ ⇒ VERIFY_ARTIFACT_DIGEST_MISMATCH', () => {
  const p = publishScene();
  const tampered = p.artifactText.replace(
    '"attributedToDatabaseUrl": 1',
    '"attributedToDatabaseUrl": 92',
  );
  const { rejections } = verify(p, { artifactText: tampered });
  assert.ok(
    rejections.some((r) => r.startsWith('VERIFY_ARTIFACT_DIGEST_MISMATCH')),
    rejections.join('\n'),
  );
});

test('ع١٣ — كوميتُ الأثرِ بُدِّلَ ⇒ VERIFY_COMMIT_MISMATCH', () => {
  const p = publishScene();
  const other = 'a'.repeat(40);
  const text = p.artifactText.replace(`"commit": "${p.m0}"`, `"commit": "${other}"`);
  const { rejections } = verify(p, {
    artifactText: text,
    expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  });
  assert.ok(
    rejections.some((r) => r.startsWith('VERIFY_COMMIT_MISMATCH')),
    rejections.join('\n'),
  );
});

test('ع١٣ب — `mainHeadAtMeasure` بُدِّلَ ⇒ VERIFY_MAIN_HEAD_MISMATCH', () => {
  const p = publishScene();
  const text = p.artifactText.replace(
    `"mainHeadAtMeasure": "${p.m0}"`,
    `"mainHeadAtMeasure": "${'b'.repeat(40)}"`,
  );
  const { rejections } = verify(p, {
    artifactText: text,
    expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  });
  assert.ok(
    rejections.some((r) => r.startsWith('VERIFY_MAIN_HEAD_MISMATCH')),
    rejections.join('\n'),
  );
});

test('ع١٤ — `scopeDigest` بُدِّلَ ⇒ PUBLISH_SCOPE_DRIFT', () => {
  const p = publishScene();
  const text = p.artifactText.replace(
    /"scopeDigest": "[0-9a-f]{64}"/,
    `"scopeDigest": "${'c'.repeat(64)}"`,
  );
  const { rejections } = verify(p, {
    artifactText: text,
    expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  });
  assert.ok(
    rejections.some((r) => r.startsWith('PUBLISH_SCOPE_DRIFT')),
    rejections.join('\n'),
  );
});

test('ع١٦ — حكمٌ غيرُ معروفٍ ⇒ VERIFY_VERDICT_UNKNOWN', () => {
  const p = publishScene();
  const text = p.artifactText.replace('"verdict": "success"', '"verdict": "forged"');
  const { rejections } = verify(p, {
    artifactText: text,
    expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  });
  assert.ok(
    rejections.some((r) => r.startsWith('VERIFY_VERDICT_UNKNOWN')),
    rejections.join('\n'),
  );
});

test('ع١٧ — `contractVersion` مفقودٌ أو أقدمُ ⇒ VERIFY_SHAPE_INVALID (لا نشرَ لأثرٍ بلا عقدِ هويّةٍ)', () => {
  const p = publishScene();
  for (const replacement of ['"contractVersion": 1,', '']) {
    const text = p.artifactText.replace('"contractVersion": 2,', replacement);
    const { rejections } = verify(p, {
      artifactText: text,
      expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    });
    assert.ok(
      rejections.some((r) => r.startsWith('VERIFY_SHAPE_INVALID')),
      rejections.join('\n'),
    );
  }
});

test('ع١٧ب — حقلٌ إلزاميٌّ ناقصٌ ⇒ VERIFY_SHAPE_INVALID', () => {
  const p = publishScene();
  const text = p.artifactText.replace(/\s*"testFileCount": 1,/, '');
  const { rejections } = verify(p, {
    artifactText: text,
    expectedArtifactSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  });
  assert.ok(
    rejections.some((r) => r.includes('testFileCount')),
    rejections.join('\n'),
  );
});

test('ع١٧ج — المقاسُ ليسَ رأسَ main في بيانِ التشغيلةِ ⇒ VERIFY_NOT_MAIN_HEAD', () => {
  const p = publishScene();
  const { rejections } = verify(p, { mainHeadAtMeasure: 'd'.repeat(40) });
  assert.ok(
    rejections.some((r) => r.startsWith('VERIFY_NOT_MAIN_HEAD')),
    rejections.join('\n'),
  );
});

test('ع١٧د — `origin/main` غيرُ مقروءٍ ⇒ PUBLISH_SCOPE_DRIFT (لا مادّةَ ⇒ لا نشرَ)', () => {
  const p = publishScene();
  const { rejections } = verify(p, { mainRef: 'refs/remotes/origin/ghost' });
  assert.ok(
    rejections.some((r) => r.startsWith('PUBLISH_SCOPE_DRIFT')),
    rejections.join('\n'),
  );
});

test('ع١٥أ — المشهدُ السليمُ يَمُرُّ: بلا هذا يكونُ كلُّ ما سبقَ رفضاً عامّاً لا قياساً', () => {
  const p = publishScene();
  const { rejections, mainHeadAtPublish } = verify(p);
  assert.deepEqual(rejections, []);
  assert.equal(mainHeadAtPublish, p.m0);
});

// ════════════════════ لحظاتُ السباقِ الثلاثُ (شرطُ المالكِ) ════════════════════

test('س١ — قياسٌ على M0 ثمَّ تحرُّكُ main **خارجَ** النطاقِ ⇒ النشرُ يَمضي', () => {
  const p = publishScene();
  const m1 = commitFiles(p.trustedRoot, {
    'docs/roadmap/05-work-log.md': '## WL-999\nدفعةٌ أخرى\n',
    'PROJECT_STATUS.md': 'آخر تحديث: بعدَ القياسِ\n',
  });
  setOriginMain(p.trustedRoot, m1);
  assert.notEqual(m1, p.m0);
  const { rejections, mainHeadAtPublish } = verify(p);
  assert.deepEqual(
    rejections,
    [],
    'دفعةٌ وثائقيّةٌ لا تُبطِلُ قياساً — وإلا لَما أمكنَ نشرُ أثرٍ في مستودَعٍ يُوثِّقُ كلَّ دفعةٍ.',
  );
  assert.equal(mainHeadAtPublish, m1, 'ورأسُ main عندَ النشرِ **مختلفٌ** عن المقاسِ ومُعلَنٌ.');
});

test('س٢ — قياسٌ على M0 ثمَّ تحرُّكُ main **داخلَ** النطاقِ ⇒ PUBLISH_SCOPE_DRIFT ولا نشرَ', () => {
  const p = publishScene();
  const m1 = commitFiles(p.trustedRoot, { 'src/core.mjs': 'export const value = 42;\n' });
  setOriginMain(p.trustedRoot, m1);
  const { rejections } = verify(p);
  const drift = rejections.filter((r) => r.startsWith('PUBLISH_SCOPE_DRIFT'));
  assert.equal(drift.length, 1, rejections.join('\n'));
  assert.match(drift[0] ?? '', /src\/core\.mjs/, 'والرفضُ يُسمّي المسارَ المختلفَ فلا يُخمَّنُ.');
});

test('س٢ب — وعدّادُ ملفّاتِ الاختبارِ لم يتغيَّرْ: `R6` وحدَهُ كانَ يَمُرُّ أخضرَ', () => {
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  const m1 = commitFiles(dir, { 'src/core.mjs': 'export const value = 42;\n' });
  const countAt = (/** @type {string} */ sha) =>
    git(dir, ['ls-tree', '-r', '--name-only', sha, 'tests'])
      .split('\n')
      .filter((l) => l.endsWith('.test.mjs')).length;
  assert.equal(countAt(m0), countAt(m1), 'العدّادُ واحدٌ في الشجرتَينِ.');
  assert.notEqual(
    computeScopeDigest(dir, m0),
    computeScopeDigest(dir, m1),
    'والبصمةُ مختلفةٌ — وهذا هوَ ما لا يَقدِرُ عليهِ R6 ويَقدِرُ عليهِ R7.',
  );
});

test('س٣ — طلبُ دمجٍ مفتوحٌ ثمَّ تحرُّكُ main ⇒ R8/BASE-DRIFT، ولا استثناءَ ذاتيَّ لهُ', () => {
  // شجرةُ الفرعِ: main عندَ M0 زائدَ تعديلِ وثائقٍ. ثمَّ يتحرَّكُ origin/main إلى M1
  // على فرعٍ آخرَ، فلا يَبقى محتوىً في الفرعِ.
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, m0));
  git(dir, ['checkout', '--quiet', '-b', 'pr/baseline']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'pr: أثرٌ']);

  // أساسٌ مُطابِقٌ ⇒ لا انتهاكَ.
  setOriginMain(dir, m0);
  const before = checkSkipBaseline(dir);
  assert.ok(
    !before.violations.some((v) => v.startsWith('R8/')),
    `أساسٌ محتوىً لا يُحمِّرُ طلبَ دمجٍ: ${before.violations.join(' | ')}`,
  );

  // main يتحرَّكُ على فرعٍ لا يَحتويهِ الطلبُ ⇒ R8 يَسقُطُ.
  git(dir, ['checkout', '--quiet', '-b', 'other', m0]);
  const m1 = commitFiles(dir, { 'src/core.mjs': 'export const value = 5;\n' }, 'main: تقدَّمَ');
  setOriginMain(dir, m1);
  git(dir, ['checkout', '--quiet', 'pr/baseline']);

  const after = checkSkipBaseline(dir);
  const baseDrift = after.violations.filter((v) => v.startsWith('R8/BASE-DRIFT'));
  assert.equal(baseDrift.length, 1, after.violations.join(' | '));
  assert.match(baseDrift[0] ?? '', /ولا استثناءَ ذاتيَّ/);
});

/**
 * أثرٌ صالحٌ لشجرةٍ بعينِها — للاختباراتِ التي تَقيسُ الحاجزَ لا المُتحقِّقَ.
 * @param {string} dir
 * @param {string} sha
 * @returns {string}
 */
function artifactFor(dir, sha) {
  return `${JSON.stringify(
    {
      generatedBy: 'npm run measure:skip-baseline',
      contractVersion: 2,
      measurements: [
        {
          engagement: 'M11.05',
          plan: PLAN_REL,
          command: 'env -u DATABASE_URL npm test',
          commit: sha,
          mainHeadAtMeasure: sha,
          scopeDigest: computeScopeDigest(dir, sha),
          measuredOn: '2026-09-22',
          verdict: 'success',
          testFileCount: 1,
          tests: 3,
          pass: 2,
          fail: 0,
          skipped: 1,
          skipLines: 1,
          topLevelSkipPoints: 1,
          attributedToDatabaseUrl: 1,
          otherReasons: [],
        },
      ],
    },
    null,
    2,
  )}\n`;
}

// ════════════════════ الحاجزُ: R7 حاسمٌ، والمُلاحظةُ مُعلَنةٌ ════════════════════

test('ط١ — `R7/SCOPE-DRIFT` **حاسمٌ** حينَ تكونُ مادّتُهُ حاضرةً', () => {
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, m0));
  commitFiles(dir, { 'src/core.mjs': 'export const value = 99;\n' }, 'تغييرٌ في النطاقِ');
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R7/SCOPE-DRIFT')),
    violations.join(' | '),
  );
});

test('ط٢ — تغييرٌ في `docs/` وحدَهُ **يَمُرُّ** — الحدُّ المُعلَنُ لا المستورُ', () => {
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, m0));
  commitFiles(dir, { 'docs/roadmap/05-work-log.md': '## WL-999\n' }, 'وثائقُ فقط');
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    !violations.some((v) => v.startsWith('R7/')),
    `الاستثناءُ بنيويٌّ وإلا دارَ الأثرُ: ${violations.join(' | ')}`,
  );
});

test('ط٣ — أثرٌ بلا `scopeDigest`: مُلاحظةٌ مُعلَنةٌ باسمِها لا سكوتٌ', () => {
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  const legacy = JSON.parse(artifactFor(dir, m0));
  delete legacy.contractVersion;
  delete legacy.measurements[0].scopeDigest;
  delete legacy.measurements[0].mainHeadAtMeasure;
  delete legacy.measurements[0].verdict;
  writeFile(dir, ARTIFACT_REL, `${JSON.stringify(legacy, null, 2)}\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'أثرٌ بعقدٍ أقدمَ']);
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(!violations.some((v) => v.startsWith('R7/')), violations.join(' | '));
  assert.ok(
    notices.some((n) => n.startsWith('R7/PENDING-MIGRATION')),
    `قاعدةٌ لا تُقاسُ ولا يُعلَنُ أنّها لا تُقاسُ هيَ سَترٌ: ${notices.join(' | ')}`,
  );
});

test('ط٤ — `origin/main` غيرُ مجلوبٍ: مُلاحظةُ `R8/NO-BASE` مُعلَنةٌ', () => {
  const dir = makeRoot();
  const m0 = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, m0));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'أثرٌ']);
  const { notices } = checkSkipBaseline(dir);
  assert.ok(
    notices.some((n) => n.startsWith('R8/NO-BASE')),
    notices.join(' | '),
  );
});

// ══════ فكُّ الجُمودِ: دَينُ `main` لا يُحمَّلُ على طلبٍ لم يُحدِثْهُ ══════
//
// **الجُمودُ الذي تَقيسُهُ هذه المجموعةُ** — وقد وقعَ فعلاً بعدَ دمجِ `#134`:
// أثرُ `main` تقادَمَ عن شجرتِها، فصارَ كلُّ فرعٍ يُحاكَمُ على أساسٍ **متقادِمٍ هوَ
// نفسُهُ**، فيَحمَرُّ كلُّ طلبٍ — ومنهُ الطلبُ الذي يُصلِحُ سببَ التقادُمِ. وذاكَ
// نقضٌ لشرطِ المالكِ: «لا تجعل تغيير main أو إضافة ملفات جديدة ينتج آلياً deadlock
// يمنع مسار إعادة القياس».
//
// **والحدُّ الفاصلُ مقيسٌ لا موصوفٌ:** إن كانَ أثرُ الفرعِ **مُطابِقاً لأثرِ الأساسِ
// حرفاً** فالتقادُمُ دَينُ `main` ⇒ مُلاحظةٌ `BASE-STALE`، و`main` حمراءُ بهِ في
// تشغيلتِها هيَ. وإن مَسَّ الطلبُ الأثرَ بحرفٍ ⇒ **انتهاكٌ**. فلا يُشترى صمتٌ
// بتعديلِ أثرٍ.

test('ج١ — أساسٌ متقادِمٌ وأثرٌ لم يُمَسَّ: مُلاحظةُ `BASE-STALE` لا انتهاكٌ — فلا جُمودَ', () => {
  const { dir } = mainLikeRoot();
  // `main` تتقدَّمُ بملفِّ اختبارٍ بلا إعادةِ قياسٍ ⇒ أثرُها متقادِمٌ.
  const staleMain = commitFiles(dir, { 'tests/on-main.test.mjs': "import 'node:test';\n" }, 'main');
  setOriginMain(dir, staleMain);
  assert.ok(
    checkSkipBaseline(dir).violations.some((v) => v.startsWith('R6/STALE')),
    '**و`main` تبقى حمراءَ** — وهذا شرطُ ألّا يكونَ هذا تخفيفاً.',
  );

  // ثمَّ فرعٌ منها لا يَمَسُّ الأثرَ.
  git(dir, ['checkout', '--quiet', '-b', 'fix/anything']);
  commitFiles(dir, { 'src/unrelated.mjs': 'export const x = 1;\n' }, 'fix: لا يَمَسُّ الأثرَ');
  const { violations, notices } = checkSkipBaseline(dir);
  assert.deepEqual(
    violations,
    [],
    `طلبٌ لا يُطالَبُ بإصلاحِ دَينٍ لم يُحدِثْهُ، وإلّا انسدَّ مسارُ إعادةِ القياسِ: ${violations.join(' | ')}`,
  );
  const stale = notices.find((n) => n.startsWith('BASE-STALE'));
  assert.ok(stale !== undefined, `ولا يُسكَتُ عنهُ: يُعلَنُ مُلاحظةً. ${notices.join(' | ')}`);
  assert.match(stale, /R6\/STALE/, 'والمُلاحظةُ تَحمِلُ نصَّ القاعدةِ كما هوَ لا مُبهَماً.');
  assert.match(stale, /دَينُ `main`/);
});

test('ج٢ — وإن مَسَّ الطلبُ الأثرَ فالحُكمُ انتهاكٌ: لا يُشترى صمتٌ بتعديلِ أثرٍ', () => {
  const { dir } = mainLikeRoot();
  const staleMain = commitFiles(dir, { 'tests/on-main.test.mjs': "import 'node:test';\n" }, 'main');
  setOriginMain(dir, staleMain);
  git(dir, ['checkout', '--quiet', '-b', 'fix/touches']);

  const parsed = JSON.parse(readFileSync(path.join(dir, ARTIFACT_REL), 'utf8'));
  parsed.measurements[0].testFileCount = 999;
  writeFile(dir, ARTIFACT_REL, `${JSON.stringify(parsed, null, 2)}\n`);

  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `أثرٌ مَسَّهُ الطلبُ يُحاكَمُ حاسماً: ${violations.join(' | ')}`,
  );
  assert.ok(!notices.some((n) => n.startsWith('BASE-STALE')), 'ولا مُلاحظةَ تُشترى بتعديلٍ.');
});

test('ج٣ — وعلى `main` نفسِها لا تأجيلَ ولا مُلاحظةَ: التقادُمُ انتهاكٌ يُحمِّرُها', () => {
  const { dir } = mainLikeRoot();
  const moved = commitFiles(dir, { 'tests/on-main.test.mjs': "import 'node:test';\n" }, 'main');
  setOriginMain(dir, moved);
  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    violations.join(' | '),
  );
  assert.ok(
    !notices.some((n) => n.startsWith('BASE-STALE')),
    '`BASE-STALE` مشروطةٌ بمُحاكمةِ أساسٍ — و`main` ليست فرعاً لأحدٍ.',
  );
});

test('ج٤ — كوميتاتُ المراجعةِ المُعلَنةُ تُقرأُ من العقدِ ببرنامجٍ لا بنمطٍ', () => {
  const commits = declaredReviewedCommits(REPO_ROOT);
  assert.ok(commits.length > 0, 'العقدُ يُعلِنُ كوميتاتَ مراجعةٍ.');
  for (const commit of commits) {
    assert.match(commit, /^[0-9a-f]{7,40}$/, `بصمةٌ لا كلامٌ: ${commit}`);
  }
  assert.equal(new Set(commits).size, commits.length, 'ولا تكرارَ.');
});

test('ج٥ — ومسارا الاختبارِ كِلاهما يَجلُبانِها حاسماً قبلَ الحزمةِ (‏`R6-A-10`)', () => {
  const suiteAnchors = {
    'ci.yml': '- name: الاختبارات',
    'measure-skip-baseline.yml': '- name: تشغيلُ الحزمةِ وجمعُ TAP',
  };
  for (const [file, anchor] of Object.entries(suiteAnchors)) {
    const text = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', file), 'utf8');
    const fetchIndex = text.indexOf('npm run fetch:reviewed-commits');
    assert.ok(fetchIndex > -1, `${file}: الجلبُ قائمٌ — وبلا هذا تَخضَرُّ التشغيلةُ ببقايا مجلدٍ.`);
    const suiteIndex = text.indexOf(anchor);
    assert.ok(suiteIndex > -1, `${file}: خطوةُ الحزمةِ قائمةٌ باسمِها.`);
    assert.ok(suiteIndex > fetchIndex, `${file}: الجلبُ قبلَ الحزمةِ.`);
    const doc = parseYaml(text);
    const step = collect(doc, 'run')
      .map(String)
      .find((r) => r.includes('fetch:reviewed-commits'));
    assert.ok(step !== undefined);
    assert.ok(
      !/\|\|\s*true/.test(step),
      `${file}: حاسمةٌ — كوميتٌ مُعلَنٌ لا يُقرأُ يُسقِطُ الخطوةَ ولا يُسكِتُ \`R6-A-10\`.`,
    );
  }
});

test('ج٦ — والمسارُ الثالثُ `npm run validate` يَجلُبُها قبلَ `npm test` كذلكَ (‏`R10-F-06`)', () => {
  // `R10-F-06` (‏`WL-310`): مَسارا CI يَجلُبانِ كوميتاتِ المراجعةِ قبلَ الحزمةِ (‏`ج٥`)، أمّا
  // `npm run validate` — وهوَ الضابطُ التعويضيُّ لـ`EXT-1` في hook ‏`pre-push` — فكانَ
  // يُشغِّلُ `npm test` بلا جلبٍ، فيَسقُطُ `R6-A-10` على كلِّ استنساخٍ كاملٍ لـ`main` لأنّ
  // كوميتَ `M11.05` يَسكُنُ `refs/pull/<n>/head`. فالحزمةُ لا تَخرُجُ `0` محلّيّاً على شجرةٍ
  // سليمةٍ. **والإصلاحُ يُوحِّدُ المساراتِ الثلاثةَ ولا يُرخي الحارسَ.**
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const chain = String(pkg.scripts?.validate ?? '')
    .split('&&')
    .map((part) => part.trim());
  const fetchIndex = chain.indexOf('npm run fetch:reviewed-commits');
  const suiteIndex = chain.indexOf('npm test');
  assert.ok(
    fetchIndex > -1,
    'validate يَجلُبُ كوميتاتِ المراجعةِ — وبلا هذا يَسقُطُ `R6-A-10` محلّيّاً.',
  );
  assert.ok(suiteIndex > -1, 'validate يُشغِّلُ الحزمةَ.');
  assert.equal(fetchIndex, suiteIndex - 1, 'الجلبُ قبلَ الحزمةِ مباشرةً، حاسماً بـ`&&` لا بـ`;`.');
  assert.equal(
    String(pkg.scripts?.['fetch:reviewed-commits'] ?? ''),
    'node scripts/fetch-reviewed-commits.mjs .',
    'والأمرُ المَجلوبُ هوَ نفسُه الذي يُناديه CI.',
  );
});

// ════════ مراجعةُ مرجِعِ الحُكمِ — ثمانيةُ مواضعَ مُقاسةٌ لا موصوفةٌ ════════
//
// **هذه المجموعةُ جوابُ سؤالٍ واحدٍ:** هل نقلُ مرجِعِ `R6`/`R7` في طلبِ الدمجِ من
// الشجرةِ العاملةِ إلى `origin/main` صوابٌ، أم ثُقبٌ مُغلَّفٌ بشرحٍ؟ ولذلكَ لا
// يَكفي هنا أن يَمُرَّ المشهدُ السليمُ: **`م٦` و`م١ب` مُصاغانِ ليَسقُطا إن عادَ
// الحُكمُ إلى الشجرةِ العاملةِ** — فهما كاشفا انحدارٍ لا شاهدا حالٍ.

/**
 * أثرٌ لشجرةٍ بعينِها معَ تعديلِ حقولٍ — لِيُقاسَ **أيُّ شجرةٍ حُوكِمَ عليها**.
 *
 * @param {string} dir
 * @param {string} sha
 * @param {Record<string, unknown>} overrides
 * @returns {string}
 */
function artifactWith(dir, sha, overrides) {
  const parsed = JSON.parse(artifactFor(dir, sha));
  parsed.measurements[0] = { ...parsed.measurements[0], ...overrides };
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

test('م١ — طلبُ دمجٍ يُضيفُ ملفَّ اختبارٍ: R6 و R7 يُحاكِمانِ `origin/main`، والدورانُ لا يعودُ', () => {
  const { dir, sha: base } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/adds-test']);
  commitFiles(dir, { 'tests/added.test.mjs': "import 'node:test';\n" }, 'pr: ملفُّ اختبارٍ');

  const { violations, notices } = checkSkipBaseline(dir);
  // و`R8` باقٍ حارساً على الفرعِ نفسِهِ: أساسٌ محتوىً ⇒ لا انتهاكَ.
  assert.ok(!violations.some((v) => v.startsWith('R8/')), 'أساسٌ محتوىً لا يُحمِّرُ الطلبَ.');
  assert.deepEqual(
    violations,
    [],
    `الدورانُ السابقُ كانَ هنا بعينِهِ — فأيُّ انتهاكٍ عودةٌ لهُ: ${violations.join(' | ')}`,
  );
  const judged = notices.find((n) => n.startsWith('SCOPE/JUDGED-BASE'));
  assert.ok(judged !== undefined, 'ولا تأجيلَ صامتاً: المرجِعُ يُعلَنُ.');
  assert.ok(judged.includes(base.slice(0, 8)), 'والمُلاحظةُ تُسمّي بصمةَ الأساسِ نفسَها.');

  assert.equal(
    git(dir, ['merge-base', '--is-ancestor', base, 'HEAD']) || '',
    '',
    'وهذا هوَ ما يَقيسُهُ R8 فعلاً: الاحتواءُ.',
  );
});

test('م١ب — كاشفُ انحدارٍ لـR6: العدُّ يقعُ على كوميتِ الأساسِ لا على القرصِ', () => {
  const { dir, sha: base } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/adds-test']);
  commitFiles(dir, { 'tests/added.test.mjs': "import 'node:test';\n" }, 'pr: ملفُّ اختبارٍ');

  // شجرةُ الأساسِ فيها ملفُّ اختبارٍ واحدٌ، والقرصُ فيهِ اثنانِ.
  writeFile(dir, ARTIFACT_REL, artifactWith(dir, base, { testFileCount: 1 }));
  assert.ok(
    !checkSkipBaseline(dir).violations.some((v) => v.startsWith('R6/')),
    'أثرٌ يَصِفُ الأساسَ (1) يَمُرُّ.',
  );

  // والعكسُ هوَ الحُجّةُ: أثرٌ يَصِفُ القرصَ (2) **يجبُ أن يَسقُطَ**، وإلّا فالحُكمُ
  // رجعَ إلى الشجرةِ العاملةِ وعادَ الدورانُ.
  writeFile(dir, ARTIFACT_REL, artifactWith(dir, base, { testFileCount: 2 }));
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `لو حُوكِمَ القرصُ لَمَرَّ هذا — فسقوطُهُ هوَ الدليلُ: ${violations.join(' | ')}`,
  );
  assert.ok(
    (violations.find((v) => v.startsWith('R6/STALE')) ?? '').includes(base.slice(0, 8)),
    'والرسالةُ تُسمّي شجرةَ الأساسِ التي حُوكِمَ عليها.',
  );
});

test('م٢ — طلبٌ يُغيِّرُ نطاقاً والعدُّ ثابتٌ: لا bypass صامتٌ — والحُكمُ مُسمّىً موضِعُهُ', () => {
  const { dir, sha: base } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/scope-only']);
  const head = commitFiles(dir, { 'src/core.mjs': 'export const value = 123;\n' }, 'pr: نطاقٌ');

  // العدُّ ثابتٌ فعلاً — فـ`R6` عاجزٌ عن هذه الحالةِ بطبيعتِهِ لا بتأجيلٍ.
  assert.equal(
    countTestFilesAt(dir, base),
    countTestFilesAt(dir, head),
    'عدّادُ الملفّاتِ واحدٌ — وهذا حدُّ R6 لا ثُقبٌ أُحدِثَ.',
  );
  assert.notEqual(
    computeScopeDigest(dir, base),
    computeScopeDigest(dir, head),
    'والبصمةُ مختلفةٌ — فالتغييرُ حقيقيٌّ لا وهميٌّ.',
  );

  const onBranch = checkSkipBaseline(dir);
  assert.ok(!onBranch.violations.some((v) => v.startsWith('R7/')), onBranch.violations.join(' | '));
  assert.ok(
    onBranch.notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    '**وليسَ صامتاً:** كلُّ تشغيلةٍ على فرعٍ تُصرِّحُ بأنَّ R6/R7 قِيسَتا على الأساسِ.',
  );

  // الموضعُ الأوّلُ للحُكمِ: `main` بعدَ الدمجِ — حينَ يَصيرُ التغييرُ حقيقةً فيها.
  setOriginMain(dir, head);
  assert.ok(
    checkSkipBaseline(dir).violations.some((v) => v.startsWith('R7/SCOPE-DRIFT')),
    'على main يَسقُطُ — فالتأجيلُ زمنٌ لا إلغاءٌ.',
  );
});

test('م٢ب — والموضعُ الثاني للحُكمِ قبلَ الدمجِ: `V5` يَرفُضُ النشرَ على النطاقِ المُنزاحِ', () => {
  const p = publishScene();
  const moved = commitFiles(p.trustedRoot, { 'src/core.mjs': 'export const value = 321;\n' });
  setOriginMain(p.trustedRoot, moved);
  const { rejections } = verify(p);
  const drift = rejections.filter((r) => r.startsWith('PUBLISH_SCOPE_DRIFT'));
  assert.equal(drift.length, 1, rejections.join('\n'));
  assert.match(drift[0] ?? '', /src\/core\.mjs/, 'ويُسمّي المسارَ فلا يُخمَّنُ.');
});

test('م٣ — تغييرٌ خارجَ نطاقِ R7: لا إنذارَ كاذباً، على الفرعِ وعلى `main` معاً', () => {
  const { dir } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/outside-scope']);
  const head = commitFiles(
    dir,
    { 'docs/roadmap/05-work-log.md': '## WL-999\n', 'PROJECT_STATUS.md': 'آخر تحديث: ب\n' },
    'pr: خارجَ النطاقِ',
  );
  assert.ok(
    !checkSkipBaseline(dir).violations.some((v) => v.startsWith('R7/')),
    'على الفرعِ لا إنذارَ.',
  );

  setOriginMain(dir, head);
  const onMain = checkSkipBaseline(dir);
  assert.ok(
    !onMain.violations.some((v) => v.startsWith('R7/')),
    `**وعلى main أيضاً** — وإلّا لَما أمكنَ نشرُ أثرٍ في مستودَعٍ يُوثِّقُ كلَّ دفعةٍ: ${onMain.violations.join(' | ')}`,
  );
  assert.ok(
    !onMain.notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    'ولا تأجيلَ على main: الشجرةُ المُحاكَمةُ هيَ العاملةُ.',
  );
});

test('م٤ — `origin/main` غائبٌ: لا نجاحَ صامتٌ — الشجرةُ العاملةُ تُحاكَمُ ومُلاحظتانِ تُعلَنانِ', () => {
  const dir = makeRoot();
  const sha = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, sha));
  commitFiles(dir, { 'tests/added.test.mjs': "import 'node:test';\n" }, 'ملفٌّ');

  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `غيابُ الأساسِ يُغلِقُ لا يَفتحُ: تُحاكَمُ الشجرةُ العاملةُ وهيَ الأشدُّ. ${violations.join(' | ')}`,
  );
  assert.ok(
    notices.some((n) => n.startsWith('R8/NO-BASE')),
    notices.join(' | '),
  );
  assert.ok(
    !notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    'ولا يُدَّعى تأجيلٌ إلى أساسٍ لا وجودَ لهُ.',
  );
});

test('م٤ب — والمُعوِّضُ بنيويٌّ في CI: جلبُ الأساسِ خطوةٌ حاسمةٌ قبلَ الاختباراتِ وقبلَ الحاجزِ', () => {
  const text = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const doc = parseYaml(text);
  const scripts = collect(doc, 'run').map(String);
  const fetchStep = scripts.find((s) => s.includes('refs/remotes/origin/main'));
  assert.ok(fetchStep !== undefined, 'خطوةُ الجلبِ قائمةٌ.');
  assert.ok(
    !/\|\|\s*true/.test(fetchStep) && !/continue-on-error/.test(fetchStep),
    'وحاسمةٌ: فشلُ الجلبِ يُسقِطُ الخطوةَ ولا يُسكِتُ القاعدةَ.',
  );
  const fetchIndex = text.indexOf('git fetch --no-tags origin main:refs/remotes/origin/main');
  assert.ok(fetchIndex > -1);
  assert.ok(
    text.indexOf('run: npm test') > fetchIndex,
    'قبلَ `npm test`: الحزمةُ تُشغِّلُ الحاجزَ عمليّةً منفصلةً.',
  );
  assert.ok(
    text.indexOf('npm run guard:skip-baseline') > fetchIndex,
    'وقبلَ خطوةِ الحاجزِ نفسِها.',
  );
});

test('م٥ — HEAD لا يَحتوي `origin/main`: R8/BASE-DRIFT يَسقُطُ، ولا استثناءَ ذاتيَّ لهُ', () => {
  const { dir, sha: base } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/stale-base']);
  commitFiles(dir, { 'tests/added.test.mjs': "import 'node:test';\n" }, 'pr: ملفٌّ');
  git(dir, ['checkout', '--quiet', '-b', 'other', base]);
  const moved = commitFiles(dir, { 'src/core.mjs': 'export const value = 9;\n' }, 'main: تقدَّمَ');
  setOriginMain(dir, moved);
  git(dir, ['checkout', '--quiet', 'pr/stale-base']);

  const { violations, notices } = checkSkipBaseline(dir);
  const drift = violations.filter((v) => v.startsWith('R8/BASE-DRIFT'));
  assert.equal(drift.length, 1, violations.join(' | '));
  assert.match(drift[0] ?? '', /ولا استثناءَ ذاتيَّ/);
  assert.ok(
    !notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    'ولا تأجيلَ هنا: التأجيلُ مشروطٌ بالاحتواءِ، وهوَ منتفٍ.',
  );

  // ولا يُمرَّرُ R8 عبرَ منفَذِ LIVE-16 بحالٍ.
  const decision = allowSelfStaleOnly(guardFailureBlock(1, 'R8/BASE-DRIFT').join('\n'), 1);
  assert.equal(decision.allowed, false, 'منفَذُ LIVE-16 مسدودٌ أمامَ R8.');
});

test('م٦ — كاشفُ انحدارٍ لـR7: البصمةُ تُحسَبُ على كوميتِ `origin/main` لا على الشجرةِ العاملةِ', () => {
  const { dir, sha: base } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'pr/scope']);
  const head = commitFiles(dir, { 'src/core.mjs': 'export const value = 555;\n' }, 'pr: نطاقٌ');
  const baseDigest = computeScopeDigest(dir, base);
  const headDigest = computeScopeDigest(dir, head);
  assert.notEqual(
    baseDigest,
    headDigest,
    'الشجرتانِ مختلفتانِ — بلا ذلكَ لا يَقيسُ الاختبارُ شيئاً.',
  );

  // ① أثرٌ ببصمةِ الأساسِ ⇒ يَمُرُّ.
  writeFile(dir, ARTIFACT_REL, artifactWith(dir, base, { scopeDigest: baseDigest }));
  assert.ok(
    !checkSkipBaseline(dir).violations.some((v) => v.startsWith('R7/')),
    'أثرٌ يَصِفُ الأساسَ يَمُرُّ.',
  );

  // ② أثرٌ ببصمةِ الشجرةِ العاملةِ ⇒ **يجبُ أن يَسقُطَ**. ولو رجعَ الحُكمُ إلى
  // الشجرةِ العاملةِ لَمَرَّ هذا ولَسقطَ ① — فالاختبارُ يَكشِفُ الانحدارَ في
  // الاتّجاهَينِ معاً لا في واحدٍ.
  writeFile(dir, ARTIFACT_REL, artifactWith(dir, base, { scopeDigest: headDigest }));
  const { violations } = checkSkipBaseline(dir);
  const drift = violations.filter((v) => v.startsWith('R7/SCOPE-DRIFT'));
  assert.equal(drift.length, 1, `سقوطٌ واحدٌ مُتوقَّعٌ: ${violations.join(' | ')}`);
  assert.ok(
    (drift[0] ?? '').includes(base.slice(0, 8)) &&
      (drift[0] ?? '').includes(baseDigest.slice(0, 12)),
    `والرسالةُ تُسمّي كوميتَ الأساسِ وبصمتَهُ — وهذا دليلُ المرجِعِ نصّاً: ${drift[0]}`,
  );
});

test('م٧ — على `main` نفسِها: العدُّ والنطاقُ يُحاكَمانِ على شجرتِها الفعليّةِ حتّى إعادةِ القياسِ', () => {
  // عددُ ملفّاتِ الاختبارِ تغيَّرَ ⇒ أحمرُ.
  const a = mainLikeRoot();
  commitFiles(a.dir, { 'tests/on-main.test.mjs': "import 'node:test';\n" }, 'main: ملفٌّ');
  setOriginMain(a.dir, git(a.dir, ['rev-parse', 'HEAD']).trim());
  const rA = checkSkipBaseline(a.dir);
  assert.ok(
    rA.violations.some((v) => v.startsWith('R6/STALE')),
    rA.violations.join(' | '),
  );
  assert.ok(!rA.notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')));

  // النطاقُ تغيَّرَ والعدُّ ثابتٌ ⇒ أحمرُ أيضاً — وهذا ما لا يَقدِرُ عليهِ R6.
  const b = mainLikeRoot();
  commitFiles(b.dir, { 'src/core.mjs': 'export const value = 8;\n' }, 'main: نطاقٌ');
  setOriginMain(b.dir, git(b.dir, ['rev-parse', 'HEAD']).trim());
  const rB = checkSkipBaseline(b.dir);
  assert.ok(
    rB.violations.some((v) => v.startsWith('R7/SCOPE-DRIFT')),
    rB.violations.join(' | '),
  );
  assert.ok(
    !rB.violations.some((v) => v.startsWith('R6/')),
    'و`R6` صامتٌ هنا — فبلا `R7` كانَ main يَمُرُّ أخضرَ على نطاقٍ مُنزاحٍ.',
  );
});

test('م٨ — سباقٌ: قياسٌ على A ثمَّ تحرَّكَت main إلى B ⇒ V5 يَمنعُ النشرَ، ولا يُعتمَدُ على R6', () => {
  const p = publishScene();
  const a = p.m0;
  const b = commitFiles(p.trustedRoot, { 'src/core.mjs': 'export const value = 2026;\n' });
  setOriginMain(p.trustedRoot, b);

  // R6 وحدَهُ أعمى في هذا السباقِ: العدُّ واحدٌ في A و B.
  assert.equal(
    countTestFilesAt(p.trustedRoot, a),
    countTestFilesAt(p.trustedRoot, b),
    'لو كانَ R6 هوَ الحارسَ لَمَرَّ النشرُ.',
  );

  const { rejections, mainHeadAtPublish } = verify(p);
  assert.equal(mainHeadAtPublish, b, 'ورأسُ main عندَ النشرِ يُقرأُ الآنَ لا يُفترَضُ.');
  const drift = rejections.filter((r) => r.startsWith('PUBLISH_SCOPE_DRIFT'));
  assert.equal(drift.length, 1, rejections.join('\n'));
  assert.ok(
    (drift[0] ?? '').includes(a.slice(0, 12).slice(0, 8)) ||
      (drift[0] ?? '').includes(b.slice(0, 8)),
    'والرفضُ يُسمّي رأسَ main الجديدَ.',
  );
  assert.match(drift[0] ?? '', /src\/core\.mjs/);
});

/**
 * عدُّ ملفّاتِ الاختبارِ في كوميتٍ — مُعِينٌ للقياسِ لا للحُكمِ.
 *
 * @param {string} dir
 * @param {string} commit
 * @returns {number}
 */
function countTestFilesAt(dir, commit) {
  return git(dir, ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', commit, 'tests'])
    .split('\n')
    .filter((l) => l.endsWith('.test.mjs')).length;
}

// ══════ مرجِعُ الحُكمِ: الأثرُ يُقابَلُ بالشجرةِ التي يَصِفُها (فكُّ الدورانِ) ══════
//
// **الدورانُ الذي تَقيسُهُ هذه المجموعةُ:** الأثرُ يَصِفُ `main`، فلو قُوبِلَ بشجرةِ
// فرعٍ لَسقطَ في كلِّ فرعٍ يُضيفُ ملفَّ اختبارٍ — ثمَّ لا مَخرَجَ، لأنَّ إعادةَ القياسِ
// تَشترطُ رأسَ `main` (`A4`). فالمقيسُ هنا شيئانِ لا شيءٌ: أنَّ الفرعَ لا يُحاكَمُ
// بما لا يَصِفُهُ الأثرُ، **وأنَّ `main` لم يُخفَّفْ عنهُ حرفٌ**.

/**
 * جذرٌ على هيئةِ `main`: `HEAD === origin/main`.
 * @returns {{ dir: string, sha: string }}
 */
function mainLikeRoot() {
  const dir = makeRoot();
  const sha = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, sha));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'أثرٌ']);
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, head));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '--amend', '--no-edit']);
  const finalSha = git(dir, ['rev-parse', 'HEAD']).trim();
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, finalSha));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '--amend', '--no-edit']);
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  return { dir, sha: git(dir, ['rev-parse', 'HEAD']).trim() };
}

test('ح١ — فرعٌ يُضيفُ ملفَّ اختبارٍ: R6 لا يَسقُطُ، والأساسُ المُحاكَمُ مُعلَنٌ باسمِهِ', () => {
  const { dir } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'feat/tests']);
  commitFiles(dir, { 'tests/beta.test.mjs': "import 'node:test';\n" }, 'feat: ملفُّ اختبارٍ');
  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    !violations.some((v) => v.startsWith('R6/')),
    `أثرٌ يَصِفُ main لا يُحاكَمُ بشجرةِ فرعٍ — وإلّا فلا مَخرَجَ: ${violations.join(' | ')}`,
  );
  assert.ok(
    notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    `ومرجِعُ الحُكمِ يُعلَنُ ولا يُضمَرُ: ${notices.join(' | ')}`,
  );
});

test('ح٢ — فرعٌ يُغيِّرُ نطاقاً: R7 لا يَسقُطُ على الفرعِ — ويَسقُطُ على main بعدَ الدمجِ', () => {
  const { dir } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'feat/scope']);
  commitFiles(dir, { 'src/core.mjs': 'export const value = 77;\n' }, 'feat: نطاقٌ');
  const onBranch = checkSkipBaseline(dir);
  assert.ok(
    !onBranch.violations.some((v) => v.startsWith('R7/')),
    `على الفرعِ لا حُكمَ: ${onBranch.violations.join(' | ')}`,
  );

  // الدمجُ: يَصيرُ الفرعُ هوَ `main` — فهنا يَصيرُ الانزياحُ حقيقةً ويُحاكَمُ.
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const afterMerge = checkSkipBaseline(dir);
  assert.ok(
    afterMerge.violations.some((v) => v.startsWith('R7/SCOPE-DRIFT')),
    `وعلى main يَسقُطُ — وإلّا كانَ التأجيلُ إلغاءً: ${afterMerge.violations.join(' | ')}`,
  );
});

test('ح٣ — على `main` نفسِهِ: أثرٌ متقادِمٌ يُسقِطُ R6 كما كانَ، بلا حرفِ تخفيفٍ', () => {
  const { dir } = mainLikeRoot();
  commitFiles(dir, { 'tests/gamma.test.mjs': "import 'node:test';\n" }, 'main: ملفٌّ');
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `main يَسقُطُ بالتقادُمِ: ${violations.join(' | ')}`,
  );
  assert.ok(
    !notices.some((n) => n.startsWith('SCOPE/JUDGED-BASE')),
    'ولا تأجيلَ على main: الشجرةُ المُحاكَمةُ هيَ العاملةُ.',
  );
});

test('ح٤ — وعلى `main` أيضاً: انزياحُ نطاقٍ يُسقِطُ R7 كما كانَ', () => {
  const { dir } = mainLikeRoot();
  commitFiles(dir, { 'src/core.mjs': 'export const value = 5;\n' }, 'main: نطاقٌ');
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R7/SCOPE-DRIFT')),
    violations.join(' | '),
  );
});

test('ح٥ — بلا `origin/main` مقروءٍ تُحاكَمُ الشجرةُ العاملةُ — الأشدُّ لا الأخفُّ', () => {
  const dir = makeRoot();
  const sha = initFixtureRepo(dir);
  writeFile(dir, ARTIFACT_REL, artifactFor(dir, sha));
  commitFiles(dir, { 'tests/delta.test.mjs': "import 'node:test';\n" }, 'ملفٌّ');
  const { violations, notices } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `غيابُ الأساسِ لا يُقرأُ إذناً: ${violations.join(' | ')}`,
  );
  assert.ok(
    notices.some((n) => n.startsWith('R8/NO-BASE')),
    notices.join(' | '),
  );
});

test('ح٦ — فرعٌ أساسُهُ قديمٌ: التأجيلُ لا يُعطِّلُ R8 — الحارسُ الحقيقيُّ للفرعِ', () => {
  const { dir, sha } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'feat/old']);
  commitFiles(dir, { 'tests/eps.test.mjs': "import 'node:test';\n" }, 'feat: ملفٌّ');
  git(dir, ['checkout', '--quiet', '-b', 'other', sha]);
  const moved = commitFiles(dir, { 'src/core.mjs': 'export const value = 9;\n' }, 'main: تقدَّمَ');
  setOriginMain(dir, moved);
  git(dir, ['checkout', '--quiet', 'feat/old']);
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R8/BASE-DRIFT')),
    `فرعٌ لا يَحتوي رأسَ main يَسقُطُ بـR8: ${violations.join(' | ')}`,
  );
});

test('ح٧ — عدُّ ملفّاتِ الاختبارِ في كوميتٍ يَرى المسارَ العربيَّ (‏`DOC-11`)', () => {
  const { dir } = mainLikeRoot();
  git(dir, ['checkout', '--quiet', '-b', 'feat/arabic']);
  commitFiles(dir, { 'tests/ولاية/اختبار.test.mjs': "import 'node:test';\n" }, 'feat: عربيٌّ');
  setOriginMain(dir, git(dir, ['rev-parse', 'HEAD']).trim());
  const { violations } = checkSkipBaseline(dir);
  assert.ok(
    violations.some((v) => v.startsWith('R6/STALE')),
    `ملفُّ اختبارٍ بمسارٍ عربيٍّ يُعَدُّ فعلاً — وإلّا سقطَ من العدِّ صامتاً: ${violations.join(' | ')}`,
  );
});

// ════════════════════ بنيةُ سيرِ العملِ: ع١٨ وما معهُ ════════════════════

/** @param {string} rel */
function workflow(rel) {
  return readFileSync(path.join(REPO_ROOT, '.github', 'workflows', rel), 'utf8');
}

/**
 * سيرُ العملِ **مُحلَّلاً لا نصّاً**.
 *
 * **ولماذا هذا فرقٌ حاكمٌ لا تفصيلٌ:** أوّلُ صياغةٍ لهذه التوكيداتِ كانت تَقرأُ نصَّ
 * الملفِّ، فسقطَت ثلاثةُ اختباراتٍ لأنَّ **تعليقاتِ الملفِّ تَشرحُ ما أُزيلَ** فتَذكُرُ
 * `continue-on-error` و`|| true` و`npm install --no-save` و`contents: write` نثراً.
 * ومقياسٌ يَخلِطُ التعليقَ بالمُنفَّذِ يُنتِجُ إنذاراً كاذباً اليومَ **وإذناً كاذباً**
 * غداً: يَكفي أن يُكتَبَ الشرطُ في تعليقٍ ليَمُرَّ. فالقياسُ على الشجرةِ المُحلَّلةِ.
 *
 * @param {string} rel
 * @returns {any}
 */
function workflowDoc(rel) {
  return parseYaml(workflow(rel));
}

/**
 * أوامرُ الشِّلِّ في نصِّ `run` **بلا أجسادِ الـheredoc**.
 *
 * **ولماذا هذا التمييزُ مقيسٌ لا تجميليٌّ:** متنُ طلبِ الدمجِ يُكتَبُ بـheredoc
 * داخلَ `run`، وهوَ يَشرحُ ما أُزيلَ فيَذكُرُ `|| true` نصّاً. فتوكيدٌ يَقرأُ الجسدَ
 * يَسقُطُ على شرحٍ صادقٍ، **ولو عُومِلَ الجسدُ أمراً لَجازَ عكسُهُ**: كتابةُ الشرطِ
 * في متنٍ لتَمريرِ الحاجزِ. فالمقيسُ ما يُنفِّذُهُ الشِّلُّ وحدَهُ.
 *
 * @param {string} script
 * @returns {string[]}
 */
function shellCommands(script) {
  /** @type {string[]} */
  const out = [];
  /** @type {string | null} */
  let terminator = null;
  for (const line of script.split('\n')) {
    if (terminator !== null) {
      if (line.trim() === terminator) terminator = null;
      continue;
    }
    const opened = /<<-?\s*'?([A-Za-z_][A-Za-z0-9_]*)'?/.exec(line);
    if (opened) {
      out.push(line);
      terminator = opened[1] ?? null;
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * كلُّ قيمةٍ لمفتاحٍ بعينِهِ في الشجرةِ المُحلَّلةِ، على أيِّ عمقٍ.
 *
 * @param {unknown} node
 * @param {string} key
 * @returns {unknown[]}
 */
function collect(node, key) {
  /** @type {unknown[]} */
  const found = [];
  /** @param {unknown} current */
  const walk = (current) => {
    if (Array.isArray(current)) {
      for (const item of current) walk(item);
      return;
    }
    if (current === null || typeof current !== 'object') return;
    for (const [k, v] of Object.entries(current)) {
      if (k === key) found.push(v);
      walk(v);
    }
  };
  walk(node);
  return found;
}

test('ع١٨ — سيرُ النشرِ يَفحَصُ أنَّ تعريفَهُ من `refs/heads/main` ويُحرَّكُ بـ`workflow_run`', () => {
  const text = workflow('publish-skip-baseline.yml');
  assert.match(text, /workflow_run:/);
  assert.match(text, /branches:\s*\[main\]/);
  assert.match(text, /publish-skip-baseline\.yml@refs\/heads\/main/);
  assert.match(text, /PUBLISH_WORKFLOW_REF_NOT_MAIN/);
});

test('ب١ — سيرُ القياسِ بلا صلاحيّةِ كتابةٍ في أيِّ موضعٍ مُنفَّذٍ', () => {
  const doc = workflowDoc('measure-skip-baseline.yml');
  assert.equal(doc.permissions?.contents, 'read');
  const permissionBlocks = collect(doc, 'permissions');
  assert.ok(permissionBlocks.length >= 4, 'صلاحيّةٌ مُعلَنةٌ في القمّةِ وفي كلِّ job.');
  // الوظائفُ التي تُنفِّذُ كوداً مقاساً لا تملِكُ إلّا القراءةَ.
  // `dispatch-publish` (LIVE-22) لا يُنفِّذُ كوداً مقاساً — يُرسِلُ `workflow_dispatch`
  // فقط، فـ`actions: write` مطلوبةٌ لإرسالِ الحدثِ ولا تُمكِّنُ من كتابةِ المحتوى.
  const executingJobs = ['resolve', 'produce-tap', 'classify-and-write'];
  for (const jobName of executingJobs) {
    const job = doc.jobs?.[jobName];
    assert.deepEqual(
      job?.permissions,
      { contents: 'read' },
      `مرحلةُ القياسِ ${jobName} تُنفِّذُ كوداً مقاساً — فلا صلاحيّةَ كتابةٍ.`,
    );
  }
  const dispatchJob = doc.jobs?.['dispatch-publish'];
  if (dispatchJob) {
    assert.equal(
      dispatchJob.permissions?.contents,
      'read',
      'dispatch-publish لا يملِكُ صلاحيّةَ كتابةِ محتوى.',
    );
    assert.equal(
      dispatchJob.permissions?.actions,
      'write',
      'dispatch-publish يملِكُ actions:write لإرسالِ workflow_dispatch (LIVE-22).',
    );
  }
  assert.deepEqual(Object.keys(doc.jobs ?? {}), [
    'resolve',
    'produce-tap',
    'classify-and-write',
    'dispatch-publish',
  ]);
});

test('ب١ب — ومرحلةُ النشرِ وحدَها تملِكُ الكتابةَ، ولا تُنفِّذُ كوداً مقاساً', () => {
  const doc = workflowDoc('publish-skip-baseline.yml');
  const job = doc.jobs?.publish;
  assert.equal(job?.permissions?.contents, 'write');
  assert.equal(job?.permissions?.['pull-requests'], 'write');
  assert.equal(job?.environment, 'publish-skip-baseline');
  const runs = collect(doc, 'run').map(String).join('\n');
  for (const forbidden of ['npm run build', 'node --test']) {
    assert.ok(
      !runs.includes(forbidden),
      `مرحلةُ النشرِ تملِكُ الكتابةَ، فلا تُنفِّذُ كودَ شجرةٍ مقاسةٍ: ${forbidden}`,
    );
  }
});

test('ب٢ — `input.ref` إلزاميٌّ ولا قيمةَ افتراضيّةَ ثابتةً', () => {
  const doc = workflowDoc('measure-skip-baseline.yml');
  const input = doc.on?.workflow_dispatch?.inputs?.ref;
  assert.equal(
    input?.required,
    true,
    'مُدخلةٌ اختياريّةٌ تعني مرجعاً افتراضيّاً — وهو أصلُ OPS-1.',
  );
  assert.equal(
    input?.default,
    undefined,
    'ولا قيمةَ افتراضيّةَ: القياسُ يُطلَبُ صريحاً أو لا يكونُ.',
  );
  assert.ok(
    !workflow('measure-skip-baseline.yml').includes('eba5afcf'),
    'المرجعُ الثابتُ هوَ أصلُ OPS-1: قياسٌ لكوميتٍ تاريخيٍّ يُنشَرُ كأنّهُ الحاليُّ.',
  );
});

test('ب٣ — لا `continue-on-error` ولا `|| true` في **المُنفَّذِ** من مسارِ القياسِ والنشرِ', () => {
  for (const rel of ['measure-skip-baseline.yml', 'publish-skip-baseline.yml']) {
    const doc = workflowDoc(rel);
    assert.deepEqual(
      collect(doc, 'continue-on-error'),
      [],
      `${rel}: حاجزٌ يُقاسُ ولا يَحكُمُ لا يَحرُسُ.`,
    );
    for (const script of collect(doc, 'run').map(String)) {
      for (const command of shellCommands(script)) {
        assert.ok(
          !/\|\|\s*true/.test(command),
          `${rel}: \`|| true\` يَجعلُ الفشلَ نجاحاً كاذباً في مسارٍ يُنتِجُ أثراً يُعتمَدُ عليهِ:\n${command}`,
        );
      }
    }
  }
});

test('ب٤ — `pkcs11js` يَحكُمُ ولا يُسكَتُ، وبلا `npm install --no-save` في المُنفَّذِ', () => {
  const doc = workflowDoc('measure-skip-baseline.yml');
  const step = collect(doc, 'run')
    .map(String)
    .find((s) => s.includes('pkcs11js'));
  assert.ok(step !== undefined, 'خطوةُ pkcs11js قائمةٌ.');
  assert.match(step, /npm rebuild pkcs11js/);
  assert.match(step, /require\.resolve\('pkcs11js'\)/);
  for (const forbidden of ['npm install --no-save', 'npm install pkcs11js']) {
    assert.ok(
      !step.includes(forbidden),
      `تثبيتٌ خارجَ package-lock.json يُنشئُ انزياحَ مُحيطٍ ويُخفيهِ: ${forbidden}`,
    );
  }
  // وآخرُ أمرٍ في الخطوةِ هوَ الفحصُ نفسُهُ، فرمزُ خروجِ الخطوةِ رمزُ الفحصِ لا رمزُ الإصلاحِ.
  const lines = step.trimEnd().split('\n');
  assert.match(String(lines.at(-1)), /require\.resolve\('pkcs11js'\)/);
});

test('ب٤ب — عقدُ `pkcs11js` إلزاميٌّ في `dependencies` ولا مسارَ بناءٍ خارجَ القفلِ في `ci.yml` (`OPS-1/M6` بعدَ `#509` · `WL-524`)', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.ok(
    pkg.dependencies?.pkcs11js,
    'عقدُ `#509`: `pkcs11js` تبعيّةٌ إلزاميّةٌ في `dependencies` — وإلا عادَ الغيابُ الصامتُ.',
  );
  assert.ok(
    !pkg.optionalDependencies?.pkcs11js,
    'عودتُها إلى `optionalDependencies` تُحيي التخطّي الصامتَ الذي قِيسَ في `35336883199`.',
  );
  const ci = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  for (const forbidden of [
    'npm install --no-save',
    'npm rebuild pkcs11js',
    'npm install pkcs11js',
  ]) {
    assert.ok(
      !ci.includes(forbidden),
      `مسارُ بناءٍ خارجَ القفلِ عادَ إلى ci.yml — ماتَ بقرارِ #509 (npm ci يَسقُطُ بفقدِها) وحُذِفَ في WL-524: ${forbidden}`,
    );
  }
});

test('ب٥ — `ci.yml` يَجلِبُ `origin/main` مادّةً لـ`R8` حاسماً', () => {
  const text = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(text, /git fetch --no-tags origin main:refs\/remotes\/origin\/main/);
  const fetchIndex = text.indexOf('git fetch --no-tags origin main:refs/remotes/origin/main');
  const guardIndex = text.indexOf('npm run guard:skip-baseline');
  const testIndex = text.indexOf('run: npm test');
  assert.ok(fetchIndex > -1 && guardIndex > fetchIndex, 'الجلبُ قبلَ الحاجزِ لا بعدَهُ.');
  assert.ok(
    testIndex > fetchIndex,
    'والجلبُ قبلَ `npm test` أيضاً: الحزمةُ تُشغِّلُ الحاجزَ عمليّةً منفصلةً، فبلا أساسٍ مجلوبٍ يُحاكَمُ الفرعُ بأثرٍ يَصِفُ main — وذاكَ الدورانُ نفسُهُ.',
  );
});

test('ب٦ — مرحلةُ النشرِ تُشغِّلُ الحاجزَ حاسماً والمُتحقِّقَ قبلَ أيِّ كتابةٍ', () => {
  const text = workflow('publish-skip-baseline.yml');
  const verifyIndex = text.indexOf('verify-skip-baseline-artifact.mjs');
  const guardIndex = text.indexOf('npm run guard:skip-baseline');
  const pushIndex = text.indexOf('git push origin');
  // OPS-1/RUNNER-NO-GH: استُبدِلَ `gh pr create` بنداءِ REST عبرَ `curl`
  // إلى `/pulls` — فالعثورُ على `/pulls` يُثبِتُ إنشاءَ طلبِ الدمجِ بعدَ الدفعِ.
  const prIndex = text.indexOf('/pulls');
  assert.ok(verifyIndex > -1 && guardIndex > verifyIndex, 'المُتحقِّقُ ثمَّ الحاجزُ.');
  assert.ok(pushIndex > guardIndex, 'ولا دفعَ قبلَ الحاجزِ.');
  assert.ok(prIndex > pushIndex, 'وطلبُ الدمجِ بعدَ الدفعِ — ودفعٌ بلا طلبٍ أنتجَ REPO-1.');
});

test('ب٧ — مسارُ النشرِ يُقِرُّ تشغيلةَ `pull_request` المحجوزةَ على طلبِه حاسماً (OPS-1/BOT-PR-CI · WL-318)', () => {
  // `WL-311` أرسلَ `workflow_dispatch` إلى الفرعِ؛ وقِيسَ في `WL-318` أنَّ فحصَه لا يدخلُ
  // `statusCheckRollup` للطلبِ (‏`#237` بقيَ `BLOCKED`). فالمقيسُ الآنَ: خطوةٌ تَجِدُ تشغيلةَ
  // `pull_request` على البصمةِ المدفوعةِ بعينِها وتُقِرُّها بـ`GITHUB_TOKEN`، حاسمةً.
  const doc = workflowDoc('publish-skip-baseline.yml');
  const job = doc.jobs?.publish;
  assert.equal(job?.permissions?.actions, 'write', 'الإقرارُ يَحتاجُ actions:write.');
  assert.equal(
    job?.environment,
    'publish-skip-baseline',
    'والبيئةُ باقيةٌ: لا تجاوزَ لموافقةِ المالكِ.',
  );
  /** @type {Array<{ id?: string, if?: string, run?: string, env?: Record<string, string> }>} */
  const steps = job?.steps ?? [];
  assert.equal(
    steps.findIndex((s) => s.id === 'ci-dispatch'),
    -1,
    'إرسالُ workflow_dispatch أُزيلَ: فحصُه لا تراه الحماية.',
  );
  const approveIndex = steps.findIndex((s) => s.id === 'ci-approve');
  const prIndex = steps.findIndex((s) => String(s.run ?? '').includes('/pulls'));
  assert.ok(approveIndex > -1, 'خطوةُ ci-approve قائمةٌ.');
  assert.ok(prIndex > -1 && approveIndex > prIndex, 'والإقرارُ بعدَ إنشاءِ طلبِ الدمجِ.');
  const step = steps[approveIndex];
  assert.equal(step?.if, "steps.delta.outputs.changed == 'true'");
  assert.equal(step?.env?.HEAD_SHA, '${{ steps.branch.outputs.head_sha }}');
  assert.equal(step?.env?.GH_TOKEN, '${{ secrets.GITHUB_TOKEN }}', 'بلا سرٍّ جديدٍ ولا PAT.');
  const commands = shellCommands(String(step?.run ?? '')).join('\n');
  assert.match(
    commands,
    /runs\?event=pull_request&head_sha=\$HEAD_SHA/,
    'التشغيلةُ على البصمةِ المدفوعةِ بعينِها وبحدثِ pull_request.',
  );
  assert.match(commands, /endsWith\('ci\.yml'\)/, 'وتشغيلةُ ci.yml لا غيرُها.');
  assert.match(commands, /\/runs\/\$RUN_ID\/approve/);
  assert.match(commands, /"\$HTTP_CODE" != '201'/, 'غيرُ 201 يُسقِطُ الخطوةَ.');
  assert.match(commands, /BOT_PR_APPROVE_FAILED/);
  assert.match(commands, /BOT_PR_RUN_NOT_FOUND/, 'وغيابُ التشغيلةِ يُسقِطُها.');
  assert.doesNotMatch(commands, /\|\| true/);
  const branchStep = steps.find((s) => s.id === 'branch');
  assert.match(String(branchStep?.run ?? ''), /head_sha=\$\(git rev-parse HEAD\)/);
  const secrets = workflow('publish-skip-baseline.yml').match(/secrets\.[A-Za-z_]+/g) ?? [];
  assert.deepEqual([...new Set(secrets)], ['secrets.GITHUB_TOKEN']);
  // و`ci.yml` يَجري على `pull_request` إلى `main`، ووظيفتُهُ المطلوبةُ باسمِها.
  const ci = workflowDoc('ci.yml');
  assert.ok(ci.on && 'pull_request' in ci.on, 'ci.yml يَجري على pull_request.');
  // WL-685: الاسمُ المطلوبُ صارَ اسمَ وظيفةِ الحكمِ `quality-gate` (‏تحتاجُ `validate` و`tpm-sim` معاً)، ووحدَها تحملُه.
  assert.equal(ci.jobs?.['quality-gate']?.name, 'فحص الجودة الكامل');
  assert.deepEqual(
    Object.values(ci.jobs ?? {}).filter((j) => j?.name === 'فحص الجودة الكامل').length,
    1,
  );
});

test('ب٨ — النشرُ لا يَخضرُّ حتّى يقعَ حكمُ CI الآليُّ على رأسِ طلبِه (OPS-1/BOT-PR-CI · WL-315 · WL-318)', () => {
  const doc = workflowDoc('publish-skip-baseline.yml');
  assert.deepEqual(Object.keys(doc.jobs ?? {}), ['publish', 'bot-pr-verdict']);
  const publish = doc.jobs.publish;
  assert.equal(publish.outputs?.pr_number, '${{ steps.pr.outputs.number }}');
  assert.equal(publish.outputs?.ci_run_id, '${{ steps.ci-approve.outputs.run_id }}');
  assert.equal(publish.outputs?.changed, '${{ steps.delta.outputs.changed }}');
  /** @type {Array<{ id?: string, run?: string }>} */
  const steps = publish.steps ?? [];
  const prStep = steps.find((s) => s.id === 'pr');
  assert.ok(prStep && String(prStep.run).includes('/pulls'), 'خطوةُ الطلبِ تحملُ id=pr.');
  assert.match(String(prStep.run), /GITHUB_OUTPUT, 'number=' \+ j\.number/);
  const verdict = doc.jobs['bot-pr-verdict'];
  assert.equal(verdict.needs, 'publish');
  assert.equal(verdict.if, "needs.publish.outputs.changed == 'true'");
  assert.equal(verdict.environment, undefined, 'الحكمُ لا يَكتُبُ فلا بيئةَ تَلزمُه.');
  assert.deepEqual(verdict.permissions, {
    contents: 'read',
    actions: 'read',
    checks: 'read',
    statuses: 'read',
    'pull-requests': 'read',
  });
  assert.equal(verdict.steps?.[0]?.with?.ref, 'main', 'الأداةُ من الشجرةِ الموثوقةِ.');
  const run = verdict.steps.find((/** @type {any} */ s) =>
    String(s.run ?? '').includes('verify-bot-pr-ci'),
  );
  assert.ok(run, 'خطوةُ الحكمِ قائمةٌ.');
  assert.equal(run.env?.GH_TOKEN, '${{ secrets.GITHUB_TOKEN }}');
  const commands = shellCommands(String(run.run)).join('\n');
  assert.match(commands, /--wait-run "\$CI_RUN_ID"/, 'تنتظرُ التشغيلةَ المُقَرَّةَ بعينِها.');
  assert.match(commands, /--pr "\$PR_NUMBER"/);
  assert.doesNotMatch(commands, /\|\| true|continue-on-error/, 'الحكمُ حاسمٌ.');
  assert.equal(run['continue-on-error'], undefined);
});

// شواهدُ مسجَّلةٌ من GitHub (‏قُرِئت بـ`scripts/verify-bot-pr-ci.mjs` في `WL-315` و`WL-318`).
const SHA_221 = 'b2522ae8feb0b733a4ac6fcae7546249fd8b0e5c';
const SHA_237 = '554846707758e7d8ca4cdf7b6aec543c0bf4a64e';
/** @param {Partial<import('../../scripts/verify-bot-pr-ci.mjs').RunInfo>} o */
const run = (o) => ({
  id: 1,
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  triggering_actor: BOT_ACTOR,
  check_suite_id: 10,
  head_sha: SHA_237,
  path: '.github/workflows/ci.yml',
  ...o,
});
/** @param {Partial<import('../../scripts/verify-bot-pr-ci.mjs').CheckInfo>} o */
const check = (o) => ({
  name: REQUIRED_CONTEXT,
  status: 'completed',
  conclusion: 'success',
  app: 'github-actions',
  check_suite_id: 10,
  head_sha: SHA_237,
  started_at: '2026-10-03T11:51:30Z',
  ...o,
});
/** @param {Partial<import('../../scripts/verify-bot-pr-ci.mjs').RollupInfo>} o */
const roll = (o) => ({ name: REQUIRED_CONTEXT, conclusion: 'SUCCESS', check_suite_id: 10, ...o });

test('ب٩ — حكمُ BOT-PR-CI على شواهدَ مسجَّلةٍ: `#221` و`#236` يرسبانِ، و`#237` قبلَ الإقرارِ يرسبُ (WL-318)', () => {
  // `#221`: شبحُ `pull_request` ثمَّ تشغيلةُ إعادةِ الفتحِ بيدِ إنسانٍ — الـrollup منها.
  const v221 = judgeBotPrCi({
    headSha: SHA_221,
    runs: [
      run({ id: 37085393507, conclusion: 'action_required', check_suite_id: 1, head_sha: SHA_221 }),
      run({ id: 37085458411, triggering_actor: 'soaav-svg', check_suite_id: 2, head_sha: SHA_221 }),
    ],
    checks: [check({ check_suite_id: 2, head_sha: SHA_221 })],
    rollup: [roll({ check_suite_id: 2 })],
  });
  assert.equal(
    v221.code,
    'BOT_PR_CI_NO_AUTOMATIC_RUN',
    'فحصٌ بإعادةِ فتحٍ يدويّةٍ لا يُحتسَبُ آليّاً.',
  );
  assert.deepEqual(v221.phantomRunIds, [37085393507]);

  // `#237` قبلَ الإقرارِ: فحصُ `workflow_dispatch` ناجحٌ على البصمةِ، والـrollup فارغٌ
  // (‏`null`) والطلبُ `BLOCKED` — هذا هو الإيجابُ الكاذبُ الذي أسقطَ حكمَ `WL-315`.
  const v237before = judgeBotPrCi({
    headSha: SHA_237,
    runs: [
      run({ id: 37120429484, event: 'workflow_dispatch', check_suite_id: 100547277360 }),
      run({ id: 37120430426, conclusion: 'action_required', check_suite_id: 100547280012 }),
    ],
    checks: [check({ check_suite_id: 100547277360 })],
    rollup: null,
  });
  assert.equal(v237before.ok, false);
  assert.equal(v237before.code, 'BOT_PR_ROLLUP_MISSING');
  assert.deepEqual(
    v237before.automaticRunIds,
    [],
    'تشغيلةُ workflow_dispatch ليست حكماً على الطلب.',
  );

  // `#236`: إنسانٌ (‏`xuuux-voox`) أقرَّ الشبحَ فدخلَ فحصُه الـrollup — نجاحٌ لكنْ ليس آليّاً.
  const v236 = judgeBotPrCi({
    headSha: SHA_237,
    runs: [run({ id: 37117916632, triggering_actor: 'xuuux-voox', check_suite_id: 100540456499 })],
    checks: [check({ check_suite_id: 100540456499 })],
    rollup: [roll({ check_suite_id: 100540456499 })],
  });
  assert.equal(v236.code, 'BOT_PR_CI_NO_AUTOMATIC_RUN');
});

test('ب٩ب — حكمُ BOT-PR-CI حاسمٌ على الحالاتِ الحدّيّة، وينجحُ على الإقرارِ الآليِّ (WL-318)', () => {
  const ok = {
    headSha: SHA_237,
    runs: [run({ id: 37120430426, check_suite_id: 100547280012 })],
    checks: [check({ check_suite_id: 100547280012 })],
    rollup: [roll({ check_suite_id: 100547280012 })],
  };
  const v = judgeBotPrCi(ok);
  assert.equal(v.ok, true, v.detail);
  assert.equal(v.code, 'BOT_PR_CI_OK');
  assert.deepEqual(v.automaticRunIds, [37120430426]);
  // الـrollup بلا السياقِ المطلوبِ.
  assert.equal(judgeBotPrCi({ ...ok, rollup: [] }).code, 'BOT_PR_ROLLUP_MISSING');
  assert.equal(
    judgeBotPrCi({
      ...ok,
      rollup: [roll({ name: 'تقرير البوابتين G0 و G1', check_suite_id: 100547280012 })],
    }).code,
    'BOT_PR_ROLLUP_MISSING',
  );
  // فحصٌ آليٌّ في الـrollup راسبٌ أو جارٍ.
  assert.equal(
    judgeBotPrCi({ ...ok, rollup: [roll({ conclusion: 'FAILURE', check_suite_id: 100547280012 })] })
      .code,
    'BOT_PR_CI_RUN_NOT_SUCCESS',
  );
  assert.equal(
    judgeBotPrCi({ ...ok, rollup: [roll({ conclusion: null, check_suite_id: 100547280012 })] })
      .code,
    'BOT_PR_CI_RUN_NOT_SUCCESS',
  );
  // حالةُ commit status بالاسمِ نفسِه (‏بلا مجموعةٍ) لا تُحتسَبُ آليّةً.
  assert.equal(
    judgeBotPrCi({ ...ok, rollup: [roll({ check_suite_id: null })] }).code,
    'BOT_PR_CI_NO_AUTOMATIC_RUN',
  );
  // تشغيلةٌ على بصمةٍ أخرى أو سيرِ عملٍ آخرَ لا تُحتسَب.
  assert.equal(
    judgeBotPrCi({ ...ok, runs: [run({ check_suite_id: 100547280012, head_sha: SHA_221 })] }).code,
    'BOT_PR_CI_NO_AUTOMATIC_RUN',
  );
  assert.equal(
    judgeBotPrCi({
      ...ok,
      runs: [run({ check_suite_id: 100547280012, path: '.github/workflows/other.yml' })],
    }).code,
    'BOT_PR_CI_NO_AUTOMATIC_RUN',
  );
  // أحدثُ فحصٍ بالاسمِ ملغىً ⇒ الحمايةُ تقرأُ الأحدثَ.
  assert.equal(
    judgeBotPrCi({
      ...ok,
      checks: [
        check({ check_suite_id: 100547280012 }),
        check({ check_suite_id: 11, conclusion: 'cancelled', started_at: '2026-10-03T12:30:00Z' }),
      ],
    }).code,
    'BOT_PR_CHECK_SUPERSEDED',
  );
  assert.equal(
    judgeBotPrCi({ headSha: 'abc', runs: [], checks: [], rollup: null }).code,
    'BOT_PR_CI_BAD_SHA',
  );
});

test('ب٣ب — مُعِينُ استخراجِ الأوامرِ مقيسٌ: يُسقِطُ الجسدَ ولا يُسقِطُ أمراً', () => {
  const script = [
    'set -euo pipefail',
    "BODY=\"$(cat <<'EOF'",
    'أُزيلَ `|| true` فصارَ الفشلُ صريحاً',
    'EOF',
    ')"',
    'npm run guard:skip-baseline',
  ].join('\n');
  const commands = shellCommands(script);
  assert.ok(commands.includes('npm run guard:skip-baseline'), 'الأمرُ بعدَ الجسدِ باقٍ.');
  assert.ok(!commands.some((c) => c.includes('أُزيلَ')), 'وجسدُ الـheredoc خارجٌ.');
  assert.ok(
    shellCommands('npm rebuild pkcs11js || true').some((c) => c.includes('|| true')),
    'ولا يُسقِطُ أمراً فيهِ الشرطُ فعلاً — وإلا كانَ الاستثناءُ ثُقباً.',
  );
});

// ═══ اختباراتُ سكربتِ تحديثِ خططِ المراجعةِ بالكوميتِ المقيسِ (S1…S6) ═══

/**
 * @param {string} commit @param {string} measuredOn @param {string} plan
 * @param {string} [command]
 * @param {Partial<Record<string, unknown>>} [extra] تجاوزاتٌ فوقَ القيمِ الافتراضيّةِ
 * للمُدخلةِ (أرقامُ الأثرِ وأسبابُهُ) في اختباراتِ فقرةِ الأرقامِ.
 */
function makeArtifact(
  commit,
  measuredOn,
  plan,
  command = 'env -u DATABASE_URL npm test',
  extra = {},
) {
  return JSON.stringify(
    {
      generatedBy: 'test',
      measurements: [
        {
          engagement: 'M11.06',
          plan,
          command,
          commit,
          measuredOn,
          testFileCount: 222,
          tests: 2130,
          pass: 2130,
          fail: 0,
          skipped: 126,
          skipLines: 128,
          topLevelSkipPoints: 121,
          attributedToDatabaseUrl: 92,
          otherReasons: [],
          ...extra,
        },
      ],
    },
    null,
    2,
  );
}

/** @param {string} measuredCommit @param {string} date @param {string} [command] */
function makePlan(measuredCommit, date, command = 'env -u DATABASE_URL npm test') {
  return [
    '# خطّةُ جولةٍ',
    '',
    `- **الكوميتُ المُراجَعُ:** \`734397dc\``,
    '',
    `> **والأمرُ الذي يُنتِجُ هذهِ الأرقامَ نصّاً:** \`${command}\` · **والكوميتُ المقيسُ:** \`${measuredCommit}\` · **والتاريخُ:** ${date}.`,
  ].join('\n');
}

/** @param {string} artifactPath @param {string} root */
function runSync(artifactPath, root) {
  try {
    execFileSync('node', ['scripts/sync-plan-commits.mjs', artifactPath, root], {
      encoding: 'utf8',
    });
    return { exit: 0, stdout: '', stderr: '' };
  } catch (e) {
    const err = /** @type {{ status?: number; stdout?: string; stderr?: string }} */ (e);
    return { exit: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

test('م١ — S1: خطّةٌ غيرُ موجودةٍ ⇒ فشلٌ مغلقٌ', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s1-')));
  const artifact = makeArtifact('88707820', '2026-09-22', 'docs/external-review/missing-plan.md');
  writeFileSync(path.join(dir, 'skip-baseline.json'), artifact);
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S1/PLAN_MISSING'), 'يسمّي السبب.');
});

test('م٢ — S2: لا يوجدُ سطرُ «الكوميتُ المقيسُ» ⇒ فشلٌ مغلقٌ', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s2-')));
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md'),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), '# خطّةٌ بلا كوميتٍ مقيسٍ\n');
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S2/NO_MEASURED_LINE'), 'يسمّي السبب.');
});

test('م٣ — S3: السطرُ لا يحوي الأمرَ المقيس ⇒ فشلٌ مغلقٌ', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s3-')));
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact(
      '88707820',
      '2026-09-22',
      'docs/external-review/plan.md',
      'env -u DATABASE_URL npm test',
    ),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(
    path.join(dir, 'docs/external-review/plan.md'),
    '# خطّةٌ\n\n> **والكوميتُ المقيسُ:** `eba5afcf` · **والتاريخُ:** 2026-09-22.\n',
  );
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S3/COMMAND_MISSING'), 'يسمّي السبب.');
});

test('م٤ — S4: لا يُمَسُّ سطرُ «الكوميتُ المُراجَعُ»', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s4-')));
  const plan = makePlan('eba5afcf', '2026-09-22');
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md'),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), plan);
  runSync(path.join(dir, 'skip-baseline.json'), dir);
  const after = readFileSync(path.join(dir, 'docs/external-review/plan.md'), 'utf8');
  assert.ok(after.includes('734397dc'), 'الكوميتُ المُراجَعُ لم يُمَسَّ.');
  assert.ok(after.includes('88707820'), 'والكوميتُ المقيسُ تَحَدَّثَ.');
});

test('م٥ — السطرُ الأخيرُ هو الذي يُحدَّثُ (سجلُّ قياساتٍ متعدِّد)', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s5-')));
  const plan = [
    '# خطّةٌ',
    '',
    '- **الكوميتُ المُراجَعُ:** `734397dc`',
    '',
    '> **والأمرُ الذي يُنتِجُ هذهِ الأرقامَ نصّاً:** `env -u DATABASE_URL npm test` · **والكوميتُ المقيسُ:** `91307a78` · **والتاريخُ:** 2026-09-21.',
    '',
    '> **والأمرُ الذي يُنتِجُ هذهِ الأرقامَ نصّاً:** `env -u DATABASE_URL npm test` · **والكوميتُ المقيسُ:** `eba5afcf` · **والتاريخُ:** 2026-09-22.',
  ].join('\n');
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md'),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), plan);
  runSync(path.join(dir, 'skip-baseline.json'), dir);
  const after = readFileSync(path.join(dir, 'docs/external-review/plan.md'), 'utf8');
  assert.ok(after.includes('91307a78'), 'السطرُ القديمُ لم يُمَسَّ.');
  assert.ok(after.includes('88707820'), 'والأحدثُ تَحَدَّثَ.');
  assert.ok(!after.includes('eba5afcf'), 'والقديمُ استُبدِلَ في السطرِ الأخيرِ.');
});

test('م٦ — S6: طفرةٌ — حذفُ خانةِ «الكوميتُ المقيسُ» يُسقِطُ السكربت', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s6-')));
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md'),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), '# خطّةٌ بلا كوميتٍ مقيسٍ\n');
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'طفرٌ تُسقِطُ السكربتَ.');
});
// ═══ اختباراتُ توليدِ فقرةِ الأرقامِ من الأثرِ (S7…S9) ═══

/** علامةُ فقرةِ الأرقامِ كما في الخططِ الحقيقيّةِ. */
const NUMBERS_MARK = 'ملاحظةُ بيئةٍ مُقاسةٌ لا مُقدَّرةٌ';

/**
 * خطّةٌ قصيرةٌ بسطرِ الكوميتِ المقيسِ **وفقرةِ أرقامٍ قديمةٍ**: الرقمُ المعلنُ فيها
 * لا يطابقُ الأثرَ — وهذا عينُ ما يُسقِطُ الحاجزَ `R4/DRIFT` كلَّ دورةِ قياسٍ.
 * @param {string} measuredCommit
 */
function makePlanWithNumbers(measuredCommit) {
  return [
    '# خطّةٌ',
    '',
    '- **الكوميتُ المُراجَعُ:** `734397dc`',
    '',
    `> **والأمرُ الذي يُنتِجُ هذهِ الأرقامَ نصّاً:** \`env -u DATABASE_URL npm test\` · **والكوميتُ المقيسُ:** \`${measuredCommit}\` · **والتاريخُ:** 2026-09-22.`,
    '',
    `> **${NUMBERS_MARK} (\u200fمُصحَّحةٌ في \`WL-232\` بالنتيجةِ \`R5-A-06\`):** بلا \`DATABASE_URL\` تتخطّى الحزمةُ ٩٠ اختباراً **بسببِ غيابِ القاعدةِ وحدَه**. وعدّادُ التخطّي الختاميُّ **١٢٠** لأنَّ بقيّتَهُ أسبابٌ أُخرى مُسمّاةٌ (\u200f٣٦ لغيابِ \`swtpm/XUUX_TPM_SIM\`)، وأسطرُ \`# SKIP\` كافّةً **١٢٦**، ونقاطُ التخطّي في المستوى الأعلى **١١٩**. **وهذهِ ثلاثةُ مقاييسَ مختلفةٍ لا رقمٌ واحدٌ** — فالعضوُ يُصرِّحُ بأيِّها قاسَ ولا يَخلِطُها.`,
  ].join('\n');
}

test('م٧ — S7: فقرةُ الأرقامِ تُوَلَّدُ من الأثرِ لا تُنسخُ يدًا', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s7-')));
  const others = [{ reason: 'swtpm/XUUX_TPM_SIM unavailable', count: 36 }];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), makePlanWithNumbers('eba5afcf'));
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 0, `التوليدُ لا يفشلُ: ${r.stderr}`);
  const after = readFileSync(path.join(dir, 'docs/external-review/plan.md'), 'utf8');
  assert.ok(after.includes('تتخطّى الحزمةُ ٩٢ اختباراً'), 'المنسوبُ للقاعدةِ من الأثرِ.');
  assert.ok(after.includes('الختاميُّ **١٢٦**'), 'والعدّادُ الختاميُّ من الأثرِ.');
  assert.ok(after.includes('كافّةً **١٢٨**'), 'وأسطرُ التخطّي من الأثرِ.');
  assert.ok(after.includes('الأعلى **١٢١**'), 'والنقاطُ العليا من الأثرِ.');
  assert.ok(after.includes('٣٦ لغيابِ `swtpm/XUUX_TPM_SIM`'), 'وتفصيلُ الأسبابِ من الأثرِ.');
  assert.ok(!after.includes('٩٠ اختباراً'), 'والرقمُ القديمُ زالَ.');
  assert.ok(after.includes('88707820'), 'وسطرُ الكوميتِ تَحَدَّثَ أيضًا.');
});

test('م٨ — S8: سببٌ لا يعرفهُ القالبُ يُسقِطُ السكربتَ لا يُبتلَعُ', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s8-')));
  const others = [{ reason: 'سببٌ جديدٌ تمامًا لا يعرفهُ القالبُ', count: 36 }];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), makePlanWithNumbers('eba5afcf'));
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S8/UNKNOWN_REASON'), 'يسمّي السببَ والسببَ المجهولَ.');
});

test('م٩ — S9: تفصيلٌ لا يُسوّي الأسطرَ الباقيةَ يُسقِطُ السكربتَ لا يكتبُ فقرةً كاذبةً', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s9-')));
  // المجموعُ ٣٠ لا ٣٦ = ١٢٨ − ٩٢: حسابٌ لا يسوّي.
  const others = [{ reason: 'swtpm/XUUX_TPM_SIM unavailable', count: 30 }];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), makePlanWithNumbers('eba5afcf'));
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S9/ACCOUNTING'), 'يسمّي الخللَ الحسابيَّ.');
});

test('م١٠ — S7: فقرتا أرقامٍ في خطّةٍ واحدةٍ غموضٌ يُغلقُ السكربتَ', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s7b-')));
  const others = [{ reason: 'swtpm/XUUX_TPM_SIM unavailable', count: 36 }];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  const plan = makePlanWithNumbers('eba5afcf') + '\n' + makePlanWithNumbers('eba5afcf');
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), plan);
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ.');
  assert.ok(r.stderr.includes('S7/AMBIGUOUS'), 'يسمّي الغموضَ.');
});

test('م١١ — S7: سببانِ يطابقُ كلٌّ منهما بندَ قالبٍ لا يُسقِطُ أحدهما الآخر (انحدارُ WL-490)', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s11-')));
  // عينُ الحادثةِ الحيّةِ في دورةِ نشرِ 39346878: سببٌ عامٌّ (swtpm/XUUX_TPM_SIM
  // unavailable) وسببٌ أخصُّ (يتطلّبُ XUUX_TPM_SIM=1 معَ swtpm وtpm2-tools) —
  // كلاهما كانَ يطابقُ بندَ /swtpm|XUUX_TPM_SIM/ فأخذَ find() الأولَ وأسقطَ
  // الثاني من الفقرةِ المولَّدةِ فصارَ مجموعُها 344 وأسطرُ الأثرِ 347.
  const others = [
    { reason: 'swtpm/XUUX_TPM_SIM unavailable', count: 33 },
    {
      reason: 'يتطلّبُ XUUX_TPM_SIM=1 معَ swtpm وtpm2-tools (scripts/tpm-sim-ci.sh)',
      count: 3,
    },
  ];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
      skipLines: 128,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), makePlanWithNumbers('eba5afcf'));
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 0, `التوليدُ لا يفشلُ: ${r.stderr}`);
  const after = readFileSync(path.join(dir, 'docs/external-review/plan.md'), 'utf8');
  assert.ok(after.includes('٣٣ لغيابِ `swtpm/XUUX_TPM_SIM`'), 'السببُ العامُّ مذكورٌ بعدِّهِ.');
  assert.ok(
    after.includes('٣ لاختباراتِ محاكيِ TPM بخطوةِ CI المخصّصةِ (`tpm2-tools`)'),
    'والسببُ الأخصُّ لم يُسقَطْ من الفقرةِ — عينُ انحدارِ WL-490.',
  );
});

test('م١٢ — S9: حسابُ الفقرةِ المولَّدةِ نفسُها مقفولٌ — سببٌ يطابقُ بندينِ يُسقِطُ لا يُكتَبُ مرّتين', () => {
  const dir = registerTmpRoot(mkdtempSync(path.join(os.tmpdir(), 'sync-s12-')));
  // السببُ يطابقُ بندَي «العزل الحقيقي» و«SMTP» معاً — فلو جُمِعا مرّتينِ لصارَ
  // مجموعُ الفقرةِ ٧٢ والباقيَ ٣٦. حسابُ الأثرِ (S9 على المدخلاتِ) يمرُّ، فلا
  // يكشفُهُ إلّا إقفالُ الحسابِ على النصِّ المولَّدِ نفسِهِ.
  const others = [{ reason: 'العزل الحقيقي وبياناتُ اعتمادِ SMTP غائبان', count: 36 }];
  writeFileSync(
    path.join(dir, 'skip-baseline.json'),
    makeArtifact('88707820', '2026-09-22', 'docs/external-review/plan.md', undefined, {
      otherReasons: others,
    }),
  );
  mkdirSync(path.join(dir, 'docs/external-review'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/external-review/plan.md'), makePlanWithNumbers('eba5afcf'));
  const r = runSync(path.join(dir, 'skip-baseline.json'), dir);
  assert.equal(r.exit, 1, 'فشلٌ مغلقٌ — لا فقرةَ كاذبةً.');
  assert.ok(r.stderr.includes('S9/RENDER_ACCOUNTING'), 'يسمّي خللَ حسابِ الفقرةِ المولَّدةِ.');
});
