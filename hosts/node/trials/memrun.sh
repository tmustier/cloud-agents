#!/bin/bash
# memrun.sh <label> <entry> [node flags...]: one server on Postgres, eight agents, then what it holds once they rest
L=$1; ENTRY=$2; shift 2; NS=mem$RANDOM; PORT=$((9500 + RANDOM % 300))
set -a; . /workspace/.wrangler/wt/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE=postgres://postgres:local@127.0.0.1/postgres; STATE_PREFIX=$NS/; HOST_REST_MS=1000; set +a
cd /workspace/.wrangler/wt; node "$@" $ENTRY ${BUILD:-/tmp/obuild}/.cloudflare/output/v1/workers/default /tmp/$NS $PORT > /tmp/$NS.log 2>&1 & P=$!
api(){ curl -s -X $1 -H 'authorization: Bearer offline' -H 'content-type: application/json' ${3:+-d "$3"} http://127.0.0.1:$PORT$2; }
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.1; done
show(){ awk -v l="$L" -v w="$1" '/^Rss|^Private_Clean|^Private_Dirty/{a[$1]=$2} END{printf "%-34s %-22s rss %3d MB, its own %3d MB\n",l,w,a["Rss:"]/1024,(a["Private_Clean:"]+a["Private_Dirty:"])/1024}' /proc/$P/smaps_rollup; }
show "started"
api PUT /credentials/anthropic '{"type":"api_key","key":"offline"}' >/dev/null
for i in 1 2 3 4 5 6 7 8; do api POST /agents "{\"task\":\"number $i\\n/tool_search {\\\"query\\\":\\\"schedule 1\\\"}\"}" >/dev/null; done
sleep 3; show "after eight agents"; sleep 9; show "agents at rest"
kill -9 $P; rg -i 'error' /tmp/$NS.log | head -2
