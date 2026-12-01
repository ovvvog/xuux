import json,glob,sys,os
def diag(path):
    ev=[json.loads(l) for l in open(path)]
    sp=[e for e in ev if e['ev']=='spawn']
    out={}
    for name in ('pg_restore','psql'):
        s=[e for e in sp if e['name']==name]
        if not s: continue
        last=s[-1]; t0=last['t']
        ex=[e for e in ev if e['ev']=='exit' and e['name']==name and e['t']>=t0]
        cl=[e for e in ev if e['ev']=='close' and e['name']==name and e['t']>=t0]
        out[name]={'spawnMs':t0,'exitMs':ex[0]['t'] if ex else None,'exitCode':ex[0]['code'] if ex else None,'signal':ex[0]['signal'] if ex else None,'closeMs':cl[0]['t'] if cl else None}
    smp=[e for e in ev if e['ev']=='sample']
    longest=0;start=None;mx=0
    for e in smp:
        nd=e['psqlStdin']['needDrain'];mx=max(mx,e['psqlStdin']['length'])
        if nd and start is None: start=e['t']
        if not nd and start is not None: longest=max(longest,e['t']-start);start=None
    if start is not None: longest=max(longest,smp[-1]['t']-start)
    l=smp[-1] if smp else {}
    out.update(needDrainLongestMs=longest,psqlStdinMaxBytes=mx,last={'needDrain':l.get('psqlStdin',{}).get('needDrain'),'stdin':l.get('psqlStdin',{}).get('length'),'restoreStdout':l.get('restoreStdout',{}).get('length'),'psqlState':l.get('psql',{}).get('state'),'wchan':l.get('psql',{}).get('wchan'),'txQueue':[s['txQueue'] for s in (l.get('psql',{}).get('sockets') or [])]})
    return out
rows=[]
for d in sys.argv[1:]:
    diags=sorted(glob.glob(d+'/diag-*.jsonl'))
    for rf in sorted(glob.glob(d+'/results-*.json')):
        for x in json.load(open(rf))['results']:
            if isinstance(x,str): continue
            df=[p for p in diags if os.path.basename(p).startswith('diag-%s-%d-'%(x['scenario'],x['rep']))]
            tl=x.get('timeline') or []
            wedge=[m for m in tl if isinstance(m,dict) and m.get('ev',m.get('what'))=='monitor-wedged']
            rows.append({'dir':os.path.basename(d),'rep':x['rep'],'hung':x['hung'],'code':x['toolExitCode'],'signal':x['toolExitSignal'],'toolMsFromFault':x['toolMsFromFault'],'lockReleasedMs':x['serverAdvisoryLockReleasedMsFromFault'],'backendGoneMs':x['serverRestoreBackendGoneMsFromFault'],'targetUnchanged':x['targetUnchanged'],'stdoutOk':x['stdoutHasOk'],'err':(x['stderrTail'] or '')[-220:],'afterView':x.get('afterBlackholeOffView'),'wedged':bool(wedge) or any('wedged' in json.dumps(m) for m in tl),'diag':diag(df[-1]) if df else None})
for r in rows: print(json.dumps(r,ensure_ascii=False))
