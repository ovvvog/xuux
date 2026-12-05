// مِسنَدُ بوابةِ الخروجِ لمُوائمِ الاستدلال — `WL-686` (‏`WL-673/T1`، ف4).
//
// مُوائمُ `https` لا يُبنى بلا بوابةِ خروجٍ حقيقيّة، فكلُّ اختبارٍ يُناديه يحتاجُ بوابةً
// **حقيقيّةً** بنقطةِ تفويضٍ حقيقيّةٍ وناقلِ `https` الحقيقيِّ (‏`createHttpsEgressTransport`)
// — لا بوابةً مزيّفةً تُثبتُ أنّ المُوائمَ ينادي مزيّفاً.
//
// **ولا جهةَ حقيقيّةَ هنا:** جهةُ الاختبارِ `adapter:provider-test` على مِقبسٍ محلّيٍّ
// (‏`127.0.0.1`)، وسياسةُ «الإخراجِ إلى جهةٍ معتمدة» تُوسَّعُ بها **في نسخةٍ مؤقّتةٍ من
// مجلّدِ الإعدادِ لا في `config/policies.yaml`**: فالجهاتُ المأذونةُ قرارُ المالك (‏م7)، ولا
// يُضافُ إليها شيءٌ من اختبار.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createEgressGate } from '../../src/egress/egress-gate.mjs';
import { createHttpsEgressTransport } from '../../src/egress/https-transport.mjs';
import { createPolicyDecisionPoint } from '../../src/policy/engine.mjs';
import { EnforcementPoint } from '../../src/policy/enforcement-point.mjs';
import { loadPolicyBundle } from '../../src/policy/loader.mjs';

import { memoryLog, minister } from './inference-gate.mjs';
import { registerTmpRoot } from './tmp-roots.mjs';

/** جهةُ الاختبارِ المأذونةُ في النسخةِ المؤقّتةِ من السياسات. */
export const TEST_EGRESS_DESTINATION = 'adapter:provider-test';

const APPROVED_LINE = "value: ['federation:audit-mirror', 'federation:archive']";

/** @type {ReturnType<typeof loadPolicyBundle> | null} */
let cachedBundle = null;

/**
 * حزمةُ السياساتِ الحقيقيّةُ بجهةِ اختبارٍ مضافةٍ إلى قائمةِ الجهاتِ المعتمدةِ **في نسخةٍ
 * مؤقّتة**. وإن تغيّرَ سطرُ القائمةِ في الأصلِ رسبَ المِسنَدُ صراحةً لا صمتاً.
 * @returns {ReturnType<typeof loadPolicyBundle>}
 */
export function bundleWithTestDestination() {
  if (cachedBundle !== null) return cachedBundle;
  const source = path.join(process.cwd(), 'config');
  const dir = registerTmpRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'inference-egress-policy-')));
  for (const file of ['roles.yaml', 'royal-authority.yaml', 'quotas.yaml']) {
    fs.copyFileSync(path.join(source, file), path.join(dir, file));
  }
  const policies = fs.readFileSync(path.join(source, 'policies.yaml'), 'utf8');
  if (!policies.includes(APPROVED_LINE)) {
    throw new Error(
      'مِسنَدُ الخروج: سطرُ الجهاتِ المعتمدةِ في `config/policies.yaml` تغيّر؛ حدِّثِ المِسنَدَ ولا تُخمِّن.',
    );
  }
  fs.writeFileSync(
    path.join(dir, 'policies.yaml'),
    policies.replace(
      APPROVED_LINE,
      `value: ['federation:audit-mirror', 'federation:archive', '${TEST_EGRESS_DESTINATION}']`,
    ),
  );
  cachedBundle = loadPolicyBundle({ dir });
  return cachedBundle;
}

/**
 * بوابةُ خروجٍ حقيقيّةٌ بناقلِ `https` الحقيقيّ، وربطُ مُوائمٍ جاهزٌ بها.
 *
 * @param {{ uri: string, caFile?: string, destination?: string, registered?: boolean, transport?: ReturnType<typeof createHttpsEgressTransport>, actor?: import('../../src/policy/model.mjs').PolicyActor }} options
 */
export function egressBindingFor(options) {
  const destination = options.destination ?? TEST_EGRESS_DESTINATION;
  const log = memoryLog();
  /** دفترُ حصّةٍ مُسجِّلٌ (‏بديلُ اختبار): يُثبِتُ أيُّ خروجٍ خُصِمَ وأيُّه لم يُخصَم. */
  /** @type {Array<{ subjectType: string, subjectId: string, resource: string, amount: number }>} */
  const debits = [];
  const quotaLedger = {
    /** @param {{ subjectType: string, subjectId: string, resource: string, amount: number }} request */
    async debit(request) {
      debits.push(request);
      return {
        resource: request.resource,
        consumed: request.amount,
        limit: Number.MAX_SAFE_INTEGER,
        remaining: Number.MAX_SAFE_INTEGER,
      };
    },
  };
  const enforcementPoint = new EnforcementPoint({
    quotaLedger,
    decisionPoint: createPolicyDecisionPoint({ bundle: bundleWithTestDestination() }),
    log: /** @type {import('../../src/root-of-trust/event-log.mjs').EventLog} */ (
      /** @type {unknown} */ (log)
    ),
    requireIdentityGate: false, // اختباراتٌ لا تُمرِّر بوابةَ هويةٍ
  });
  /** @type {Array<{ destination: { id: string, uri: string }, bytes: number }>} */
  const transported = [];
  const https = options.transport ?? createHttpsEgressTransport();
  const gate = createEgressGate({
    enforcementPoint,
    log,
    destinations:
      options.registered === false
        ? []
        : [
            {
              id: destination,
              uri: options.uri,
              purpose: 'مزوّدُ استدلالٍ للاختبار (‏مِقبسٌ محلّيّ)',
              // جذرُ الثقةِ مربوطٌ بالجهةِ المسجَّلةِ لا بما يُعلِنُه المُنادي (‏S-5).
              ...(options.caFile === undefined ? {} : { caFile: options.caFile }),
            },
          ],
    transport: async (record) => {
      transported.push(record);
      return https(
        /** @type {Parameters<ReturnType<typeof createHttpsEgressTransport>>[0]} */ (record),
      );
    },
  });
  return {
    gate,
    log,
    transported,
    debits,
    binding: { gate, actor: options.actor ?? minister(), destination },
  };
}
