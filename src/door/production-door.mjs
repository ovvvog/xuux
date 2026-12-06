/**
 * بابُ الإنتاجِ — `LIVE-79` (‏`V-1` في مصفوفةِ الرؤيةِ، `WL-666`).
 *
 * كانَ `scripts/production-entry.mjs` يُقلِعُ النظامَ الإنتاجيَّ ثمَّ ينتظرُ `SIGTERM` ولا يفتحُ منفذاً،
 * فكانت `api` و`transport` ومشاهدُ المراقبةِ تعملُ في خادمِ التطويرِ (‏`scripts/serve-state.mjs`) وحدَه.
 * هذه الوحدةُ تُركِّبُ **البابَ نفسَه** (‏البوابةَ والنقلَ ومسلكَ الأوامرِ السياديّةِ) على مكوّناتِ
 * النظامِ الإنتاجيِّ المُقلَعِ لا على نسخةٍ ثانيةٍ منها:
 *
 * - الهويّاتُ من **سجلِّ الوكلاءِ الإنتاجيِّ** (‏`system.chain.registry` — يُعادُ من السجلِّ المختومِ، `WL-665`)
 *   لا من جدولٍ آخرَ: مشهدُ `agents` يُقرأُ من مستودعِه هو.
 * - التفويضُ من **نقطةِ الإنفاذِ الإنتاجيّةِ** (‏`system.chain.enforcementPoint`).
 * - التدقيقُ على **المُحوِّلِ المرتَّبِ للسجلِّ المختومِ** (‏`system.crown.log`) — ترتيبٌ واحدٌ للقيودِ،
 *   لا طابورٌ ثانٍ على السجلِّ نفسِه.
 * - مسلكُ الكتابةِ السياديّةِ إلى **الديوانِ الإنتاجيِّ** (‏`system.royalConsole`).
 *
 * ## العهودُ (‏كلُّها مقيسةٌ في `tests/door/production-door.test.mjs`)
 *
 * 1. **مغلقٌ بالافتراض:** بلا `XUUX_PRODUCTION_DOOR` لا يُفتَحُ بابٌ (‏سلوكُ ما قبلَ هذه الوحدةِ حرفيّاً).
 *    وقيمةٌ غيرُ `mutual-tls` تُرفَضُ برمزٍ — لا تُقرأُ «مغلقاً» ولا «مفتوحاً» تخميناً.
 * 2. **TLS متبادلٌ إلزاماً:** جهةُ إصدارِ العملاءِ (‏`STATE_TLS_CA_FILE`) شرطٌ لا خيار، وطلبُ شهادةِ
 *    العميلِ مُثبَّتٌ (‏`requestClientCertificate: true`). ولا رجوعَ إلى نصٍّ صريح: نقصُ المادّةِ يَرفعُ
 *    قبلَ إنشاءِ أيِّ خادم.
 * 3. **عنوانُ الربطِ مُعلَنٌ لا مفترَض:** `XUUX_PRODUCTION_DOOR_HOST` ومنفذُ `wire.doorPortEnv`
 *    من `config/api.yaml` — لا `0.0.0.0` افتراضيٌّ.
 * 4. **مصدرُ المشاهدِ مُعلَنٌ لا مُختلَق:** المشاهدُ غيرُ `agents` تُقرأُ من مستودعاتٍ يُصرِّحُ بها
 *    المُشغِّلُ (‏`XUUX_DOOR_REPOSITORIES=postgres` مع `DATABASE_URL` بتحقُّقِ TLS)؛ ولا سقوطَ إلى مستودعاتِ
 *    ذاكرةٍ فارغةٍ تُقدَّمُ كأنّها بياناتُ الدولة.
 * 5. **المستهلِكُ فاعلٌ بمفتاحِه:** مفتاحٌ عامٌّ مُعلَنٌ لكلِّ مستهلِكٍ في `wire.consumers`، ويُرفَضُ ملفٌّ
 *    يحملُ مفتاحاً خاصّاً؛ والتسجيلُ لا يتكرّرُ بإعادةِ التشغيل (‏وكيلٌ نشطٌ بالاسمِ والدورِ نفسَيهما
 *    يُعادُ استعمالُه لأنّ السجلَّ دائمٌ).
 *
 * **حدٌّ مُعلَن:** مشاهدُ الديوانِ الملكيِّ (‏`RoyalConsole.view`) تبقى `CONSOLE_GATEWAY_REQUIRED` لأنّ الديوانَ
 * الإنتاجيَّ يُركَّبُ في `src/production/sovereign-console.mjs` ببوابةٍ `null`، وذاك ملفٌّ في النطاقِ المحميِّ
 * (‏`WL-429`) لا يُمَسُّ بلا إذنِ المالكِ بالفرقِ بعينِه. والقراءةُ عبرَ البابِ تمرُّ بالبوابةِ مباشرةً.
 */

