// وقائعُ تمرينِ الاستجابةِ للحوادث — `WL-687` (‏`WL-673/T2`، الفجوةُ ف5 في `WL-681`).
//
// هذه الوحدةُ تُحمِّلُ عقدَ التمرينِ (‏`config/incident-drill.yaml`) وتُجري سيناريوهاتِه على **مسارِ
// الاستجابةِ الحقيقيِّ** (‏`src/incident-response`) مركَّباً على سجلٍّ دائمٍ حقيقيٍّ على القرصِ
// (‏`PersistentEventLog`)، ومركزِ عملياتٍ حقيقيٍّ (‏`OperationsCenter`)، ولوحةِ مستوياتِ خدمةٍ حقيقيّةٍ
// (‏`createServiceLevels`) فوقَ سجلِّ مقاييسَ حقيقيٍّ (‏`createTelemetry`). ولا يُصنَعُ هنا تنبيهٌ ولا
// حادثةٌ ولا حكم: العطبُ يُحقَنُ في المقاييسِ بأسمائِها المُعلَنة، والباقي تحسبُه الوحداتُ نفسُها.
//
// **والإبلاغُ بلا قناةٍ خارجيّة:** المُبلِّغُ يُركَّبُ بلا نقطةِ تسليمٍ فيُقيِّدُ مسارُ الاستجابةِ كلَّ
// إبلاغٍ «غيرَ مُسلَّم» برمزِ حالةٍ صفر؛ والمُرسِلُ المحقونُ يرفضُ أيَّ نداءٍ ويعدُّه، فإن نُودِيَ مرّةً
// سقطَ التمرين. ولا تستوردُ هذه الوحدةُ وحدةَ شبكةٍ أصلاً.
//
// **والزمنُ ساعةٌ مُقادة:** المهلاتُ (‏إقرار، تصعيد، مراجعة، سماح) تُقرأ من الوثيقةِ وتُقطَعُ بتقديمِ
// الساعةِ لا بانتظارٍ، فيمشي التمرينُ في ثوانٍ وتبقى المهلاتُ مقيسةً على ما أُعلِن.

import fs from 'node:fs';
import path from 'node:path';

import Ajv2020Default from 'ajv/dist/2020.js';
import YAML from 'yaml';

import {
  IR_ERRORS,
  IncidentResponse,
  Notifier,
  loadIncidentResponsePolicy,
} from '../../src/incident-response/index.mjs';
import { OperationsCenter, loadOperationsPolicy } from '../../src/operations/index.mjs';
import { PersistentEventLog } from '../../src/root-of-trust/persistent-log.mjs';
import { createServiceLevels, loadServiceLevelPolicy } from '../../src/service-levels/index.mjs';
import { createTelemetry, loadTelemetryPolicy } from '../../src/telemetry/index.mjs';

const Ajv2020 = /** @type {typeof import('ajv/dist/2020.js').Ajv2020} */ (
  /** @type {unknown} */ (Ajv2020Default)
);

/** الفاعلُ الذي تُقيَّدُ به خطواتُ التمرينِ في السجلّ. */
export const DRILL_ACTOR = 'agent:incident-drill';

/** رموزُ رفضِ التمرينِ نفسِه — كلُّها شروطٌ مسبقةٌ (‏78) لا إخفاقُ آلة. */
export const INCIDENT_DRILL_ERRORS = Object.freeze({
  CONFIG_INVALID: 'INCIDENT_DRILL_CONFIG_INVALID',
  ARGUMENT_INVALID: 'INCIDENT_DRILL_ARGUMENT_INVALID',
  LEDGER_UNAVAILABLE: 'INCIDENT_DRILL_LEDGER_UNAVAILABLE',
});

export const VERDICT_DRILLED = 'incident:drilled';
export const VERDICT_PRECONDITION_MISSING = 'incident:precondition-missing';
export const VERDICT_FAILED = 'incident:failed';

/** خطأُ شرطٍ مسبقٍ مُسمّى. */
export class IncidentDrillError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'IncidentDrillError';
    this.code = code;
  }
}

