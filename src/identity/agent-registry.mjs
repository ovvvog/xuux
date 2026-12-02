import { randomUUID } from 'node:crypto';
import { AGENT_SPEC } from '../persistence/entities.mjs';
import { loadCapabilityCatalog } from './capability-catalog.mjs';
import { IncidentSeverity } from './incident-register.mjs';

/**
 * سجل الوكلاء — صار **دائماً** في الخطوة `M3.05`.
 *
 * كان هذا السجل `Map` في الذاكرة: كل وكيل وشهادته يُمحى بإعادة التشغيل، فتُقرأ
 * دولةٌ فيها مئة وكيل مُصرَّح كأنها دولة فارغة. صار المخزن **مستودعاً** يُمرَّر من
 * الخارج (`repository`)، وله تطبيقان بنفس العقد: `createPostgresRepository`
 * للتشغيل، و`createMemoryRepository` للاختبار السريع.
 *
 * **ثمنُ الاستمرارية معلن:** كل عملية صارت `async`، لأن الكتابة في قاعدة لا تكون
 * متزامنة. ومن استدعى `register` بلا `await` أخذ وعداً لا سجلاً — وهذا ما يمنعه
 * `typecheck` عند المستدعي.
 *
 * وحقول السجل لم تُبتَر لتناسب جدولاً: الجدول هو الذي وُسِّع في الهجرة `0002`
 * ليحمل الدور والمالك والشهادة، لأن المخطَّط الأول كُتب قبل أن يُوصَل بسجل.
 */

/**
 * حالة الوكيل، مشتقة من الكائن المُجمَّد فلا تنحرف عنه.
 * @typedef {(typeof AgentState)[keyof typeof AgentState]} AgentStateValue
 */

/**
 * نوع الوكيل: آدميٌّ أو خدمةٌ أو ذاتيُّ التشغيل. القيمة الافتراضية `autonomous`
 * لأن هذا ما تسجّله الدولة اليوم، والإعلان أوضح من افتراضٍ مستور في القاعدة.
 * @typedef {'human' | 'service' | 'autonomous'} AgentKindValue
 */

/**
 * سجل وكيل كما يعود من المستودع. `createdAt` و`stateChangedAt` كائنا `Date` من
 * القاعدة لا نصّان، و`version` هو نسخة القفل المتفائل يديرها المستودع.
 * @typedef {object} AgentRecord
 * @property {string} id
 * @property {string} name
 * @property {string} role
 * @property {string} owner - الجهة المسؤولة عن الوكيل
 * @property {AgentKindValue} kind
 * @property {string[]} capabilities
 * @property {import('../root-of-trust/identity.mjs').Certificate} certificate
 * @property {AgentStateValue} state
 * @property {number} version
 * @property {Date} createdAt
 * @property {Date} updatedAt
 * @property {string | null} stateReason - سبب آخر انتقال؛ إلزامي في الحالات العقابية
 * @property {Date | null} stateChangedAt
 */

/**
 * عقد المستودع الذي يحتاجه هذا السجل — التطبيقان يستوفيانه.
 * @typedef {object} AgentRepository
 * @property {(record: Record<string, unknown>) => Promise<Record<string, unknown>>} insert
 * @property {(id: string) => Promise<Record<string, unknown> | null>} findById
 * @property {(query?: { filter?: Record<string, unknown>, limit?: number }) => Promise<Array<Record<string, unknown>>>} list
 * @property {(filter?: Record<string, unknown>) => Promise<number>} count
 * @property {(id: string, expectedVersion: number, patch: Record<string, unknown>) => Promise<Record<string, unknown>>} update
 */

export const AgentState = Object.freeze({
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  // الحجر الصحّي (M6.09) حالةٌ مفصولة عن التعليق: التعليق قرارٌ إداري،
  // والحجر عزلٌ تلقائي على شذوذ مقيس. خلطهما يُضيّع الفرق في المراجعة.
  // والقيمة مقبولة أصلاً في قيد القاعدة (الهجرة 0002) فلا تحتاج هجرةً جديدة.
  QUARANTINED: 'quarantined',
  REVOKED: 'revoked',
  RETIRED: 'retired',
});