import fs from 'node:fs';
import process from 'node:process';
import { format as formatUrl } from 'node:url';

import { ApiGateway, loadApiPolicy } from '../api/index.mjs';
import { MonitorAgent, loadMonitoringPolicy } from '../observability/index.mjs';
import { createPool } from '../persistence/db.mjs';
import { createPostgresRepositories } from '../persistence/composition.mjs';
import {
  compileCommandRoutes,
  compileRoutes,
  compileSessionRoute,
  createSecureStateServer,
} from '../transport/index.mjs';

/** رموزُ رفضِ البابِ — مُعلَنةٌ كي تُترجَمَ ولا تُخمَّن. */
export const PRODUCTION_DOOR_ERRORS = Object.freeze({
  MODE_UNSUPPORTED: 'PRODUCTION_DOOR_MODE_UNSUPPORTED',
  SYSTEM_REQUIRED: 'PRODUCTION_DOOR_SYSTEM_REQUIRED',
  CLIENT_CA_REQUIRED: 'PRODUCTION_DOOR_CLIENT_CA_REQUIRED',
  HOST_REQUIRED: 'PRODUCTION_DOOR_HOST_REQUIRED',
  PORT_INVALID: 'PRODUCTION_DOOR_PORT_INVALID',
  REPOSITORIES_REQUIRED: 'PRODUCTION_DOOR_REPOSITORIES_REQUIRED',
  REPOSITORIES_UNSUPPORTED: 'PRODUCTION_DOOR_REPOSITORIES_UNSUPPORTED',
  CONSUMER_KEY_UNREADABLE: 'PRODUCTION_DOOR_CONSUMER_KEY_UNREADABLE',
  CONSUMER_KEY_PRIVATE: 'PRODUCTION_DOOR_CONSUMER_KEY_PRIVATE',
  CONSUMER_KEY_REJECTED: 'PRODUCTION_DOOR_CONSUMER_KEY_REJECTED',
  CONSOLE_UNATTACHABLE: 'PRODUCTION_DOOR_CONSOLE_UNATTACHABLE',
});

/** الأوضاعُ المقبولةُ لـ`XUUX_PRODUCTION_DOOR`. */
export const PRODUCTION_DOOR_MODES = Object.freeze(['mutual-tls']);

/** خطأُ تركيبِ البابِ — رسالتُه مساراتٌ وأسماءُ متغيّراتٍ لا مادّةٌ سرّيّة. */
export class ProductionDoorError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ProductionDoorError';
    /** @type {string} */
    this.code = code;
  }
}

/**
 * يقرأُ وضعَ البابِ من البيئة. الغيابُ ⇒ `closed`؛ وقيمةٌ غيرُ معروفةٍ ⇒ رفض.
 * @param {NodeJS.ProcessEnv} env
 * @returns {'closed' | 'mutual-tls'}
 */
export function productionDoorMode(env) {
  const raw = (env['XUUX_PRODUCTION_DOOR'] ?? '').trim();
  if (raw === '') return 'closed';
  if (raw === 'mutual-tls') return raw;
  throw new ProductionDoorError(
    PRODUCTION_DOOR_ERRORS.MODE_UNSUPPORTED,
    `XUUX_PRODUCTION_DOOR=«${raw}» غيرُ مدعوم؛ المدعومُ: ${PRODUCTION_DOOR_MODES.join(', ')} (‏أو الغيابُ = مغلق).`,
  );
}

/**
 * يَحُلُّ مستودعاتِ المشاهدِ من مصدرٍ مُعلَن. لا مصدرَ افتراضيّاً.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ createPool?: typeof createPool }} [deps]
 * @returns {{ repositories: Record<string, unknown>, close: () => Promise<void>, source: string }}
 */