/** @param {unknown} error @returns {string} */
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** @param {unknown} error @returns {string} */
function errorCode(error) {
  const code = /** @type {{ code?: unknown }} */ (error)?.code;
  return typeof code === 'string' ? code : '';
}

/** @param {string} message @returns {never} */
function invalid(message) {
  throw new IncidentDrillError(INCIDENT_DRILL_ERRORS.CONFIG_INVALID, message);
}

/**
 * @typedef {object} DrillScenario
 * @property {string} id
 * @property {'refusal' | 'slow' | 'silence'} fault
 * @property {string} shift
 * @property {string[]} expectRules
 * @property {string} purpose
 */

/**
 * @typedef {object} IncidentDrillContract
 * @property {number} version
 * @property {string} statement
 * @property {Array<{ id: string, exitCode: number, meaning: string }>} verdicts
 * @property {{ stateRoot: string, runsDir: string }} source
 * @property {{ path: string, lastDrillPath: string, completedEvent: string, refusedEvent: string }} ledger
 * @property {DrillScenario[]} scenarios
 * @property {{ ownerInput: string, onCall: Array<{ contact: string, person: string | null }> }} staffing
 * @property {{ externalChannel: 'none', statement: string }} notification
 */

/**
 * @typedef {object} DrillPolicies
 * @property {import('../../src/incident-response/incident-response.mjs').IncidentResponsePolicy} incident
 * @property {ReturnType<typeof loadOperationsPolicy>} operations
 * @property {ReturnType<typeof loadServiceLevelPolicy>} serviceLevels
 * @property {ReturnType<typeof loadTelemetryPolicy>} telemetry
 */

/**
 * يقرأ وثائقَ المسارِ التي يقومُ عليها التمرينُ من مجلَّدٍ واحد — وغيابُ أيٍّ منها شرطٌ مسبقٌ غائب.
 *
 * @param {string} configDir
 * @returns {DrillPolicies}
 */
export function loadDrillPolicies(configDir) {
  try {
    return {
      incident: loadIncidentResponsePolicy({ dir: configDir }),
      operations: loadOperationsPolicy({ dir: configDir }),
      serviceLevels: loadServiceLevelPolicy({ dir: configDir }),
      telemetry: loadTelemetryPolicy({ dir: configDir }),
    };
  } catch (error) {
    const code = errorCode(error);
    return invalid(
      `وثيقةٌ يقومُ عليها التمرينُ لا تُحمَّل${code === '' ? '' : ` [${code}]`}: ${errorText(error)}`,
    );
  }
}

/**
 * يُحمِّلُ عقدَ التمرينِ بمخطَّطِه الصارمِ ثم يفحصُ ترابطَه بوثيقةِ مسارِ الاستجابة.
 *
 * @param {{ configDir: string, incident: DrillPolicies['incident'] }} options
 * @returns {IncidentDrillContract}
 */
