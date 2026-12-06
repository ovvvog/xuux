// اختبارُ منفِّذِ تمرينِ الاستجابةِ للحوادث — `WL-687` (‏`WL-673/T2`، الفجوةُ ف5).
//
// المنفِّذُ يُنادى **عمليّةً ابنةً حقيقيّةً** (‏`node scripts/incident-drill.mjs`) والمَدخلُ القياسيُّ مُغلَق،
// ويُقرأ رمزُ خروجِه كما يقرؤه المسارُ الآليّ، ثم يُقرأ **السجلُّ الدائمُ والدفترُ والتقريرُ من القرص** —
// فرمزُ الخروجِ وحدَه لا يُثبتُ أنّ الإبلاغَ قُيِّدَ غيرَ مُسلَّمٍ ولا أنّ السلسلةَ مشت حلقةً حلقة.
//
// وكلُّ عقدٍ مُعدَّلٍ يُكتَبُ في نسخةٍ مؤقّتةٍ من `config/`؛ ولا يُكتَبُ شيءٌ في `config/` الحقيقيّ. والأسماءُ
// في صفِّ «المناوبُ المسمّى» داخلَ النسخةِ المؤقّتةِ تقولُ بنصِّها إنها ليست أشخاصاً.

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const DRILL_SCRIPT = path.join(ROOT, 'scripts/incident-drill.mjs');
const CONFIG_DIR = path.join(ROOT, 'config');

const incidentPolicy = YAML.parse(
  fs.readFileSync(path.join(CONFIG_DIR, 'incident-response.yaml'), 'utf8'),
);
const drillContract = YAML.parse(
  fs.readFileSync(path.join(CONFIG_DIR, 'incident-drill.yaml'), 'utf8'),
);

/** @returns {string} */
function makeRoot() {
  return registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'incident-drill-')));
}

/**
 * نسخةٌ مؤقّتةٌ من `config/` يُعدَّلُ فيها ملفٌّ واحدٌ أو أكثر.
 *
 * @param {Record<string, (doc: any) => any>} edits اسمُ الملفّ ⇒ دالّةُ تعديل (‏`null` تحذفُه)
 * @returns {string}
 */
function makeConfig(edits) {
  const dir = path.join(makeRoot(), 'config');
  fs.cpSync(CONFIG_DIR, dir, { recursive: true });
  for (const [name, edit] of Object.entries(edits)) {
    const file = path.join(dir, name);
    const next = edit(YAML.parse(fs.readFileSync(file, 'utf8')));
    if (next === null) fs.rmSync(file);
    else fs.writeFileSync(file, YAML.stringify(next), 'utf8');
  }
  return dir;
}

/** @param {any} doc */
function staffWithFixtures(doc) {
  for (const entry of doc.staffing.onCall) {
    entry.person = `test-fixture:not-a-person:${String(entry.contact).replace('contact:', '')}`;
  }
  return doc;
}

/**
 * @param {string[]} args
 * @returns {{ status: number | null, report: Record<string, any>, stderr: string, stdout: string }}
 */