/** الحالات العقابية التي لا تُعلن بلا سبب مسجَّل (نفس قيد القاعدة). */
const PUNITIVE = new Set([AgentState.SUSPENDED, 'quarantined', AgentState.REVOKED]);

// القدرات المحرَّمة **صارت بياناتٍ** في `config/capabilities.yaml` (‏M6.03). كانت
// هنا `new Set` بثلاث قيم: من أضاف محرَّماً رابعاً عدّل كوداً، ومن منح قدرةً بعد
// التسجيل لم يمرّ بهذا الفحص أصلاً. والكتالوج يُمرَّر أو يُحمَّل من الملف، ولا
// يوجد مسارٌ ثالث يسقط إلى مجموعة فارغة — كتالوج محرَّماتٍ فارغ يعني السماح بكل
// شيء، وذلك أسوأ من التوقّف.

/**
 * حوّل صفّ المستودع إلى سجل وكيل. الفحص هنا ليس تجميلاً: من قرأ صفّاً من قاعدة
 * قد كتب فيها غيرُ هذا الكود، فالتضييق يجعل الفساد خطأً مُسمّى لا انحرافاً صامتاً.
 * @param {Record<string, unknown>} row
 * @returns {AgentRecord}
 */
function toAgent(row) {
  const certificate = row['certificate'];
  if (typeof certificate !== 'object' || certificate === null) {
    throw new Error('AGENT_RECORD_CORRUPT_CERTIFICATE');
  }
  return /** @type {AgentRecord} */ (/** @type {unknown} */ (Object.freeze({ ...row })));
}

export class AgentRegistry {
  /**
   * الاعتماديات اختيارية في النوع لأن التوقيع يقبل الاستدعاء بلا وسائط ويردّ
   * بخطأ مُسمّى `AGENT_REGISTRY_DEPENDENCY_MISSING`؛ التحقّق بعده يضيّق النوع.
   * @param {{ ca?: import('../root-of-trust/identity.mjs').CertificateAuthority, log?: import('../root-of-trust/event-log.mjs').EventLog, repository?: AgentRepository, maxAgents?: number, catalog?: import('./capability-catalog.mjs').CapabilityCatalog, grants?: import('./capability-grants.mjs').CapabilityGrantLedger | null, incidents?: import('./incident-register.mjs').IncidentRegister | null }} [deps]
   */
  constructor({
    ca,
    log,
    repository,
    maxAgents = 100000,
    catalog,
    grants = null,
    incidents = null,
  } = {}) {
    if (!ca || !log || !repository) throw new Error('AGENT_REGISTRY_DEPENDENCY_MISSING');
    this.ca = ca;
    this.log = log;
    /** @type {AgentRepository} */
    this.repository = repository;
    this.maxAgents = maxAgents;
    // الكتالوج يُحمَّل من الملف إن لم يُمرَّر: المستدعي القديم لا يتغيّر، والحدّ
    // يبقى نافذاً — لا يوجد استدعاء يُنتج سجلاً بلا محرَّمات.
    this.catalog = catalog ?? loadCapabilityCatalog();
    this.grants = grants;
    this.incidents = incidents;
  }

  /**
   * مواصفة السجل التي يُبنى عليها مستودعه — تُصدَّر كي لا يخترعها المستدعي.
   * @returns {import('../persistence/entities.mjs').EntitySpec}
   */
  static get spec() {
    return AGENT_SPEC;
  }