export function loadIncidentDrillContract({ configDir, incident }) {
  const file = path.join(configDir, 'incident-drill.yaml');
  const schemaFile = path.join(configDir, 'schemas', 'incident-drill.schema.json');
  if (!fs.existsSync(file)) {
    invalid(`عقدُ تمرينِ الحوادثِ غائبٌ: ${file} — ولا تمرينَ بلا عقدٍ يُقاسُ عليه.`);
  }
  if (!fs.existsSync(schemaFile)) {
    invalid(`مخطَّطُ عقدِ التمرينِ غائبٌ: ${schemaFile} — وعقدٌ بلا مخطَّطٍ نصٌّ لا يُصادَق.`);
  }
  /** @type {unknown} */
  let parsed;
  try {
    parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    invalid(`تعذّرَ تحليلُ ${file}: ${errorText(error)}`);
  }
  const validate = new Ajv2020({ allErrors: true, strict: false }).compile(
    JSON.parse(fs.readFileSync(schemaFile, 'utf8')),
  );
  if (!validate(parsed)) {
    const problems = (validate.errors ?? [])
      .map((/** @type {{ instancePath: string, message?: string }} */ entry) =>
        `${entry.instancePath || '/'} ${entry.message ?? ''}`.trim(),
      )
      .join('؛ ');
    invalid(`عقدُ التمرينِ يُخالفُ مخطَّطَه: ${problems}`);
  }
  const contract = /** @type {IncidentDrillContract} */ (parsed);

  // ١. الأحكامُ الثلاثةُ كلٌّ مرّةً واحدةً برمزٍ واحد.
  const verdictIds = new Set(contract.verdicts.map((verdict) => verdict.id));
  const exitCodes = new Set(contract.verdicts.map((verdict) => verdict.exitCode));
  if (verdictIds.size !== 3 || exitCodes.size !== 3) {
    invalid('الأحكامُ الثلاثةُ يجبُ أن تُعلَنَ كلٌّ مرّةً واحدةً برمزِ خروجٍ مختلف.');
  }

  // ٢. السيناريوهات: معرّفاتٌ فريدة، ونوبةٌ معلَنةٌ في جدولِ المناوبة، وقواعدُ معلَنة.
  const shifts = new Set(incident.rotation.shifts.map((shift) => shift.id));
  const rules = new Set(incident.rules.map((rule) => rule.id));
  const scenarioIds = new Set();
  /** @type {Map<string, string>} */
  const ruleOwner = new Map();
  for (const scenario of contract.scenarios) {
    if (scenarioIds.has(scenario.id)) invalid(`السيناريو «${scenario.id}» مُعلَنٌ مرّتين.`);
    scenarioIds.add(scenario.id);
    if (!shifts.has(scenario.shift)) {
      invalid(
        `السيناريو «${scenario.id}» على النوبةِ «${scenario.shift}» وليست في جدولِ المناوبة؛ والمُعلَنُ ${[...shifts].join('، ')}.`,
      );
    }
    for (const rule of scenario.expectRules) {
      if (!rules.has(rule)) {
        invalid(
          `السيناريو «${scenario.id}» يتوقّعُ القاعدةَ «${rule}» وليست معلَنةً في incident-response.yaml.`,
        );
      }
      const owner = ruleOwner.get(rule);
      if (owner !== undefined) {
        invalid(
          `القاعدةُ «${rule}» متوقَّعةٌ في سيناريوهَين («${owner}» و«${scenario.id}»)؛ وخطُّ زمنِ التنبيهِ يُبنى بمعرّفِ قاعدتِه، فتكرارُها يخلطُ حادثتين في تقريرٍ واحد.`,
        );
      }
      ruleOwner.set(rule, scenario.id);
    }
  }
  // ٣. التغطية: كلُّ قاعدةٍ مُعلَنةٍ يُمرَّنُ عليها.
  const uncovered = [...rules].filter((rule) => !ruleOwner.has(rule));
  if (uncovered.length > 0) {
    invalid(
      `قواعدُ مُعلَنةٌ لا يُمرَّنُ عليها أيُّ سيناريو: ${uncovered.join('، ')} — وقاعدةٌ لا تُمرَّنُ لا يُعرَفُ أتعمل.`,
    );
  }

  // ٤. المناوبون: صفٌّ واحدٌ لكلِّ دورٍ مستجيبٍ أو مُصعَّدٍ إليه، ولا صفَّ لدورٍ لا وجودَ له.
  const roles = new Set([
    ...incident.rotation.shifts.map((shift) => shift.responder),
    ...incident.escalation.ladder.map((step) => step.contact),
  ]);
  const staffed = new Set();
  for (const entry of contract.staffing.onCall) {
    if (staffed.has(entry.contact))
      invalid(`الدورُ «${entry.contact}» له صفّانِ في staffing.onCall.`);
    staffed.add(entry.contact);
    if (!roles.has(entry.contact)) {
      invalid(
        `الدورُ «${entry.contact}» في staffing.onCall ليس مستجيباً في المناوبةِ ولا مرتبةً في السلَّم.`,
      );
    }
  }
  const unstaffedRows = [...roles].filter((role) => !staffed.has(role));
  if (unstaffedRows.length > 0) {
    invalid(`أدوارٌ بلا صفٍّ في staffing.onCall: ${unstaffedRows.join('، ')}.`);
  }
  return contract;
}