export function resolveDoorRepositories(env, deps = {}) {
  const declared = (env['XUUX_DOOR_REPOSITORIES'] ?? '').trim();
  if (declared === '') {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.REPOSITORIES_REQUIRED,
      'XUUX_DOOR_REPOSITORIES غيرُ مُعلَن: مشاهدُ البابِ تحتاجُ مصدراً مُعلَناً (‏postgres)، ولا تُقدَّمُ مستودعاتُ ذاكرةٍ فارغةٌ كأنّها بياناتُ الدولة.',
    );
  }
  if (declared !== 'postgres') {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.REPOSITORIES_UNSUPPORTED,
      `XUUX_DOOR_REPOSITORIES=«${declared}» غيرُ مدعوم؛ المدعومُ: postgres.`,
    );
  }
  const pool = (deps.createPool ?? createPool)({});
  return {
    repositories: /** @type {Record<string, unknown>} */ (
      /** @type {unknown} */ (createPostgresRepositories(pool))
    ),
    close: async () => {
      await pool.end();
    },
    source: 'postgres (DATABASE_URL)',
  };
}

/**
 * @typedef {object} ProductionSystemLike
 * @property {{ registry: Pick<import('../identity/agent-registry.mjs').AgentRegistry, 'get' | 'list' | 'register' | 'repository'>, enforcementPoint: unknown }} chain
 * @property {{ log: { append: (type: string, actor: string, data: Record<string, unknown>) => unknown } }} crown
 * @property {unknown} royalConsole
 */

/**
 * @typedef {{ id: string, actorId: string | null, role: string, enrollmentFile: string, reused: boolean, note: string }} DoorEnrollment
 */

/**
 * يكتبُ ملفَّ التسجيلِ — تسليمٌ خارجَ السلك (‏معرِّفُ الفاعلِ وموضعُ البابِ والعقد)، بلا مادّةِ مفتاحٍ ألبتّة.
 * الصيغةُ نفسُها التي يكتبُها `scripts/serve-state.mjs` ويقرأُها `clients/state-reader/read-state.mjs`.
 * @param {DoorEnrollment} entry
 * @param {string} doorOrigin
 * @param {string} contractFile
 */
