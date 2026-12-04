#!/usr/bin/env bash
# خطوةٌ واحدة: انتظارُ التشغيلِ n حتى يكتمل، تسجيلُه، ثمّ — إن كانَ أخضرَ وn<10 — إطلاقُ التالي وطباعةُ معرّفِه.
set -u; cd /home/user/workspace/xuux; D=/home/user/workspace/live82; run=$1; n=$2
until [ "$(gh run view "$run" --json status -q .status 2>>$D/step.err)" = completed ]; do sleep 30; done
node $D/record-run.mjs "$run" > $D/run-$n-$run.json 2> $D/run-$n-$run.err || { echo "RECORD-ERROR n=$n"; exit 3; }
green=$(python3 -c "import json;print(json.load(open('$D/run-$n-$run.json'))['green'])")
echo "$(date -u +%FT%TZ) n=$n run=$run green=$green" | tee -a $D/progress.log
[ "$green" = True ] || { echo "STOP red at n=$n" | tee -a $D/progress.log; exit 1; }
[ "$n" -ge 10 ] && { echo "DONE 10 consecutive green" | tee -a $D/progress.log; exit 0; }
t0=$(date -u +%FT%TZ); gh workflow run ci.yml --ref wl-532-533-integration
for i in $(seq 1 30); do sleep 10; nr=$(gh run list --branch wl-532-533-integration --event workflow_dispatch --limit 5 --json databaseId,createdAt -q "[.[]|select(.createdAt>=\"$t0\")][-1].databaseId"); [ -n "$nr" ] && break; done
echo "$(date -u +%FT%TZ) dispatched n=$((n+1)) run=$nr" | tee -a $D/progress.log