/**
 * @param {IncidentDrillContract} contract
 * @param {string} verdictId
 * @returns {number}
 */
export function exitCodeFor(contract, verdictId) {
  const verdict = contract.verdicts.find((entry) => entry.id === verdictId);
  if (verdict === undefined) throw new Error(`حكمٌ غيرُ معلَن: ${verdictId}`);
  return verdict.exitCode;
}

/**
 * الأدوارُ التي لا شخصَ مسمّى لها — مدخلُ المالك م8.
 *
 * @param {IncidentDrillContract} contract
 * @returns {string[]}
 */
export function unstaffedRoles(contract) {
  return contract.staffing.onCall
    .filter((entry) => entry.person === null || entry.person.trim() === '')
    .map((entry) => entry.contact);
}

/**
 * @param {string} root
 * @param {IncidentDrillContract} contract
 * @param {string} runId
 */
export function drillPaths(root, contract, runId) {
  const runDir = path.resolve(root, contract.source.runsDir, runId);
  return {
    stateRoot: path.resolve(root, contract.source.stateRoot),
    runDir,
    eventLog: path.join(runDir, 'events.log'),
    report: path.join(runDir, 'report.json'),
    ledger: path.resolve(root, contract.ledger.path),
    lastDrill: path.resolve(root, contract.ledger.lastDrillPath),
  };
}

/**
 * يُلحِقُ واقعةً بدفترِ التمرين — سطرٌ بتاريخٍ صالحٍ، وكلُّ سطرٍ يقولُ إنه تمرينٌ محلّيٌّ لا إنتاج.
 *
 * @param {{ ledger: string }} paths
 * @param {{ type: string, at: number, detail?: Record<string, unknown> }} event
 * @returns {void}
 */
export function appendDrillEvent(paths, event) {
  fs.mkdirSync(path.dirname(paths.ledger), { recursive: true });
  const line = JSON.stringify({
    type: event.type,
    at: event.at,
    isoDate: new Date(event.at).toISOString(),
    production: false,
    kind: 'local-drill',
    detail: event.detail ?? {},
  });
  fs.appendFileSync(paths.ledger, `${line}\n`, 'utf8');
}

/**
 * @param {{ lastDrill: string }} paths
 * @param {Record<string, unknown> & { at: number }} record
 * @returns {void}
 */
