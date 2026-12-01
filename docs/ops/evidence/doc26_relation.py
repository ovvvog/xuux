#!/usr/bin/env python3
"""DOC-26 (WL-647): proves 49 = 46 + 3 and 46 = 44 + 2 from tool output, not from prose.

usage:
  python3 docs/ops/evidence/doc26_recount.py origin/main /tmp/rc-main.json        # a5af34f5 ⇒ 49
  python3 docs/ops/evidence/doc26_recount.py 2705dd51 /tmp/rc-wl335.json          # WL-335 merge on main ⇒ 46
  python3 docs/ops/evidence/doc26_relation.py /tmp/rc-main.json /tmp/rc-wl335.json

Reads, besides the two JSON files: the 44-row table of docs/ops/doc26-per-entry-review-2026-11-30.md,
config/work-log-ids.yaml (restored_entries, history_amendments) and the per-entry table of
docs/decisions/WL-647-doc26-editorial-decisions.md (every one of the 49 must have exactly one decision row).
Exit 1 on any failed assertion."""
import json, re, sys
import yaml

def changed(p):
    d = json.load(open(p))
    return {k for k, v in d.items() if v['status'] == 'CHANGED'}, {k for k, v in d.items() if v['status'] == 'MISSING'}

def ids_in_table(path, start, stop):
    text = open(path, encoding='utf-8').read()
    body = text.split(start, 1)[1].split(stop, 1)[0]
    rows = re.findall(r'^\| `(WL-\d{3})` \|', body, re.M)
    return rows

r49, miss49 = changed(sys.argv[1])
r46, miss46 = changed(sys.argv[2])
p44 = ids_in_table('docs/ops/doc26-per-entry-review-2026-11-30.md', '## الجدول', '**المجموع')
cfg = yaml.safe_load(open('config/work-log-ids.yaml', encoding='utf-8'))
restored = {e['id'] for e in cfg.get('restored_entries') or []}
amended = {e['id'] for e in cfg.get('history_amendments') or []}
dec = ids_in_table('docs/decisions/WL-647-doc26-editorial-decisions.md', '<!-- doc26-decisions:start -->', '<!-- doc26-decisions:end -->')
late = {'WL-377', 'WL-384', 'WL-424'}
fails = 0
def check(ok, msg):
    global fails
    print(('✅ ' if ok else '❌ ') + msg)
    fails += 0 if ok else 1
fmt = lambda s: ' '.join(sorted(s, key=lambda x: int(x[3:]))) or '∅'
check(len(r49) == 49 and not miss49, f'origin/main: {len(r49)} changed, missing={fmt(miss49)}')
check(len(r46) == 46 and not miss46, f'WL-335 merge (2705dd51): {len(r46)} changed, missing={fmt(miss46)}')
check(r46 <= r49, f'46 ⊂ 49 (46 − 49 = {fmt(r46 - r49)})')
check(r49 - r46 == late, f'49 − 46 = {fmt(r49 - r46)}')
check(late <= amended, f'{fmt(late)} declared in history_amendments')
check(not (r46 & amended), f'none of the 46 in history_amendments ({fmt(r46 & amended)})')
check(len(p44) == 44 and len(set(p44)) == 44, f'per-entry review table: {len(p44)} rows, {len(set(p44))} unique')
check(set(p44) <= r46, f'44 ⊂ 46 (44 − 46 = {fmt(set(p44) - r46)})')
check(r46 - set(p44) == {'WL-115', 'WL-331'}, f'46 − 44 = {fmt(r46 - set(p44))}')
check('WL-115' in restored, 'WL-115 in restored_entries (WL-335)')
check(len(dec) == len(set(dec)) and set(dec) == r49,
      f'decision table covers the 49 exactly once ({len(dec)} rows; extra={fmt(set(dec) - r49)}; absent={fmt(r49 - set(dec))})')
sys.exit(1 if fails else 0)
