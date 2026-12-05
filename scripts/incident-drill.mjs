#!/usr/bin/env node
// منفِّذُ تمرينِ الاستجابةِ للحوادث — `WL-687` (‏`WL-673/T2`، الفجوةُ ف5).
//
// يمشي بأمرٍ واحدٍ: عطبٌ محقونٌ ⇒ تنبيه ⇒ حادثة ⇒ إبلاغٌ مُقيَّدٌ غيرُ مُسلَّم ⇒ إقرار ⇒ تصعيد ⇒ مراجعة ⇒
// إغلاق، على `src/incident-response` الحقيقيِّ وسجلٍّ دائمٍ على القرص. وعقدُه `config/incident-drill.yaml`.
//
// عقدُ الخروج:
//   0  incident:drilled              السلسلةُ كلُّها مقيسةٌ ولكلِّ دورٍ مناوبٌ مسمّى.
//   78 incident:precondition-missing  عقدٌ أو وثيقةٌ أو وسيطٌ غائب، أو دورٌ بلا مناوبٍ مسمّى (‏م8).
//   79 incident:failed               حلقةٌ من السلسلةِ لم تقع كما أُعلِن.
//
// ولا قناةَ خارجيّة: لا بريدَ ولا مراسلة؛ تلك مدخلاتُ المالك. والأثرُ محلّيٌّ تحتَ `.state/incident-drill`.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  INCIDENT_DRILL_ERRORS,
  IncidentDrillError,
  VERDICT_DRILLED,
  VERDICT_FAILED,
  VERDICT_PRECONDITION_MISSING,
  appendDrillEvent,
  drillPaths,
  exitCodeFor,
  loadDrillPolicies,
  loadIncidentDrillContract,
  runIncidentDrill,
  unstaffedRoles,
  writeLastDrill,
} from './lib/incident-drill-facts.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRECONDITION_EXIT = 78;

const USAGE = `الاستعمال:
  node scripts/incident-drill.mjs [--root <مسار>] [--config <مجلَّد>] [--json]`;

/**
 * يفكّ الوسائطَ ويردُّ ما لا يعرفه — فوسيطٌ يُتجاهَلُ بابٌ يُدخَلُ منه لاحقاً.
 *
 * @param {string[]} argv
 * @returns {{ root: string, configDir: string, json: boolean }}
 */
export function parseArgs(argv) {
  const parsed = { root: process.cwd(), configDir: path.join(REPO_ROOT, 'config'), json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      parsed.json = true;
    } else if (argument === '--root' || argument === '--config') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new IncidentDrillError(
          INCIDENT_DRILL_ERRORS.ARGUMENT_INVALID,
          `${argument} بلا قيمة.\n${USAGE}`,
        );
      }
      if (argument === '--root') parsed.root = path.resolve(value);
      else parsed.configDir = path.resolve(value);
      index += 1;
    } else {
      throw new IncidentDrillError(
        INCIDENT_DRILL_ERRORS.ARGUMENT_INVALID,
        `وسيطٌ غيرُ معروفٍ: ${String(argument)}\n${USAGE}`,
      );
    }
  }
  return parsed;
}

/**
 * @param {Record<string, any>} report
 * @returns {void}
 */
