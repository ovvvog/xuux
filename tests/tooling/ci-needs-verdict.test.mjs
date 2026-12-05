// WL-685 (‏قرارُ المالكِ م10 = أ): خطوةُ محاكي TPM صارت وظيفةً متوازيةً (‏`tpm-sim`)، والفحصُ المطلوبُ
// «فحص الجودة الكامل» صارَ وظيفةَ حكمٍ (‏`quality-gate`) تحتاجُ الوظائفَ كلَّها. يُقاسُ هنا:
//   (أ) الحكمُ سلوكاً: `success` وحدَه يمرّ، و`failure`/`cancelled`/`skipped`/الغيابُ/الافتراقُ كلُّها سقوط —
//       بتشغيلِ السكربتِ الفعليِّ عمليّةً منفصلةً كما يُشغَّلُ في CI، لا الدالّةِ وحدَها.
//   (ب) البنيةُ محلَّلةً: الاسمُ المطلوبُ على وظيفةٍ واحدةٍ هي الحكم، و`needs` = كلُّ وظيفةٍ سواها وسوى
//       `gate-report`، و`if: always()` فلا تُتخطّى، والسقفُ لم يُرفَع، وخطوةُ المحاكي في `tpm-sim` وحدَها
//       بلا `if:`، وشرطُ pidfd (‏`LIVE-47`) في الوظيفتين بنصٍّ واحد.
// **حدٌّ معلَن:** لا يُثبتُ هذا الاختبارُ كيفَ تقرأُ حمايةُ GitHub الفحص؛ ذاك يُقاسُ على تشغيلةِ الطلبِ نفسِه.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { judgeNeeds } from '../../scripts/ci-needs-verdict.mjs';
import { REQUIRED_CONTEXT } from '../../scripts/verify-bot-pr-ci.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(repoRoot, 'scripts', 'ci-needs-verdict.mjs');
/** @type {{ jobs: Record<string, any> }} */
const ci = parse(readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'));
const EXPECTED = ['validate', 'tpm-sim'];

/**
 * @param {Record<string, string | null>} results
 */
const needsOf = (results) =>
  Object.fromEntries(
    Object.entries(results).map(([k, r]) => [
      k,
      r === null ? { outputs: {} } : { result: r, outputs: {} },
    ]),
  );

/**
 * @param {string | undefined} needsJson
 * @param {string | undefined} expected
 */
const runScript = (needsJson, expected = EXPECTED.join(' ')) => {
  /** @type {NodeJS.ProcessEnv} */
  const env = { PATH: process.env.PATH };
  if (needsJson !== undefined) env.NEEDS_JSON = needsJson;
  if (expected !== undefined) env.EXPECTED_JOBS = expected;
  return spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
};

test('WL-685/أ١ — كلُّها success ⇒ 0', () => {
  const r = runScript(JSON.stringify(needsOf({ validate: 'success', 'tpm-sim': 'success' })));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /CI_NEEDS_ALL_SUCCESS/);
});

for (const bad of ['failure', 'cancelled', 'skipped', 'neutral', 'SUCCESS', '']) {
  for (const job of EXPECTED) {
    test(`WL-685/أ٢ — ${job} = «${bad}» ⇒ سقوط (1)`, () => {
      const results = { validate: 'success', 'tpm-sim': 'success', [job]: bad };
      const r = runScript(JSON.stringify(needsOf(results)));
      assert.equal(r.status, 1, `«${bad}» في ${job} لا يمرّ: ${r.stdout}`);
      assert.match(r.stderr, /CI_NEEDS_NOT_ALL_SUCCESS/);
    });
  }
}

test('WL-685/أ٣ — وظيفةٌ متوقَّعةٌ غائبةٌ عن needs، أو بلا result ⇒ سقوط', () => {
  assert.equal(runScript(JSON.stringify(needsOf({ validate: 'success' }))).status, 1);
  assert.equal(
    runScript(JSON.stringify(needsOf({ validate: 'success', 'tpm-sim': null }))).status,
    1,
  );
  assert.equal(
    runScript(JSON.stringify({ validate: { result: 'success' }, 'tpm-sim': { result: 7 } })).status,
    1,
  );
});

test('WL-685/أ٤ — وظيفةٌ في needs غيرُ متوقَّعةٍ ⇒ سقوط (‏القائمتان لا تفترقان)', () => {
  const r = runScript(
    JSON.stringify(needsOf({ validate: 'success', 'tpm-sim': 'success', extra: 'success' })),
  );
  assert.equal(r.status, 1);
  assert.match(r.stdout, /extra/);
});

test('WL-685/أ٥ — مُدخَلٌ غائبٌ أو فاسدٌ أو قائمةٌ فارغة ⇒ 2 (‏عجزٌ لا نجاح)', () => {
  assert.equal(runScript(undefined).status, 2);
  assert.equal(runScript('').status, 2);
  assert.equal(runScript('{not json').status, 2);
  assert.equal(runScript('[]').status, 2);
  assert.equal(runScript('null').status, 2);
  assert.equal(
    runScript(JSON.stringify(needsOf({ validate: 'success', 'tpm-sim': 'success' })), '').status,
    2,
  );
  // و`{}` معَ قائمةٍ متوقَّعةٍ: كلُّها غائبةٌ ⇒ سقوط.
  assert.equal(runScript('{}').status, 1);
});