function runDrill(args) {
  const outcome = spawnSync(process.execPath, [DRILL_SCRIPT, ...args], {
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /** @type {Record<string, any>} */
  let report;
  try {
    report = JSON.parse(String(outcome.stdout ?? ''));
  } catch {
    report = {};
  }
  return {
    status: outcome.status,
    report,
    stderr: String(outcome.stderr ?? ''),
    stdout: String(outcome.stdout ?? ''),
  };
}

/**
 * @param {string} root
 * @returns {Array<Record<string, any>>}
 */
function readLedger(root) {
  const file = path.join(root, '.state/incident-drill/ledger.jsonl');
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/**
 * @param {string} root
 * @returns {Record<string, any>}
 */
function firstLedgerEvent(root) {
  const [event] = readLedger(root);
  assert.ok(event !== undefined, 'الدفترُ فارغ');
  return event;
}

/**
 * @param {string} file
 * @returns {Array<Record<string, any>>}
 */
function readEvents(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

test('بالعقدِ الحقيقيِّ: الآلةُ تمشي كاملةً والمناوبون غيرُ مسمَّين ⇒ 78 incident:precondition-missing', () => {
  const root = makeRoot();
  const { status, report } = runDrill(['--root', root, '--json']);
  assert.equal(status, 78);
  assert.equal(report.verdict, 'incident:precondition-missing');
  assert.deepEqual(report.failures, [], 'السلسلةُ نفسُها لم تُخفِق');
  assert.equal(report.production, false);
  assert.equal(report.kind, 'local-drill');
  // لا يُختلَقُ مناوب: الأدوارُ بلا شخصٍ تُسمّى في التقرير.
  assert.deepEqual(
    [...report.staffing.unstaffed].sort(),
    drillContract.staffing.onCall.map((/** @type {any} */ entry) => entry.contact).sort(),
  );
});

test('كلُّ قاعدةٍ مُعلَنةٍ يُشعِلُها سيناريو، وكلُّ سيناريو يمشي تنبيه ⇒ حادثة ⇒ إبلاغ ⇒ إقرار ⇒ تصعيد ⇒ مراجعة ⇒ إغلاق', () => {
  const root = makeRoot();
  const { report } = runDrill(['--root', root, '--json']);
  const declared = incidentPolicy.rules.map((/** @type {any} */ rule) => rule.id).sort();
  const raised = report.scenarios.flatMap((/** @type {any} */ scenario) => scenario.raised).sort();
  assert.deepEqual(raised, declared);
  assert.equal(report.alerts, declared.length);
  assert.deepEqual(
    report.scenarios.map((/** @type {any} */ scenario) => scenario.id),
    drillContract.scenarios.map((/** @type {any} */ scenario) => scenario.id),
  );
  for (const scenario of report.scenarios) {
    const expected = drillContract.scenarios.find(
      (/** @type {any} */ entry) => entry.id === scenario.id,
    );
    assert.deepEqual([...scenario.raised].sort(), [...expected.expectRules].sort(), scenario.id);
    const kinds = scenario.steps.map((/** @type {string} */ step) => step.split(':')[0]);
    assert.deepEqual(
      kinds,
      ['alert', 'incident', 'notify', 'ack', 'escalate', 'review', 'resolve'],
      scenario.id,
    );
    // المستجيبُ مناوبُ النوبةِ المُعلَنة، والمُراجِعُ غيرُه.
    const shift = incidentPolicy.rotation.shifts.find(
      (/** @type {any} */ entry) => entry.id === scenario.shift,
    );
    assert.equal(scenario.responder, shift.responder, scenario.id);
    assert.notEqual(scenario.reviewer, scenario.responder, scenario.id);
  }
});

test('الإبلاغُ مُقيَّدٌ على القرصِ غيرَ مُسلَّمٍ ولا قناةَ خارجيّةَ ولا نداءَ لمُرسِل', () => {
  const root = makeRoot();
  const { report } = runDrill(['--root', root, '--json']);
  assert.deepEqual(report.notifications, {
    recorded: report.alerts,
    delivered: 0,
    senderCalls: 0,
    externalChannel: 'none',
  });
  const events = readEvents(report.eventLog);
  const notified = events.filter(
    (entry) => entry.type === incidentPolicy.audit.notificationDeliveredEvent,
  );
  assert.equal(notified.length, report.alerts);
  for (const entry of notified) {
    assert.equal(entry.data.delivered, false);
    assert.equal(entry.data.status, 0);
  }
  // والسجلُّ يحملُ الحلقاتِ كلَّها والرفوضَ المقيسة.
  const types = new Set(events.map((entry) => entry.type));
  for (const key of [
    'alertRaisedEvent',
    'alertAcknowledgedEvent',
    'alertEscalatedEvent',
    'reviewPublishedEvent',
    'alertResolvedEvent',
    'refusedEvent',
  ]) {
    const type = incidentPolicy.audit[key];
    if (type !== undefined) assert.ok(types.has(type), `السجلُّ بلا «${type}»`);
  }
});

test('الأثرُ يُكتَبُ كما يكتبُه النظراء: دفترٌ بتاريخٍ صالحٍ وآخرُ تمرينٍ وتقريرٌ — كلُّه production: false', () => {
  const root = makeRoot();
  const { report } = runDrill(['--root', root, '--json']);
  const ledger = readLedger(root);
  assert.equal(ledger.length, 1);
  const event = firstLedgerEvent(root);
  assert.equal(event.type, drillContract.ledger.completedEvent);
  assert.equal(event.type, 'incident.drill.completed');
  assert.equal(event.production, false);
  assert.equal(event.kind, 'local-drill');
  assert.equal(new Date(event.isoDate).getTime(), event.at);
  assert.equal(event.detail.verdict, report.verdict);
  assert.equal(event.detail.exitCode, 78);
  assert.equal(event.detail.notifications.externalChannel, 'none');
  const last = JSON.parse(
    fs.readFileSync(path.join(root, '.state/incident-drill/last-drill.json'), 'utf8'),
  );
  assert.equal(last.verdict, report.verdict);
  assert.equal(last.production, false);
  const onDisk = JSON.parse(fs.readFileSync(path.join(report.runDir, 'report.json'), 'utf8'));
  assert.equal(onDisk.verdict, report.verdict);
  assert.ok(report.runDir.startsWith(path.join(root, '.state/incident-drill/runs')));
});

test('بمناوبين مسمَّين (‏تثبيتاتُ اختبارٍ لا أشخاص) والسلسلةُ كاملة ⇒ 0 incident:drilled', () => {
  const root = makeRoot();
  const config = makeConfig({ 'incident-drill.yaml': staffWithFixtures });
  const { status, report } = runDrill(['--root', root, '--config', config, '--json']);
  assert.equal(status, 0);
  assert.equal(report.verdict, 'incident:drilled');
  assert.deepEqual(report.staffing.unstaffed, []);
  assert.deepEqual(report.failures, []);
  assert.equal(firstLedgerEvent(root).detail.exitCode, 0);
});

test('سيناريو عطبُه لا يُشعِلُ قواعدَه ⇒ 79 incident:failed ولو كان المناوبون غيرَ مسمَّين', () => {
  const root = makeRoot();
  const config = makeConfig({
    'incident-drill.yaml': (doc) => {
      doc.scenarios.find((/** @type {any} */ s) => s.fault === 'slow').fault = 'silence';
      return doc;
    },
  });
  const { status, report } = runDrill(['--root', root, '--config', config, '--json']);
  assert.equal(status, 79);
  assert.equal(report.verdict, 'incident:failed');
  assert.ok(report.failures.some((/** @type {any} */ f) => f.step === 'alert'));
  assert.equal(firstLedgerEvent(root).detail.exitCode, 79);
});

test('مراجعةٌ لا تبلغُ حدَّ الطولِ المُعلَنِ في incident-response.yaml ⇒ 79 (‏الحدُّ يُقرأ من الوثيقة)', () => {
  const root = makeRoot();
  const config = makeConfig({
    'incident-drill.yaml': staffWithFixtures,
    'incident-response.yaml': (doc) => {
      doc.review.minRootCauseLength = 5000;
      return doc;
    },
  });
  const { status, report } = runDrill(['--root', root, '--config', config, '--json']);
  assert.equal(status, 79);
  assert.ok(
    report.failures.some(
      (/** @type {any} */ f) =>
        f.step === 'chain' && String(f.detail).includes('IR_REVIEW_SECTION_MISSING'),
    ),
    JSON.stringify(report.failures),
  );
});

test('عقدُ التمرينِ غائب ⇒ 78 ويُقيَّدُ الرفضُ في الدفتر', () => {
  const root = makeRoot();
  const config = makeConfig({ 'incident-drill.yaml': () => null });
  const { status, stderr } = runDrill(['--root', root, '--config', config, '--json']);
  assert.equal(status, 78);
  assert.match(stderr, /INCIDENT_DRILL_CONFIG_INVALID/u);
  const event = firstLedgerEvent(root);
  assert.equal(event.type, 'incident.drill.refused');
  assert.equal(event.production, false);
  assert.equal(event.detail.code, 'INCIDENT_DRILL_CONFIG_INVALID');
});

test('عقدٌ يتركُ قاعدةً بلا سيناريو، أو يُسمّي دوراً لا وجودَ له ⇒ 78', () => {
  const uncovered = makeConfig({
    'incident-drill.yaml': (doc) => {
      doc.scenarios[0].expectRules = doc.scenarios[0].expectRules.slice(1);
      return doc;
    },
  });
  const first = runDrill(['--root', makeRoot(), '--config', uncovered]);
  assert.equal(first.status, 78);
  assert.match(first.stderr, /لا يُمرَّنُ عليها/u);

  const unknownRole = makeConfig({
    'incident-drill.yaml': (doc) => {
      doc.staffing.onCall.push({ contact: 'contact:not-declared', person: null });
      return doc;
    },
  });
  const second = runDrill(['--root', makeRoot(), '--config', unknownRole]);
  assert.equal(second.status, 78);
  assert.match(second.stderr, /contact:not-declared/u);
});

test('وسيطٌ غيرُ معروفٍ أو بلا قيمة ⇒ 78 ولا يُجرى تمرين', () => {
  const root = makeRoot();
  const unknown = runDrill(['--root', root, '--unknown-flag']);
  assert.equal(unknown.status, 78);
  assert.match(unknown.stderr, /INCIDENT_DRILL_ARGUMENT_INVALID/u);
  const bare = runDrill(['--root', root, '--config']);
  assert.equal(bare.status, 78);
  assert.equal(fs.existsSync(path.join(root, '.state/incident-drill/runs')), false);
});

test('المخرجُ المقروءُ يقولُ الحكمَ والحدَّ المعلَنَ بلا قناة', () => {
  const root = makeRoot();
  const { status, stdout } = runDrill(['--root', root]);
  assert.equal(status, 78);
  assert.match(stdout, /incident:precondition-missing/u);
  assert.match(stdout, /قناةٌ خارجيّة: none/u);
});
