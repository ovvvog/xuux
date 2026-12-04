// LIVE-82: يسجّلُ تشغيلَ CI واحداً بدليله: المعرّف، الرأس، النتيجة، زمنُ backup-restore.test.mjs (‏استدعاؤه المستقلّ، مهلة 240 ث)،
// ومجموعُ وأقصى زمنِ اختباراتِ الملفّاتِ الأربعةِ المقسومة (‏بعناوينِها من المصدرِ على الرأس)، ونتيجةُ اختبارَي SUP-06.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire('/home/user/workspace/xuux/package.json');
const espree = require('espree');
const [, , runId] = process.argv;
const sh = (c, a, o = {}) =>
  execFileSync(c, a, {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    cwd: '/home/user/workspace/xuux',
    ...o,
  });
const meta = JSON.parse(
  sh('gh', [
    'run',
    'view',
    runId,
    '--json',
    'databaseId,headSha,conclusion,event,status,createdAt,updatedAt,attempt,url',
  ]),
);
const log = sh('gh', ['run', 'view', runId, '--log'])
  .split('\n')
  .map((l) =>
    l
      .split('\t')
      .slice(2)
      .join('\t')
      .replace(/^\S+Z /, ''),
  );
sh('git', ['fetch', '-q', 'origin', meta.headSha]);
const titles = (file) => {
  const src = sh('git', ['show', `${meta.headSha}:${file}`]);
  const out = [];
  const walk = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'test') {
      const a = n.arguments[0];
      if (a?.type === 'Literal') out.push(a.value);
      else if (a?.type === 'TemplateLiteral') {
        const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        out.push(new RegExp('^' + a.quasis.map((q) => esc(q.value.cooked)).join('.+?') + '$', 'u'));
      } else out.push(null);
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object' && k !== 'parent') walk(v);
    }
  };
  walk(espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module' }));
  return out;
};
// أوّلُ ظهورٍ فقط (‏السجلُّ يطبعُ ملخّصاً مكرّراً)
const topLevel = new Map();
for (let i = 0; i < log.length; i += 1) {
  const m = /^(ok|not ok) \d+ - (.*?)( # SKIP.*)?$/u.exec(log[i]);
  if (!m || topLevel.has(m[2])) continue;
  let d = null;
  for (let j = i + 1; j < Math.min(i + 12, log.length); j += 1) {
    const dm = /^\s+duration_ms: ([\d.]+)/u.exec(log[j]);
    if (dm) {
      d = Number(dm[1]);
      break;
    }
  }
  topLevel.set(m[2], { ok: m[1] === 'ok', skip: Boolean(m[3]), d });
}
const fam = [
  'backup-staging',
  'restore-fence-guard',
  'backup-content-digest',
  'backup-digest-coverage',
].map((f) => {
  const ts = titles(`tests/persistence/${f}.test.mjs`);
  const found = [];
  for (const t of ts) {
    if (t instanceof RegExp)
      for (const [k, v] of topLevel) {
        if (t.test(k)) found.push(v);
      }
    else if (t !== null && topLevel.has(t)) found.push(topLevel.get(t));
  }
  return {
    file: f,
    calls: ts.length,
    unparsed: ts.filter((t) => t === null).length,
    tests: found.length,
    failed: found.filter((h) => !h.ok).length,
    skipped: found.filter((h) => h.skip).length,
    sumS: +(found.reduce((s, h) => s + (h.d ?? 0), 0) / 1000).toFixed(1),
    maxS: +(Math.max(0, ...found.map((h) => h.d ?? 0)) / 1000).toFixed(1),
  };
});
// استدعاءُ backup-restore المستقلّ: أوّلُ ملخّصٍ بعدَ ملخّصِ الحزمة، عددُه 26
let br = null;
for (let i = 0; i < log.length; i += 1) {
  const m = /^# tests (\d+)$/u.exec(log[i]);
  if (m && Number(m[1]) < 100) {
    for (let j = i; j < i + 10; j += 1) {
      const dm = /^# duration_ms ([\d.]+)/u.exec(log[j] ?? '');
      const fm = /^# fail (\d+)/u.exec(log[j] ?? '');
      if (fm) br = { ...(br ?? {}), fail: Number(fm[1]) };
      if (dm) {
        br = { ...br, tests: Number(m[1]), s: +(Number(dm[1]) / 1000).toFixed(1) };
        break;
      }
    }
  }
  if (br?.s !== undefined && log[i]?.startsWith('# duration_ms')) {
    /* أخذُ الأخيرِ في الخطوة */
  }
}
const sup06 = titles('tests/fence/l75-worker-send.test.mjs')
  .filter((t) => typeof t === 'string' && t.includes('SUP-06'))
  .map((t) => ({ t: String(t).slice(0, 60), r: topLevel.get(t) ?? null }));
const brFile = {
  tests: br?.tests,
  fail: br?.fail,
  s: br?.s,
  limitS: 240,
  marginPct: br?.s ? +(100 * (1 - br.s / 240)).toFixed(1) : null,
};
const c1 =
  brFile.tests === 26 &&
  brFile.fail === 0 &&
  brFile.marginPct >= 25 &&
  fam.reduce((n, f) => n + f.tests, 0) === 62 &&
  fam.every((f) => f.unparsed === 0 && f.failed === 0 && f.skipped === 0 && f.sumS <= 90);
const c2 = sup06.length === 2 && sup06.every((x) => x.r?.ok && !x.r.skip);
console.log(
  JSON.stringify(
    {
      ...meta,
      backupRestore: brFile,
      family: fam,
      sup06,
      familyTests: fam.reduce((n, f) => n + f.tests, 0),
      criterion1: c1,
      criterion2: c2,
      green: meta.conclusion === 'success' && c1 && c2,
    },
    null,
    1,
  ),
);
