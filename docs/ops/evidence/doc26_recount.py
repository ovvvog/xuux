#!/usr/bin/env python3
"""DOC-26 recount: for every work-log entry whose text on <ref> differs from its first appearance on the first-parent history of <ref>,
emit: id, first commit, every first-parent commit that changed the entry, added/removed lines, sha fingerprints in added lines (exists? ancestor of ref?)."""
import subprocess,re,sys,json,difflib
F='docs/roadmap/05-work-log.md'
ref=sys.argv[1]
def git(*a): return subprocess.run(['git',*a],capture_output=True,text=True,errors='replace').stdout
def rc(*a): return subprocess.run(['git',*a],capture_output=True).returncode
HDR1=re.compile(r'^### \[[^\]]*\] — (WL-\d+)\b'); HDR2=re.compile(r'\((WL-\d+)\)\s*$')
def entries(txt):
    d={};cur=None;buf=[]
    for l in txt.split('\n'):
        if l.startswith('### '):
            m=HDR1.match(l) or HDR2.search(l)
            if m:
                if cur: d.setdefault(cur,'\n'.join(buf))
                cur=m.group(1);buf=[l];continue
        if cur: buf.append(l)
    if cur: d.setdefault(cur,'\n'.join(buf))
    return d
def norm(t):
    L=[l.rstrip() for l in t.split('\n') if l.strip()]
    while L and re.fullmatch(r'-{3,}',L[-1]): L.pop()
    return L
commits=git('rev-list','--first-parent','--reverse',ref).split()
first={};hist={};prev={}
for c in commits:
    txt=git('show',f'{c}:{F}')
    if not txt: continue
    for k,v in entries(txt).items():
        n=norm(v)
        if k not in first: first[k]=n; hist[k]=[c]; prev[k]=n
        elif prev[k]!=n: hist[k].append(c); prev[k]=n
head=entries(git('show',f'{ref}:{F}'))
res={}
for k in first:
    if k not in head: res[k]={'status':'MISSING','first':hist[k][0]}; continue
    h=norm(head[k])
    if h==first[k]: continue
    d=[x for x in list(difflib.unified_diff(first[k],h,lineterm='',n=0))[2:] if not x.startswith('@@')]
    shas=sorted(set(re.findall(r'\b[0-9a-f]{8,40}\b',' '.join(x for x in d if x.startswith('+')))))
    chk=[]
    for s in shas:
        ex=rc('cat-file','-e',s+'^{commit}')==0
        anc=ex and rc('merge-base','--is-ancestor',s,ref)==0
        chk.append({'sha':s,'exists':ex,'ancestor_of_ref':anc})
    meta=lambda c:git('show','-s','--format=%h|%ad|%an|%s','--date=short',c).strip()[:150]
    res[k]={'status':'CHANGED','first':meta(hist[k][0]),'edits':[meta(c) for c in hist[k][1:]],'removed':[x[1:] for x in d if x.startswith('-')],'added':[x[1:] for x in d if x.startswith('+')],'shas':chk}
json.dump(res,open(sys.argv[2],'w'),ensure_ascii=False,indent=1)
ch=sorted([k for k,v in res.items() if v['status']=='CHANGED'],key=lambda x:int(x[3:]))
print(len(commits),'first-parent commits;',len(first),'ids;',len(ch),'changed;','missing:',[k for k,v in res.items() if v['status']=='MISSING'])
