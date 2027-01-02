#!/bin/bash
# maps.sh <label> [node flags]: where a server's own memory is once eight agents ran and rest
L=$1; shift; W=/workspace/.wrangler/wt; NS=map$RANDOM; PORT=$(python3 -c "import socket;s=socket.socket();s.bind((\"127.0.0.1\",0));print(s.getsockname()[1])")
set -a; . $W/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE=${STATE-postgres://postgres:local@127.0.0.1/postgres}; STATE_PREFIX=$NS/; HOST_REST_MS=${REST:-1000}; HOST_STATS=1000; set +a
cd $W; node "$@" ${ENTRY:-hosts/node/.built/start.mjs} ${BUILD:-/tmp/obuild}/.cloudflare/output/v1/workers/default /tmp/$NS $PORT > /tmp/$NS.log 2>&1 & P=$!
api(){ curl -s -X $1 -H 'authorization: Bearer offline' -H 'content-type: application/json' ${3:+-d "$3"} http://127.0.0.1:$PORT$2; }
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.1; done
api PUT /credentials/anthropic '{"type":"api_key","key":"offline"}' | rg -q '"ok":true' || { echo "no credential: $(api PUT /credentials/anthropic '{"type":"api_key","key":"offline"}' | cut -c1-200)"; }
for i in $(seq ${AGENTS:-8}); do api POST /agents "{\"task\":\"number $i\\n/tool_search {\\\"query\\\":\\\"schedule 1\\\"}\"}" | rg -q '"id"' || BAD=$((BAD+1)); done; [ -n "$BAD" ] && echo "refused: $BAD, such as $(api POST /agents '{"task":"x"}' | cut -c1-200)"
sleep ${WAIT:-12}
awk -v l="$L" '/^[0-9a-f]+-[0-9a-f]+ /{n=$6; if(n=="")n="anonymous"; else if(n!="[heap]"&&n!~/^\[/){sub(/.*\//,"",n)}} /^Private_(Clean|Dirty):/{p[n]+=$2; t+=$2} END{printf "%-44s %4d MB that no other program shares (and %d MB of Node itself, shared)\n", l, (t-p["node"])/1024, p["node"]/1024}' /proc/$P/smaps
rg stats /tmp/$NS.log | tail -1 | cut -c1-200
kill -9 $P