function writeEnrollment(entry, doorOrigin, contractFile) {
  if (entry.actorId === null || entry.enrollmentFile === '') return;
  fs.writeFileSync(
    entry.enrollmentFile,
    `${JSON.stringify(
      {
        consumer: entry.id,
        actorId: entry.actorId,
        role: entry.role,
        doorOrigin,
        contract: contractFile,
        enrolledAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
}

/**
 * يُسجِّلُ المستهلِكينَ المُعلَنينَ بمفاتيحِهم العامّة — بلا تكرارٍ عبرَ إعادةِ التشغيل.
 * @param {{ policy: import('../api/gateway.mjs').ApiPolicy, registry: ProductionSystemLike['chain']['registry'], gateway: ApiGateway, env: NodeJS.ProcessEnv }} input
 * @returns {Promise<Array<DoorEnrollment>>}
 */
async function enrollConsumers({ policy, registry, gateway, env }) {
  const capabilities = [...new Set(policy.routes.map((route) => `action:${route.action}`))];
  /** @type {Array<DoorEnrollment>} */
  const enrolled = [];
  for (const consumer of policy.wire.consumers) {
    const keyFile = (env[consumer.publicKeyEnv] ?? '').trim();
    if (keyFile === '') {
      enrolled.push({
        id: consumer.id,
        actorId: null,
        role: consumer.role,
        enrollmentFile: '',
        reused: false,
        note: `غيرُ مُسجَّل: لا مفتاحَ مُعلَناً في ${consumer.publicKeyEnv}`,
      });
      continue;
    }
    /** @type {string} */
    let pem;
    try {
      pem = fs.readFileSync(keyFile, 'utf8');
    } catch (error) {
      throw new ProductionDoorError(
        PRODUCTION_DOOR_ERRORS.CONSUMER_KEY_UNREADABLE,
        `${consumer.publicKeyEnv} مُعلَنٌ ولا يُقرأ: ${keyFile} — ${/** @type {Error} */ (error).message}`,
      );
    }
    if (pem.includes('PRIVATE KEY')) {
      throw new ProductionDoorError(
        PRODUCTION_DOOR_ERRORS.CONSUMER_KEY_PRIVATE,
        `${consumer.publicKeyEnv} يحملُ مفتاحاً خاصّاً (${keyFile})؛ المُسجَّلُ عامٌّ وحدَه.`,
      );
    }
    const active = await registry.list('active');
    const existing = active.find((a) => a.name === consumer.name && a.role === consumer.role);
    const agent =
      existing ??
      (await registry.register({
        name: consumer.name,
        role: consumer.role,
        capabilities,
        kind: 'service',
      }));
    if (!gateway.registerPoPKey(agent.id, pem)) {
      throw new ProductionDoorError(
        PRODUCTION_DOOR_ERRORS.CONSUMER_KEY_REJECTED,
        `مفتاحُ المستهلِكِ ${consumer.id} لم يُقبَلْ من ${keyFile}.`,
      );
    }
    enrolled.push({
      id: consumer.id,
      actorId: agent.id,
      role: consumer.role,
      enrollmentFile: (env[consumer.enrollmentFileEnv] ?? '').trim(),
      reused: existing !== undefined,
      note: existing === undefined ? 'مُسجَّلٌ الآن' : 'مُعادٌ من السجلِّ الدائم',
    });
  }
  return enrolled;
}

/**
 * يفتحُ بابَ الإنتاجِ على نظامٍ مُقلَع — أو يُعيدُ `null` إن كانَ البابُ مغلقاً بالإعداد.
 *
 * الترتيبُ مقصود: كلُّ فحصٍ للإعدادِ يقعُ **قبلَ** لمسِ المستودعاتِ أو السجلِّ، وكلُّ فحصٍ لمادّةِ TLS يقعُ
 * قبلَ أيِّ `listen` — فلا يبقى منفذٌ مفتوحٌ نصفَ تركيب.
 * @param {{ system: ProductionSystemLike, env?: NodeJS.ProcessEnv, repositories?: Record<string, unknown> | null, configDir?: string, resolveRepositories?: typeof resolveDoorRepositories }} input
 * @returns {Promise<null | { server: import('node:https').Server, host: string, port: number, origin: string, enrolled: Array<DoorEnrollment>, source: string, close: () => Promise<void> }>}
 */
export async function openProductionDoor(input) {
  const env = input.env ?? process.env;
  if (productionDoorMode(env) === 'closed') return null;

  const system = input.system;
  if (
    system === null ||
    system === undefined ||
    typeof system.chain?.registry?.get !== 'function' ||
    system.chain.enforcementPoint === undefined ||
    system.crown?.log === undefined
  ) {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.SYSTEM_REQUIRED,
      'لا بابَ بلا نظامٍ إنتاجيٍّ مُقلَع: البابُ يُركَّبُ على السجلِّ ونقطةِ الإنفاذِ والديوانِ الإنتاجيّة.',
    );
  }

  const caFile = (env['STATE_TLS_CA_FILE'] ?? '').trim();
  if (caFile === '') {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.CLIENT_CA_REQUIRED,
      'STATE_TLS_CA_FILE غيرُ مُعلَن: بابُ الإنتاجِ TLS متبادلٌ إلزاماً، وبلا جهةِ إصدارٍ للعملاءِ لا يُتحقَّقُ من مُنادٍ.',
    );
  }
  const host = (env['XUUX_PRODUCTION_DOOR_HOST'] ?? '').trim();
  if (host === '') {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.HOST_REQUIRED,
      'XUUX_PRODUCTION_DOOR_HOST غيرُ مُعلَن: عنوانُ الربطِ قرارُ المُشغِّلِ لا افتراضٌ.',
    );
  }
  const apiPolicy = loadApiPolicy(input.configDir === undefined ? {} : { dir: input.configDir });
  const portRaw = (env[apiPolicy.wire.doorPortEnv] ?? '').trim();
  const port = portRaw === '' ? Number.NaN : Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ProductionDoorError(
      PRODUCTION_DOOR_ERRORS.PORT_INVALID,
      `${apiPolicy.wire.doorPortEnv}=«${portRaw}» ليس منفذاً مُعلَناً.`,
    );
  }

  // مصدرُ المشاهد: مُحقَنٌ (‏اختبار) أو مُعلَنٌ في البيئة. ومشهدُ `agents` من السجلِّ الإنتاجيِّ دائماً.
  let source = 'injected';
  /** @type {() => Promise<void>} */
  let closeRepositories = async () => {};
  /** @type {Record<string, unknown>} */
  let repositories;
  if (input.repositories !== undefined && input.repositories !== null) {
    repositories = input.repositories;
  } else {
    const resolved = (input.resolveRepositories ?? resolveDoorRepositories)(env);
    repositories = resolved.repositories;
    closeRepositories = resolved.close;
    source = resolved.source;
  }
  const composed = { ...repositories, agents: system.chain.registry.repository };
  // `WL-673`: فكُّ وصلِ الديوانِ بطبقةِ هذا الباب — يُنادى عندَ الإغلاقِ وعندَ كلِّ فشلٍ بعدَ الوصل.
  /** @type {() => void} */
  let detachConsole = () => undefined;

  const registry = system.chain.registry;
  const agents = {
    get: async (/** @type {string} */ id) =>
      /** @type {Record<string, unknown> | null} */ (await registry.get(id)),
  };
  const log = system.crown.log;
  try {
    const monitoringPolicy = loadMonitoringPolicy(
      input.configDir === undefined ? {} : { dir: input.configDir },
    );
    const monitor = new MonitorAgent({
      policy: monitoringPolicy,
      repositories: composed,
      agents: /** @type {never} */ (agents),
      log: /** @type {never} */ (log),
      ...(input.configDir === undefined ? {} : { dir: input.configDir }),
    });
    const gateway = new ApiGateway({
      policy: apiPolicy,
      log: /** @type {never} */ (log),
      agents: /** @type {never} */ (agents),
      monitor: /** @type {never} */ (monitor),
      enforcementPoint: /** @type {never} */ (system.chain.enforcementPoint),
      requirePoP: true,
      env,
    });
    const enrolled = await enrollConsumers({ policy: apiPolicy, registry, gateway, env });
    // `WL-673`: مشاهدُ الديوانِ تُقرأُ من الطبقةِ نفسِها التي يخدمُها الباب — بجلستِها وحدِّها وتفويضِها.
    const royal = /** @type {{ attachGateway?: (g: unknown) => () => void } | null} */ (
      system.royalConsole ?? null
    );
    if (royal !== null) {
      if (typeof royal.attachGateway !== 'function') {
        throw new ProductionDoorError(
          PRODUCTION_DOOR_ERRORS.CONSOLE_UNATTACHABLE,
          'الديوانُ الإنتاجيُّ لا يقبلُ وصلَ طبقةِ الواجهة؛ ولا يُفتَحُ بابٌ تُرَدُّ مشاهدُ ديوانِه كلُّها.',
        );
      }
      detachConsole = royal.attachGateway(gateway);
    }
    const server = createSecureStateServer({
      gateway: /** @type {never} */ (gateway),
      console: /** @type {never} */ (system.royalConsole ?? null),
      webDir: null,
      routes: compileRoutes({ policy: apiPolicy }),
      commandRoutes: compileCommandRoutes(),
      sessionRoute: compileSessionRoute({ policy: apiPolicy }),
      requestClientCertificate: true,
      env,
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    });
    const address = server.address();
    const boundPort = typeof address === 'object' && address !== null ? address.port : port;
    // الأصلُ يُبنى من أجزائه لا من نصٍّ مكتوب: `guard:inference` (‏I8) يرفضُ كلَّ عنوانٍ مكتوبٍ في
    // `src/`، وهذا عنوانُ البابِ نفسِه لا مزوّد — و`url.format` يُحيطُ IPv6 بالأقواسِ كما يلزم.
    const doorOrigin = formatUrl({
      protocol: 'https',
      slashes: true,
      hostname: host,
      port: boundPort,
    });
    try {
      for (const entry of enrolled)
        writeEnrollment(entry, doorOrigin, apiPolicy.wire.contract.file);
    } catch (error) {
      // تسليمٌ لم يُكتَبْ ⇒ لا بابَ نصفَ مُسلَّم: يُغلَقُ المنفذُ قبلَ رفعِ الخطأ.
      await new Promise((resolve) => server.close(() => resolve(undefined)));
      throw error;
    }
    return {
      server,
      host,
      port: boundPort,
      origin: doorOrigin,
      enrolled,
      source,
      close: async () => {
        await new Promise((resolve) => server.close(() => resolve(undefined)));
        server.closeAllConnections?.();
        detachConsole();
        await closeRepositories();
      },
    };
  } catch (error) {
    detachConsole();
    await closeRepositories();
    throw error;
  }
}
