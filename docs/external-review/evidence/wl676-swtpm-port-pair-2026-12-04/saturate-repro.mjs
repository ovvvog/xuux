// يشبّعُ المنافذَ الزوجيّةَ المؤقّتةَ بمقابسِ عميلٍ في TIME_WAIT (‏كما تفعلُ أدواتُ tpm2 في B2)، ثمّ يقيسُ المسلكين على النواةِ الحقيقيّة.
import { connect, createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { freePortPair } from '../../../../sim/freshness-nv/swtpm-harness.mjs';
const N = Number(process.argv[2] ?? 16000);
const srv = createServer((c) => c.on('end', () => c.end()));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const one = () =>
  new Promise((res) => {
    const c = connect(srv.address().port, '127.0.0.1');
    c.on('error', () => res(false));
    c.on('connect', () => {
      c.end();
    });
    c.on('close', () => res(true));
  });
let ok = 0;
for (let i = 0; i < N; i += 50) {
  const r = await Promise.all(Array.from({ length: 50 }, one));
  ok += r.filter(Boolean).length;
}
const tw = execFileSync(
  'bash',
  [
    '-c',
    "ss -Htan state time-wait '( src 127.0.0.1 )' | awk '{n=split($3,a,\":\"); p=a[n]; if (p>=32768 && p<=60999) { if (p%2==0) e[p]=1; else o[p]=1 }} END{print length(e), length(o)}'",
  ],
  { encoding: 'utf8' },
).trim();
const trial = async (deps) => {
  let pass = 0,
    fail = 0;
  for (let i = 0; i < 20; i += 1) {
    try {
      await freePortPair(deps);
      pass += 1;
    } catch (e) {
      if (e.code === 'SIM_NO_FREE_PORTS') fail += 1;
      else throw e;
    }
  }
  return { pass, fail };
};
console.log(
  JSON.stringify({
    connections: ok,
    uniqueTimeWaitInEphemeral_even_odd: tw,
    evenPortsInRange: 14116,
    oldPath_bind0: await trial({ range: null }),
    newPath_outsideRange: await trial({}),
  }),
);
srv.close();