  /**
   * يسجّل وكيلاً ويُصدر له شهادة. القدرات المحرّمة تُرفض قبل الإصدار لا بعده،
   * فلا تُوجد شهادة لقدرة ممنوعة ولو للحظة. والحصّة تُقرأ من المستودع لا من عدّاد
   * في الذاكرة، فإعادة التشغيل لا تُصفّر الحدّ.
   * @param {{ name: string, role: string, capabilities?: string[], owner?: string, kind?: AgentKindValue }} spec
   * @returns {Promise<AgentRecord>}
   */
  async register({ name, role, capabilities = [], owner = 'crown', kind = 'autonomous' }) {
    if (!name || !role) throw new Error('AGENT_IDENTITY_REQUIRED');
    if ((await this.repository.count()) >= this.maxAgents) throw new Error('AGENT_QUOTA_EXCEEDED');
    const banned = capabilities.filter((x) => this.catalog.forbidden.has(x));
    if (banned.length > 0) {
      // تُفتح حادثة ويُسجَّل الحدث قبل رفع الخطأ (‏M6.03): طلبُ قدرةٍ محرَّمة عند
      // التسجيل واقعةٌ تُراجَع، لا خطأً يُعاد المحاولة بعده بلا أثر.
      if (this.incidents !== null) {
        this.incidents.open({
          type: 'forbidden-capability',
          subject: owner,
          severity: IncidentSeverity.CRITICAL,
          detail: { capabilities: banned, requestedName: name, requestedRole: role },
        });
      }
      this.log.append('capability.register.forbidden', owner, { capabilities: banned, role });
      throw new Error('FORBIDDEN_CAPABILITY');
    }
    const id = 'agent:' + randomUUID();
    // `WL-303`: في الإنتاجِ لا مفتاحَ خاصَّ في الذاكرة، فالإصدارُ عبرَ التوكن.
    const certificate =
      typeof (/** @type {{ issueAsync?: unknown }} */ (this.ca).issueAsync) === 'function'
        ? await /** @type {any} */ (this.ca).issueAsync(id, role, capabilities)
        : this.ca.issue(id, role, capabilities);
    const row = await this.repository.insert({
      id,
      name,
      role,
      owner,
      kind,
      capabilities: [...capabilities],
      // الشهادة تُخزَّن كبياناتٍ لا كمرجع: `JSON.parse(JSON.stringify(...))` يقطع
      // أي مرجع للكائن الأصلي، فمن عدّل شهادته بعد التسجيل لم يعدّل المخزون.
      certificate: JSON.parse(JSON.stringify(certificate)),
      state: AgentState.ACTIVE,
    });
    // **WL-665 (‏`LIVE-26`):** القيدُ المختومُ هو مخزنُ الهويّةِ الدائم — يحملُ كلَّ ما
    // يُعيدُ بناءَ السجلِّ بعدَ إعادةِ التشغيلِ (‏الاسمُ والمالكُ والنوعُ والشهادةُ
    // العامّةُ)، فلا كاتبَ ثانٍ في الجذرِ ولا ملفَّ حالةٍ خارجَ البصمة. الشهادةُ بلا
    // مفتاحٍ خاصٍّ (‏المفتاحُ في التوكن)، والجسمُ مختومٌ بـ AEAD في الإنتاج.
    this.log.append('agent.registered', owner, {
      id,
      role,
      capabilities,
      name,
      owner,
      kind,
      certificate: JSON.parse(JSON.stringify(certificate)),
    });
    // `WL-303`: على السجلِّ المختومِ يُنتظَرُ ختمُ القيدِ قبلَ إعلانِ الوكيل.
    const sealed = /** @type {{ flush?: () => Promise<void> }} */ (this.log);
    if (typeof sealed.flush === 'function') await sealed.flush();
    return toAgent(row);
  }

