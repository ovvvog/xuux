#!/usr/bin/env python3
"""DOC-26 (WL-647): «آخر تحديث» dashboard lines in PROJECT_STATUS.md that existed on the first-parent history of <ref>
and are absent from <ref>. Uses the guard's own rule (scripts/lib/project-state.mjs statusRecords: a line that
starts with exactly 'آخر تحديث:'; its id is the first WL-NNN in it).

usage: python3 docs/ops/evidence/doc26_status_lines.py origin/main out.json

For each lost line: the first commit that carried it, the first-parent commit that dropped it, its id, whether a
work-log entry with that id exists on <ref> (a line without an id is owned by the top entry of the commit that
first carried it), and whether it was dropped under the one-line-replaced convention (the dropping commit's top
work-log entry is ≤ WL-244: WL-244 itself replaced WL-243's line, then started accumulating). Also counts drop
*events* per first-parent transition."""
import subprocess, re, sys, json
ref, out = sys.argv[1], sys.argv[2]
S, W = 'PROJECT_STATUS.md', 'docs/roadmap/05-work-log.md'
def git(*a): return subprocess.run(['git', *a], capture_output=True, text=True, errors='replace').stdout
ID = re.compile(r'WL-\d{3}')
HDR = re.compile(r'^### .*?\b(WL-\d{3})\b')
def lines(c): return [l for l in git('show', f'{c}:{S}').split('\n') if l.startswith('آخر تحديث:')]
def top_id(c):
    for l in git('show', f'{c}:{W}').split('\n'):
        m = HDR.match(l)
        if m: return m.group(1)
    return None
commits = git('rev-list', '--first-parent', '--reverse', ref).split()
first_seen, dropped_at, prev, events = {}, {}, None, 0
for c in commits:
    cur = lines(c)
    if not cur and prev is None: continue
    for l in cur: first_seen.setdefault(l, c)
    if prev is not None:
        cs = set(cur)
        for l in prev:
            if l not in cs:
                events += 1
                dropped_at.setdefault(l, c)
    prev = cur
head = set(lines(ref))
head_ids = {m.group(1) for m in map(HDR.match, git('show', f'{ref}:{W}').split('\n')) if m}
rows = []
for l, c in first_seen.items():
    if l in head: continue
    d = dropped_at.get(l)
    t = top_id(d) if d else None
    m = ID.search(l)
    i = m.group(0) if m else None
    owner = i or top_id(c)
    rows.append({'id': i, 'owner': owner, 'first': c[:8], 'dropped_by': d[:8] if d else None, 'drop_top_entry': t,
                 'one_line_convention': bool(t) and int(t[3:]) <= 244, 'owner_entry_on_ref': owner in head_ids,
                 'line': l[:160]})
pre = [r for r in rows if r['one_line_convention']]
post = [r for r in rows if not r['one_line_convention']]
summary = {'ref': git('rev-parse', ref).strip(), 'first_parent_commits': len(commits), 'distinct_lines_ever': len(first_seen),
           'lines_on_ref': len(head), 'lost_distinct': len(rows), 'lost_one_line_convention': len(pre),
           'one_line_distinct_ids': len({r['id'] for r in pre if r['id']}), 'one_line_without_id': sum(1 for r in pre if r['id'] is None),
           'one_line_owner_without_entry': sorted({str(r['owner']) for r in pre if not r['owner_entry_on_ref']}),
           'lost_after': [r['id'] for r in post], 'drop_events': events}
json.dump({'summary': summary, 'rows': rows}, open(out, 'w'), ensure_ascii=False, indent=1)
print(json.dumps(summary, ensure_ascii=False))
