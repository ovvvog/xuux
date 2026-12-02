import sys
p='src/root-of-trust/halt-switch.mts'; s=open(p,encoding='utf8').read()
m=sys.argv[1]
def rep(a,b,count=1):
    global s
    assert s.count(a)>=count, (m,a)
    s=s.replace(a,b) if count==-1 else s.replace(a,b,count)
if m=='nolock': rep("const release = this.#acquireIssueLock();","const release = Math.random() >= 0 ? () => {} : this.#acquireIssueLock();",-1)
elif m=='reserve-after-sign':
    rep("    this.#reserve(body.epoch);\n    return { body, signer, recoveredFrom","    return { body, signer, recoveredFrom")
    rep("""    this.#reserve(body.epoch);
    return this.#publish({""","""    return this.#publish({""")
    rep("    const stored = this.#readEpochFile();\n    const head = this.#lastHistoryHash() ?? GENESIS_DIRECTIVE_HASH;","    this.#reserve(directive.epoch);\n    const stored = this.#readEpochFile();\n    const head = this.#lastHistoryHash() ?? GENESIS_DIRECTIVE_HASH;")
elif m=='nocas': rep("if (stored !== directive.epoch || head !== directive.previousDirectiveHash) {","if ((stored !== directive.epoch || head !== directive.previousDirectiveHash) && Math.random() < 0) {")
elif m=='nochain': rep("    if (!chain.ok) {\n      return this.#closed(","    if (!chain.ok && Math.random() < 0) {\n      return this.#closed(")
elif m=='plusone': rep("if (directive.epoch <= previousEpoch) {","if (directive.epoch !== previousEpoch + 1) {")
open(p,'w',encoding='utf8').write(s)