export function writeLastDrill(paths, record) {
  fs.mkdirSync(path.dirname(paths.lastDrill), { recursive: true });
  fs.writeFileSync(
    paths.lastDrill,
    `${JSON.stringify(
      {
        ...record,
        isoDate: new Date(record.at).toISOString(),
        production: false,
        kind: 'local-drill',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

/**
 * قراءةُ السجلِّ الدائمِ من القرصِ سطراً سطراً — منها يُبنى خطُّ زمنِ التقرير، ومنها تُعَدُّ القيود.
 *
 * @param {string} file
 * @returns {Array<{ seq: number, type: string, actor: string, at?: string, data: Record<string, unknown> }>}
 */
export function readEventLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/**
 * يحقنُ عطبَ السيناريو في سجلِّ المقاييسِ بأسماءِ المقاييسِ المُعلَنةِ في وثيقةِ مستوياتِ الخدمة.
 *
 * @param {{ fault: DrillScenario['fault'], metrics: { addCounter: Function, recordHistogram: Function }, serviceLevels: DrillPolicies['serviceLevels'] }} input
 * @returns {string[]} وصفُ ما حُقِن
 */
function injectFault({ fault, metrics, serviceLevels }) {
  /** @type {Array<Record<string, any>>} */
  const objectives = serviceLevels.capabilities.flatMap(
    (/** @type {{ objectives: Array<Record<string, any>> }} */ capability) => capability.objectives,
  );
  const labels = { 'drill.fault': fault };
  /** @type {string[]} */
  const injected = [];
  if (fault === 'refusal') {
    const totals = new Set();
    for (const objective of objectives.filter((entry) => entry.kind === 'ratio')) {
      if (!totals.has(objective.totalMetric)) {
        metrics.addCounter(objective.totalMetric, 1, labels);
        totals.add(objective.totalMetric);
      }
      metrics.addCounter(objective.badMetric, 1, labels);
      injected.push(`${objective.totalMetric}+1 ${objective.badMetric}+1`);
    }
    // ونداءٌ مرفوضٌ له مدّةٌ كما في البوابة — سريعةٌ دونَ العتبة كي لا يُقرأ رفضٌ بطئاً.
    for (const objective of objectives.filter((entry) => entry.kind === 'latency')) {
      if (totals.has(objective.totalMetric)) {
        metrics.recordHistogram(objective.durationMetric, 0, labels);
        injected.push(`${objective.durationMetric}=0ms`);
      }
    }
  } else if (fault === 'slow') {
    const totals = new Set();
    for (const objective of objectives.filter((entry) => entry.kind === 'latency')) {
      if (!totals.has(objective.totalMetric)) {
        metrics.addCounter(objective.totalMetric, 1, labels);
        totals.add(objective.totalMetric);
      }
      const ms = Number(objective.thresholdMs) + 1;
      metrics.recordHistogram(objective.durationMetric, ms, labels);
      injected.push(
        `${objective.durationMetric}=${ms}ms (‏العتبة ${String(objective.thresholdMs)})`,
      );
    }
  } else {
    injected.push('لا حدثَ مقيس');
  }
  return injected;
}

/**
 * يُنفِّذُ دالّةً يُتوقَّعُ أن تُرفَضَ برمزٍ بعينِه.
 *
 * @param {() => unknown} fn
 * @param {string} code
 * @returns {{ ok: boolean, got: string }}
 */
function expectRefusal(fn, code) {
  try {
    fn();
  } catch (error) {
    const got = errorCode(error);
    return { ok: got === code, got: got === '' ? errorText(error) : got };
  }
  return { ok: false, got: 'لم يُرفَض' };
}

/**
 * @typedef {object} DrillFailure
 * @property {string} scenario
 * @property {string} step
 * @property {string} detail
 */

/**
 * يُجري السيناريوهاتِ كلَّها على سجلٍّ دائمٍ واحدٍ للتشغيل.
 *
 * @param {{ contract: IncidentDrillContract, policies: DrillPolicies, eventLogFile: string }} input
 * @returns {Promise<{ scenarios: Array<Record<string, unknown>>, failures: DrillFailure[], notifications: { recorded: number, delivered: number, senderCalls: number, externalChannel: 'none' }, alerts: number }>}
 */
export async function runIncidentDrill({ contract, policies, eventLogFile }) {
  /** @type {PersistentEventLog} */
  let log;
  try {
    log = new PersistentEventLog(eventLogFile, { fsync: false });
  } catch (error) {
    throw new IncidentDrillError(
      INCIDENT_DRILL_ERRORS.LEDGER_UNAVAILABLE,
      `السجلُّ الدائمُ للتمرينِ لا يُفتَح (${errorCode(error) || 'بلا رمز'}): ${errorText(error)}`,
    );
  }

  const incident = policies.incident;
  const cycleMs = incident.rotation.cycleMs;
  const ladder = incident.escalation.ladder;
  /** @type {Map<string, import('../../src/incident-response/incident-response.mjs').SeveritySpec>} */
  const severities = new Map(incident.severities.map((severity) => [severity.id, severity]));
  /** @type {Map<string, import('../../src/incident-response/alerts.mjs').AlertRule>} */
  const rulesById = new Map(incident.rules.map((rule) => [rule.id, rule]));
  const responders = [...new Set(incident.rotation.shifts.map((shift) => shift.responder))];

  // المُرسِلُ المحقون: يرفضُ كلَّ نداءٍ ويعدُّه — والمُبلِّغُ بلا نقطةِ تسليمٍ فلا يُنادى أصلاً.
  let senderCalls = 0;
  const sender = {
    /** @returns {Promise<{ status: number, delivered: boolean }>} */
    send: async () => {
      senderCalls += 1;
      throw new Error('لا قناةَ خارجيّةَ في التمرين؛ والنداءُ نفسُه إخفاقٌ مقيس.');
    },
  };

  /** @type {DrillFailure[]} */
  const failures = [];
  /** @type {Array<Record<string, unknown>>} */
  const scenarios = [];
  let recorded = 0;
  let delivered = 0;
  let alerts = 0;

  for (const [index, scenario] of contract.scenarios.entries()) {
    /** @param {string} step @param {string} detail */
    const fail = (step, detail) => failures.push({ scenario: scenario.id, step, detail });
    /** @type {Record<string, unknown>} */
    const outcome = { id: scenario.id, fault: scenario.fault, shift: scenario.shift, steps: [] };
    const steps = /** @type {string[]} */ (outcome.steps);
    scenarios.push(outcome);

    const shift = incident.rotation.shifts.find((entry) => entry.id === scenario.shift);
    if (shift === undefined) {
      fail('shift', `النوبةُ «${scenario.shift}» غائبة`);
      continue;
    }
    const graceMs =
      scenario.fault === 'silence'
        ? Math.max(
            0,
            ...scenario.expectRules.map((rule) => Number(rulesById.get(rule)?.graceMs ?? 0)),
          )
        : 0;
    // لحظةُ التقييمِ داخلَ النوبةِ المُعلَنة، وكلُّ سيناريو بعدَ سابقِه بدوراتٍ تتّسعُ لكلِّ مهلِه.
    const evaluateAt = (index + 1) * 16 * cycleMs + shift.startMs + 1;
    let clock = evaluateAt - graceMs;
    const nowMs = () => clock;
    /** @param {number} ms */
    const advance = (ms) => {
      clock += ms;
    };

    try {
      const telemetry = createTelemetry({ policy: policies.telemetry, now: nowMs });
      const serviceLevels = createServiceLevels({
        policy: policies.serviceLevels,
        telemetryPolicy: policies.telemetry,
        metrics: telemetry.metrics,
        now: nowMs,
      });
      const operations = new OperationsCenter({
        policy: policies.operations,
        log: /** @type {never} */ (log),
        nowMs,
      });
      const notifier = new Notifier({ endpoints: [], sender });
      const responseDesk = new IncidentResponse({
        policy: incident,
        serviceLevels,
        operations: /** @type {never} */ (operations),
        log: /** @type {never} */ (log),
        evidence: () => /** @type {never} */ (readEventLog(eventLogFile)),
        notifier,
        nowMs,
      });

      // ── ١. العطب ──
      outcome.injected = injectFault({
        fault: scenario.fault,
        metrics: telemetry.metrics,
        serviceLevels: policies.serviceLevels,
      });
      advance(graceMs);

      // ── ٢. التنبيه ⇒ الحادثة ──
      const evaluation = responseDesk.evaluate({ actor: DRILL_ACTOR });
      const raised = evaluation.raised.map((entry) => entry.alert);
      outcome.raised = raised;
      alerts += raised.length;
      const missing = scenario.expectRules.filter((rule) => !raised.includes(rule));
      const unexpected = raised.filter((rule) => !scenario.expectRules.includes(rule));
      if (missing.length > 0) fail('alert', `قواعدُ متوقَّعةٌ لم تُشعِل: ${missing.join('، ')}`);
      if (unexpected.length > 0)
        fail('alert', `قواعدُ أشعلت ولم تُتوقَّع: ${unexpected.join('، ')}`);
      steps.push(`alert:${raised.length}`);
      const openIncidents = operations.describe().openIncidents;
      if (openIncidents !== raised.length) {
        fail('incident', `مركزُ العملياتِ يرى ${openIncidents} حادثةً والمرفوعُ ${raised.length}`);
      }
      steps.push(`incident:${openIncidents}`);
      if (raised.length === 0) continue;

      // ── ٣. الإبلاغ — يُقيَّدُ ولا يُرسَل ──
      const sent = await responseDesk.deliver({ actor: DRILL_ACTOR });
      for (const result of sent.results) {
        if (result.delivered) {
          delivered += 1;
          fail('notify', `«${result.alert}» قُيِّدَ مُسلَّماً وليس في التمرينِ قناة`);
        }
        if (result.status !== 0)
          fail('notify', `«${result.alert}» برمزِ حالةٍ ${result.status} لا صفر`);
      }
      const notifiedOnDisk = readEventLog(eventLogFile).filter(
        (entry) =>
          entry.type === incident.audit.notificationDeliveredEvent &&
          raised.includes(String(entry.data['alert'])) &&
          entry.data['delivered'] === false,
      ).length;
      recorded += notifiedOnDisk;
      if (notifiedOnDisk !== raised.length) {
        fail('notify', `قيودُ الإبلاغِ على القرصِ ${notifiedOnDisk} والمرفوعُ ${raised.length}`);
      }
      steps.push(`notify:recorded=${notifiedOnDisk}`);

      // ── ٤. الإقرار من المناوب، ورفضُ من ليس عليها ──
      const onCall = responseDesk.onCall();
      if (onCall.shift !== scenario.shift) {
        fail('ack', `المناوبةُ المُحَلّةُ «${onCall.shift}» لا «${scenario.shift}»`);
      }
      const offCall = responders.find((responder) => responder !== onCall.responder);
      const reviewer = [...responders, ...ladder.map((step) => step.contact)].find(
        (contact) => contact !== onCall.responder,
      );
      for (const alert of raised) {
        if (offCall !== undefined) {
          const refused = expectRefusal(
            () => responseDesk.acknowledge({ alert, responder: offCall, actor: DRILL_ACTOR }),
            IR_ERRORS.RESPONDER_NOT_ON_CALL,
          );
          if (!refused.ok)
            fail('ack', `إقرارُ «${offCall}» على «${alert}» لم يُرَدّ: ${refused.got}`);
        }
        const ack = responseDesk.acknowledge({
          alert,
          responder: onCall.responder,
          actor: DRILL_ACTOR,
          note: `تمرينُ ${scenario.id}`,
        });
        if (ack.deadlineMissed) fail('ack', `إقرارُ «${alert}» فوَّتَ مهلتَه`);
        const premature = expectRefusal(
          () => responseDesk.escalate({ alert, actor: DRILL_ACTOR }),
          IR_ERRORS.ESCALATION_PREMATURE,
        );
        if (!premature.ok)
          fail('escalate', `تصعيدُ «${alert}» قبلَ مهلتِه لم يُرَدّ: ${premature.got}`);
      }
      steps.push(`ack:${onCall.responder}`);

      // ── ٥. التصعيد بترتيبِ السلَّم حتى آخرِه ──
      const escalateAfterMs = Math.max(
        ...raised.map((alert) =>
          Number(severities.get(String(rulesById.get(alert)?.severity))?.escalateAfterMs ?? 0),
        ),
      );
      for (const step of ladder) {
        advance(escalateAfterMs + 1);
        for (const alert of raised) {
          const escalated = responseDesk.escalate({
            alert,
            actor: DRILL_ACTOR,
            reason: `تمرينُ ${scenario.id}: لم يُحَلّ بعدُ`,
          });
          if (escalated.tier !== step.tier || escalated.contact !== step.contact) {
            fail(
              'escalate',
              `«${alert}» صُعِّدَ إلى ${escalated.contact}/${escalated.tier} لا ${step.contact}/${step.tier}`,
            );
          }
        }
      }
      advance(escalateAfterMs + 1);
      for (const alert of raised) {
        const exhausted = expectRefusal(
          () => responseDesk.escalate({ alert, actor: DRILL_ACTOR }),
          IR_ERRORS.ESCALATION_TIER_EXHAUSTED,
        );
        if (!exhausted.ok)
          fail('escalate', `تصعيدُ «${alert}» بعدَ آخرِ مرتبةٍ لم يُرَدّ: ${exhausted.got}`);
      }
      steps.push(`escalate:${ladder.length}`);

      // ── ٦. المراجعة ⇒ الإغلاق ──
      let reviewed = 0;
      for (const alert of raised) {
        const severity = severities.get(String(rulesById.get(alert)?.severity));
        if (severity?.requiresReview === true) {
          const early = expectRefusal(
            () => responseDesk.resolve({ alert, actor: DRILL_ACTOR }),
            IR_ERRORS.REVIEW_REQUIRED,
          );
          if (!early.ok) fail('review', `إغلاقُ «${alert}» بلا تقريرٍ لم يُرَدّ: ${early.got}`);
          const report = reviewText(scenario, alert, String(outcome.injected));
          const conflict = expectRefusal(
            () =>
              responseDesk.publishReview({
                alert,
                reviewer: onCall.responder,
                actor: DRILL_ACTOR,
                ...report,
              }),
            IR_ERRORS.REVIEW_REVIEWER_CONFLICT,
          );
          if (!conflict.ok)
            fail('review', `مراجعةُ المستجيبِ نفسِه لـ«${alert}» لم تُرَدّ: ${conflict.got}`);
          if (reviewer === undefined) {
            fail('review', 'لا مُراجِعَ غيرُ المستجيبِ في الأدوارِ المُعلَنة');
            continue;
          }
          const published = responseDesk.publishReview({
            alert,
            reviewer,
            actor: DRILL_ACTOR,
            ...report,
          });
          const types = new Set(published.timeline.map((entry) => entry.type));
          for (const type of [
            incident.audit.alertRaisedEvent,
            incident.audit.notificationDeliveredEvent,
            incident.audit.alertAcknowledgedEvent,
            incident.audit.alertEscalatedEvent,
            incident.audit.refusedEvent,
          ]) {
            if (!types.has(type))
              fail('review', `خطُّ زمنِ «${alert}» من القرصِ بلا قيدِ «${type}»`);
          }
          reviewed += 1;
        }
        const resolved = responseDesk.resolve({
          alert,
          actor: DRILL_ACTOR,
          note: `انتهى ${scenario.id}`,
        });
        if (severity?.requiresReview === true && resolved.reviewedBy !== reviewer) {
          fail('resolve', `«${alert}» أُغلِقَ بمُراجِعِ «${String(resolved.reviewedBy)}»`);
        }
      }
      steps.push(`review:${reviewed}`, `resolve:${raised.length}`);
      outcome.reviewer = reviewer ?? null;
      outcome.responder = onCall.responder;
    } catch (error) {
      fail('chain', `${errorCode(error) || 'خطأ'}: ${errorText(error)}`);
    }
  }

  if (senderCalls !== 0) {
    failures.push({
      scenario: '*',
      step: 'notify',
      detail: `المُرسِلُ نُودِيَ ${senderCalls} مرّةً — والتمرينُ بلا قناةٍ خارجيّة`,
    });
  }

  return {
    scenarios,
    failures,
    notifications: { recorded, delivered, senderCalls, externalChannel: 'none' },
    alerts,
  };
}

/**
 * نصُّ تقريرِ المراجعةِ الذي يكتبُه التمرينُ عن عطبِه المحقون — يقولُ إنه تمرينٌ ولا يدّعي أثراً خارجيّاً.
 *
 * @param {DrillScenario} scenario
 * @param {string} alert
 * @param {string} injected
 * @returns {{ impact: string, rootCause: string, correctiveActions: string[] }}
 */
function reviewText(scenario, alert, injected) {
  return {
    impact: `تمرينٌ محلّيٌّ لا أثرَ خارجيَّ له: التنبيهُ «${alert}» رُفِعَ من عطبٍ محقونٍ في السيناريو «${scenario.id}» ولم يمسَّ مستفيداً.`,
    rootCause: `العطبُ «${scenario.fault}» حُقِنَ عمداً في سجلِّ المقاييسِ (${injected}) فحسبت لوحةُ مستوياتِ الخدمةِ حكمَها منه، وهذا ما يقيسُه التمرين: أنّ الحكمَ المقيسَ يرفعُ التنبيهَ ويمشي في السلسلةِ كاملة.`,
    correctiveActions: [
      `إعادةُ التمرينِ دوريّاً بـ«npm run incident:drill» ومقارنةُ حكمِه بآخرِ قيدٍ في دفترِ التمرين.`,
      'تسميةُ المناوبينَ وقناةِ الإبلاغِ بقرارِ المالكِ (‏م4/م5/م8) قبلَ قراءةِ أيِّ نجاحٍ جاهزيّةً تشغيليّة.',
    ],
  };
}
