// WL-674 — قاعدةُ بقاءِ التاريخِ لخطّافِ pre-push (‏فجوةٌ مقيسةٌ في WL-673: الخطّافُ لا يقيسُ ما يقيسُه CI).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  integrationBranches,
  pickHistoryBase,
  resolveForRepo,
} from '../../scripts/lib/push-history-base.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

test('فروعُ التكاملِ من ci.yml الفعليّ: on.push.branches بلا main — wl-532-533-integration', () => {
  const text = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.deepEqual(integrationBranches(text), ['wl-532-533-integration']);
  assert.deepEqual(integrationBranches('on:\n  pull_request:\n'), []);
  assert.deepEqual(integrationBranches('on:\n  push:\n    branches: [main]\n'), []);
});

test('pickHistoryBase: الصريحُ يُحترَم، ثمّ أوّلُ مرشّحٍ موجودٍ وسلفٍ، وإلا null', () => {
  const yes = () => true;
  const no = () => false;
  assert.equal(
    pickHistoryBase({ explicit: 'origin/x', candidates: ['a'], exists: yes, isAncestor: yes }),
    'origin/x',
  );
  assert.equal(
    pickHistoryBase({ explicit: '', candidates: ['a'], exists: yes, isAncestor: yes }),
    'origin/a',
  );
  assert.equal(
    pickHistoryBase({ explicit: undefined, candidates: ['a'], exists: no, isAncestor: yes }),
    null,
  );
  assert.equal(
    pickHistoryBase({ explicit: undefined, candidates: ['a'], exists: yes, isAncestor: no }),
    null,
  );
  assert.equal(
    pickHistoryBase({ candidates: ['a', 'b'], exists: (r) => r === 'origin/b', isAncestor: yes }),
    'origin/b',
  );
});

test('مستودعٌ حقيقيّ: فرعٌ فوقَ التكاملِ ⇒ origin/<integration>؛ فرعٌ فوقَ main وحدَه ⇒ لا شيء', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wl674-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  delete env['GIT_DIR'];
  delete env['GIT_WORK_TREE'];
  delete env['PROJECT_STATE_HISTORY_BASE'];
  /** @param {string} cwd @param {string[]} args */
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remote], { env });
  mkdirSync(work);
  g(work, 'init', '-q', '-b', 'main');
  mkdirSync(path.join(work, '.github/workflows'), { recursive: true });
  writeFileSync(
    path.join(work, '.github/workflows/ci.yml'),
    'on:\n  push:\n    branches: [main, integ]\n',
  );
  g(work, 'add', '.');
  g(work, 'commit', '-q', '-m', 'base');
  g(work, 'remote', 'add', 'origin', remote);
  g(work, 'push', '-q', 'origin', 'main');
  g(work, 'checkout', '-q', '-b', 'integ');
  writeFileSync(path.join(work, 'i.txt'), 'i');
  g(work, 'add', '.');
  g(work, 'commit', '-q', '-m', 'integ');
  g(work, 'push', '-q', 'origin', 'integ');
  g(work, 'fetch', '-q', 'origin');

  const saved = process.env['PROJECT_STATE_HISTORY_BASE'];
  delete process.env['PROJECT_STATE_HISTORY_BASE'];
  try {
    g(work, 'checkout', '-q', '-b', 'feat');
    writeFileSync(path.join(work, 'f.txt'), 'f');
    g(work, 'add', '.');
    g(work, 'commit', '-q', '-m', 'feat');
    assert.equal(resolveForRepo(work), 'origin/integ', 'فرعٌ فوقَ التكامل');

    g(work, 'checkout', '-q', '-b', 'onmain', 'origin/main');
    assert.equal(resolveForRepo(work), null, 'فرعٌ فوقَ main وحدَه: لا قاعدةَ تكامل');

    process.env['PROJECT_STATE_HISTORY_BASE'] = 'origin/main';
    assert.equal(resolveForRepo(work), 'origin/main', 'الصريحُ يُحترَم');
  } finally {
    if (saved === undefined) delete process.env['PROJECT_STATE_HISTORY_BASE'];
    else process.env['PROJECT_STATE_HISTORY_BASE'] = saved;
  }
});

test('الخطّافُ يمرّرُ القاعدةَ إلى guard:project-state وحدَه ولا يصدّرُها (‏انحدار: تصديرُها أسقطَ اختباراتِ الحاجز)', () => {
  const hook = readFileSync(path.join(ROOT, 'scripts/hooks/pre-push'), 'utf8');
  const code = hook
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n');
  const resolve = code.indexOf('node scripts/lib/push-history-base.mjs');
  const guard = code.indexOf(
    'PROJECT_STATE_HISTORY_BASE="$HISTORY_BASE" npm run --silent guard:project-state',
  );
  assert.ok(resolve > 0 && guard > resolve, 'حلٌّ ثمّ تمريرٌ إلى الحاجزِ في السطرِ نفسِه');
  assert.doesNotMatch(code, /export\s+PROJECT_STATE_HISTORY_BASE/, 'لا تصديرَ إلى بيئةِ validate');
  assert.doesNotMatch(code, /^\s*PROJECT_STATE_HISTORY_BASE=/m, 'لا إسنادَ يبقى في بيئةِ الخطّاف');
});
