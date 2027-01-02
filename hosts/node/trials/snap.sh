#!/bin/bash
# snap.sh: what is in the heap once eight agents ran and rest
W=/workspace/.wrangler/wt; NS=snp$RANDOM; PORT=$((9500 + RANDOM % 300))
set -a; . $W/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE=postgres://postgres:local@127.0.0.1/postgres; STATE_PREFIX=$NS/; HOST_REST_MS=1000; set +a; export -n NODE_OPTIONS
mkdir -p /tmp/$NS; cd $W; node $FLAGS --heapsnapshot-signal=SIGUSR2 --diagnostic-dir=/tmp/$NS hosts/node/.built/start.mjs ${BUILD:-/tmp/obuild}/.cloudflare/output/v1/workers/default /tmp/$NS/d $PORT > /tmp/$NS.log 2>&1 & P=$!
api(){ curl -s -X $1 -H 'authorization: Bearer offline' -H 'content-type: application/json' ${3:+-d "$3"} http://127.0.0.1:$PORT$2; }
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.1; done
api PUT /credentials/anthropic '{"type":"api_key","key":"offline"}' >/dev/null
for i in $(seq ${AGENTS:-8}); do api POST /agents "{\"task\":\"number $i\\n/tool_search {\\\"query\\\":\\\"schedule 1\\\"}\"}" >/dev/null; done
sleep ${WAIT:-12}; kill -USR2 $P; sleep 8; kill -9 $P; ls /tmp/$NS/*.heapsnapshot | head -1