function printHuman(report) {
  const lines = ['تمرينُ الاستجابةِ للحوادث — WL-687 (تمرينٌ محلّيٌّ لا تشغيلُ إنتاج)', ''];
  for (const scenario of report.scenarios) {
    const failed = report.failures.some(
      (/** @type {{ scenario: string }} */ failure) => failure.scenario === scenario.id,
    );
    lines.push(`${failed ? '❌' : '✅'} ${scenario.id}  (${scenario.fault} / ${scenario.shift})`);
    lines.push(`   التنبيهات: ${(scenario.raised ?? []).join('، ') || '—'}`);
    lines.push(`   الخطوات: ${(scenario.steps ?? []).join(' ⇒ ')}`);
  }
  lines.push('');
  lines.push(
    `الإبلاغ: ${report.notifications.recorded} مُقيَّدٌ غيرُ مُسلَّم، ${report.notifications.delivered} مُسلَّم، قناةٌ خارجيّة: ${report.notifications.externalChannel}`,
  );
  if (report.staffing.unstaffed.length > 0) {
    lines.push(
      `المناوبون: أدوارٌ بلا شخصٍ مسمّى (${report.staffing.ownerInput}): ${report.staffing.unstaffed.join('، ')}`,
    );
  }
  if (report.failures.length > 0) {
    lines.push('', 'الإخفاقات:');
    for (const failure of report.failures) {
      lines.push(`  - [${failure.scenario}/${failure.step}] ${failure.detail}`);
    }
  }
  lines.push('', `الأثر: ${report.runDir}`, `الحكم: ${report.verdict} (‏${report.exitCode})`);
  lines.push(
    'حدٌّ معلَن: نجاحُ التمرينِ جاهزيّةُ آلةٍ لا سلامةُ نظامٍ ولا اعتماد؛ ولا قناةَ إبلاغٍ خارجيّةَ فيه.',
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

/** @returns {Promise<number>} */
async function main() {
  const options = parseArgs(process.argv.slice(2));
  const policies = loadDrillPolicies(options.configDir);
  const contract = loadIncidentDrillContract({
    configDir: options.configDir,
    incident: policies.incident,
  });
  const startedAt = Date.now();
  const runId = `${new Date(startedAt).toISOString().replace(/[:.]/gu, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const paths = drillPaths(options.root, contract, runId);
  fs.mkdirSync(paths.runDir, { recursive: true });

  const outcome = await runIncidentDrill({ contract, policies, eventLogFile: paths.eventLog });
  const unstaffed = unstaffedRoles(contract);
  const verdict =
    outcome.failures.length > 0
      ? VERDICT_FAILED
      : unstaffed.length > 0
        ? VERDICT_PRECONDITION_MISSING
        : VERDICT_DRILLED;
  const exitCode = exitCodeFor(contract, verdict);
  const at = Date.now();

  const report = {
    drill: 'WL-687',
    contractVersion: contract.version,
    verdict,
    exitCode,
    production: false,
    kind: 'local-drill',
    runId,
    runDir: paths.runDir,
    eventLog: paths.eventLog,
    ledger: paths.ledger,
    alerts: outcome.alerts,
    scenarios: outcome.scenarios,
    failures: outcome.failures,
    notifications: outcome.notifications,
    staffing: { ownerInput: contract.staffing.ownerInput, unstaffed },
  };
  fs.writeFileSync(paths.report, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  appendDrillEvent(paths, {
    type: contract.ledger.completedEvent,
    at,
    detail: {
      verdict,
      exitCode,
      runId,
      scenarios: outcome.scenarios.map((scenario) => scenario.id),
      alerts: outcome.alerts,
      failures: outcome.failures.map((failure) => `${failure.scenario}/${failure.step}`),
      notifications: outcome.notifications,
      staffing: { unstaffed },
    },
  });
  writeLastDrill(paths, { verdict, exitCode, at, runId, alerts: outcome.alerts });

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printHuman(report);
  }
  return exitCode;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    // الرفضُ يُقيَّدُ في الدفترِ إن أمكن — تمرينٌ رُفِضَ واقعةٌ تُقرأ لا صمتٌ يُنسى.
    const code =
      error instanceof IncidentDrillError ? error.code : INCIDENT_DRILL_ERRORS.CONFIG_INVALID;
    const message = error instanceof Error ? error.message : String(error);
    const rootIndex = process.argv.indexOf('--root');
    const rootValue = rootIndex === -1 ? undefined : process.argv[rootIndex + 1];
    const root =
      rootValue === undefined || rootValue.startsWith('--')
        ? process.cwd()
        : path.resolve(rootValue);
    try {
      const ledger = path.resolve(root, '.state/incident-drill/ledger.jsonl');
      appendDrillEvent(
        { ledger },
        {
          type: 'incident.drill.refused',
          at: Date.now(),
          detail: { code, message, verdict: VERDICT_PRECONDITION_MISSING },
        },
      );
    } catch {
      // التقييدُ تعذّر؛ والحكمُ لا يُبدَّلُ من أجلِه.
    }
    process.stderr.write(`❌ [${code}] ${message}\n`);
    process.exitCode = error instanceof IncidentDrillError ? PRECONDITION_EXIT : 79;
  },
);
