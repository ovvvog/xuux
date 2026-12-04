import json,glob,re,sys
rows=[]
for p in sorted(glob.glob(sys.argv[1]+'/run-*.json'),key=lambda p:int(re.match(r'run-(\d+)-',p.split('/')[-1]).group(1))):
    n=int(re.match(r'run-(\d+)-',p.split('/')[-1]).group(1)); d=json.load(open(p)); b=d['backupRestore']; f={x['file']:x for x in d['family']}
    rows.append(f"| {n} | [{d['databaseId']}]({d['url']}) | {d['event']} | `{d['headSha'][:8]}` | {d['conclusion']} | {b['s']} ث / 240 (‏هامش {b['marginPct']}%) | "+" · ".join(f"{k} {f[k]['tests']}/{f[k]['sumS']} ث" for k in f)+f" | {d['familyTests']}/62 | {'✓✓' if all(x['r'] and x['r']['ok'] and not x['r']['skip'] for x in d['sup06']) else '✗'} | {'أخضر' if d['green'] else 'أحمر'} |")
print("| # | التشغيل | الحدث | الرأس | النتيجة | `backup-restore.test.mjs` | الأربعةُ المقسومة (‏اختبارات/مجموعُ الزمن) | العائلة | SUP-06 | الحكم |\n|---|---|---|---|---|---|---|---|---|---|")
print("\n".join(rows))