  /**
   * ينقل الوكيل إلى حالة أخرى. الملغى لا يُعاد تفعيله، وإلغاء الوكيل يُلغي
   * شهادته في نفس العملية فلا تبقى شهادة سارية لوكيل ملغى.
   *
   * والسبب صار **إلزامياً في الحالات العقابية** (تعليق أو حجْر أو إلغاء): قيد
   * القاعدة `agents_punitive_has_reason` يرفض غيره، وقرارٌ عقابي بلا سبب مسجَّل
   * لا يُراجع. وهذا **تضييقٌ في السلوك** كان السجل قبله يقبل التعليق بلا سبب.
   * @param {string} id
   * @param {AgentStateValue} state
   * @param {string} [reason]
   * @returns {Promise<AgentRecord>}
   */
  async transition(id, state, reason) {
    const row = await this.repository.findById(id);
    if (row === null) throw new Error('AGENT_NOT_FOUND');
    const current = toAgent(row);
    if (!Object.values(AgentState).includes(state)) throw new Error('INVALID_AGENT_STATE');
    if (current.state === AgentState.REVOKED && state !== AgentState.REVOKED)
      throw new Error('REVOKED_AGENT_IMMUTABLE');
    const punitive = PUNITIVE.has(state);
    const hasReason = typeof reason === 'string' && reason.trim() !== '';
    if (punitive && !hasReason) throw new Error('AGENT_PUNITIVE_REASON_REQUIRED');
    const updated = await this.repository.update(id, current.version, {
      state,
      stateReason: hasReason && punitive ? reason : null,
      stateChangedAt: new Date(),
    });
    if (state === AgentState.REVOKED) {
      // `D6` (‏`WL-326`): في جذرِ الإنتاجِ السحبُ عبرَ الحاجزِ ويُنتظَرُ دوامُه.
      if (typeof this.ca.revokeAsync === 'function') {
        await this.ca.revokeAsync(current.certificate.id, reason ?? 'agent revoked');
      } else {
        this.ca.revoke(current.certificate.id, reason ?? 'agent revoked');
      }
    }
    // إبطال الهوية أو تعليقها يسحب المنح المؤقّتة معها (‏M6.01/‏M6.02): وإلا بقيت
    // قدرةٌ ممنوحة لهويةٍ لا تعمل، تعود بمجرّد إعادة تفعيلها بلا قرار جديد.
    if (this.grants !== null && PUNITIVE.has(state)) {
      this.grants.revokeAllFor(id, reason ?? `agent ${state}`);
    }
    this.log.append(`agent.${state}`, 'crown', { id, reason });
    // **WL-665 (‏`LIVE-26`):** الانتقالُ يُعلَنُ بعدَ ختمِ قيدِه لا قبلَه — فحجرٌ أُعلِنَ
    // ثمّ ماتَت العمليّةُ قبلَ الختمِ لا يُستعادُ بعدَها وكيلاً نشطاً.
    const sealed = /** @type {{ flush?: () => Promise<void> }} */ (this.log);
    if (typeof sealed.flush === 'function') await sealed.flush();
    return toAgent(updated);
  }

  /**
   * يُعيدُ بناءَ السجلِّ من شاهدٍ مختومٍ (‏`agentsFromSealedLog`) عندَ الإقلاع — **WL-665**
   * (‏`LIVE-26`). لا يَكتبُ قيداً ولا يُصدِرُ شهادة: الوكلاءُ وحالاتُهم كانوا في السجلِّ
   * المختومِ، والإعادةُ تقرأُهم فقط. ويُرفَضُ على مستودعٍ غيرِ فارغٍ: إعادةٌ فوقَ حالةٍ
   * قائمةٍ تخلطُ مصدرَينِ للحقيقة.
   *
   * @param {ReadonlyArray<{ id: string, name: string, role: string, owner: string, kind: AgentKindValue, capabilities: string[], certificate: object, state: AgentStateValue, reason: string | null }>} witnessed
   * @returns {Promise<number>} عددُ الوكلاءِ المُعادين
   */
  async restore(witnessed) {
    if ((await this.repository.count()) !== 0) throw new Error('AGENT_REGISTRY_RESTORE_NOT_EMPTY');
    for (const agent of witnessed) {
      if (!Object.values(AgentState).includes(agent.state)) {
        throw new Error('INVALID_AGENT_STATE');
      }
      const row = await this.repository.insert({
        id: agent.id,
        name: agent.name,
        role: agent.role,
        owner: agent.owner,
        kind: agent.kind,
        capabilities: [...agent.capabilities],
        certificate: JSON.parse(JSON.stringify(agent.certificate)),
        state: AgentState.ACTIVE,
      });
      if (agent.state !== AgentState.ACTIVE) {
        const punitive = PUNITIVE.has(agent.state);
        await this.repository.update(agent.id, /** @type {number} */ (row['version']), {
          state: agent.state,
          stateReason: punitive ? agent.reason : null,
          stateChangedAt: new Date(),
        });
      }
    }
    return witnessed.length;
  }

  /**
   * @param {string} id
   * @returns {Promise<AgentRecord | null>}
   */
  async get(id) {
    const row = await this.repository.findById(id);
    return row === null ? null : toAgent(row);
  }

  /**
   * @param {AgentStateValue} [state] - إن غابت أُرجع كل الوكلاء
   * @returns {Promise<AgentRecord[]>}
   */
  async list(state) {
    const rows = await this.repository.list(state === undefined ? {} : { filter: { state } });
    return rows.map((row) => toAgent(row));
  }
}