test('WL-685/أ٦ — الدالّةُ الخالصةُ توافقُ السكربت', () => {
  assert.equal(
    judgeNeeds(needsOf({ validate: 'success', 'tpm-sim': 'success' }), EXPECTED).ok,
    true,
  );
  assert.equal(
    judgeNeeds(needsOf({ validate: 'success', 'tpm-sim': 'skipped' }), EXPECTED).ok,
    false,
  );
  assert.equal(
    judgeNeeds(needsOf({ validate: 'cancelled', 'tpm-sim': 'success' }), EXPECTED).ok,
    false,
  );
  assert.equal(judgeNeeds(needsOf({ validate: 'success', 'tpm-sim': 'success' }), []).ok, false);
});

test('WL-685/ب١ — الاسمُ المطلوبُ على وظيفةِ الحكمِ وحدَها', () => {
  const holders = Object.entries(ci.jobs).filter(([, j]) => j.name === REQUIRED_CONTEXT);
  assert.deepEqual(
    holders.map(([k]) => k),
    ['quality-gate'],
    `«${REQUIRED_CONTEXT}» اسمُ وظيفةٍ واحدةٍ هي quality-gate — اسمٌ مكرَّرٌ يجعلُ الحمايةَ تقرأُ أحدَهما اعتباطاً.`,
  );
  for (const [k, j] of Object.entries(ci.jobs)) {
    assert.equal(typeof j.name, 'string', `الوظيفةُ ${k} مُسمّاة`);
    assert.ok(!('strategy' in j), `لا مصفوفةَ في ${k}: المصفوفةُ تُغيِّرُ اسمَ الفحص`);
  }
});

test('WL-685/ب٢ — quality-gate تحتاجُ كلَّ وظيفةٍ سواها وسوى gate-report، ولا تُتخطّى', () => {
  const gate = ci.jobs['quality-gate'];
  const others = Object.keys(ci.jobs).filter((k) => k !== 'quality-gate' && k !== 'gate-report');
  assert.deepEqual([...gate.needs].sort(), [...others].sort());
  assert.equal(
    gate.if,
    'always()',
    'بلا always() تُتخطّى الوظيفةُ إن سقطَت حاجتُها — والمتخطّاةُ تُقرأُ نجاحاً',
  );
  assert.ok(!JSON.stringify(ci).includes('continue-on-error'), 'لا continue-on-error في أيِّ موضع');
  const verdict = gate.steps.find((/** @type {any} */ s) =>
    String(s.run ?? '').includes('ci-needs-verdict.mjs'),
  );
  assert.ok(verdict, 'خطوةُ الحكمِ قائمة');
  assert.equal(verdict.run, 'node scripts/ci-needs-verdict.mjs');
  assert.equal(verdict.env.NEEDS_JSON, '${{ toJSON(needs) }}');
  assert.deepEqual(String(verdict.env.EXPECTED_JOBS).split(/\s+/).sort(), [...gate.needs].sort());
  for (const s of gate.steps) assert.ok(!('if' in s), 'لا شرطَ على خطواتِ الحكم');
  assert.deepEqual(ci.jobs['gate-report'].needs, ['quality-gate']);
  assert.equal(ci.jobs['gate-report'].if, 'always()');
});

test('WL-685/ب٣ — المحاكي في tpm-sim وحدَها، بلا شرطٍ، والسقفُ 60 لم يُرفَع', () => {
  const withSim = Object.entries(ci.jobs)
    .filter(([, j]) =>
      j.steps.some((/** @type {any} */ s) => s.run === 'bash scripts/tpm-sim-ci.sh'),
    )
    .map(([k]) => k);
  assert.deepEqual(withSim, ['tpm-sim'], 'خطوةُ المحاكي مرّةً واحدةً وفي tpm-sim');
  const job = ci.jobs['tpm-sim'];
  assert.ok(!('if' in job), 'لا شرطَ على الوظيفة');
  assert.ok(!('needs' in job), 'تجري متوازيةً لا بعدَ validate');
  const sim = job.steps.find((/** @type {any} */ s) => s.id === 'tpmsim');
  assert.equal(sim.run, 'bash scripts/tpm-sim-ci.sh');
  assert.ok(!('if' in sim));
  const upload = job.steps.find((/** @type {any} */ s) => s.with?.name === 'tpm-sim-tap');
  assert.ok(
    upload && job.steps.indexOf(upload) > job.steps.indexOf(sim),
    'رفعُ الأثرِ بعدَ الخطوة',
  );
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.equal(
    job.steps.find((/** @type {any} */ s) => s.uses === 'actions/checkout@v4').with['fetch-depth'],
    0,
  );
  const runs = job.steps.map((/** @type {any} */ s) => s.run);
  assert.ok(runs.indexOf('npm ci') > -1 && runs.indexOf('npm run build') > runs.indexOf('npm ci'));
  assert.ok(runs.indexOf('npm run build') < job.steps.indexOf(sim));
  for (const [k, j] of Object.entries(ci.jobs)) {
    if ('timeout-minutes' in j) assert.ok(j['timeout-minutes'] <= 60, `سقفُ ${k} فوقَ 60`);
  }
  assert.equal(ci.jobs.validate['timeout-minutes'], 60);
  assert.equal(job['timeout-minutes'], 60);
});

test('WL-685/ب٤ — شرطُ pidfd البيئيُّ (LIVE-47) في الوظيفتين بنصٍّ واحد', () => {
  /** @param {string} k */
  const pidfd = (k) =>
    ci.jobs[k].steps.find((/** @type {any} */ s) =>
      String(s.name ?? '').startsWith('التحقّق من قناة pidfd'),
    );
  const a = pidfd('validate');
  const b = pidfd('tpm-sim');
  assert.ok(a && b);
  assert.equal(b.run, a.run);
  assert.ok(
    ci.jobs['tpm-sim'].steps.indexOf(b) <
      ci.jobs['tpm-sim'].steps.findIndex((/** @type {any} */ s) => s.id === 'tpmsim'),
  );
});
