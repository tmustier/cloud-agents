#!/bin/bash
# speed.sh <label> [node flags]: how long an agent with five tool calls takes, on Postgres
L=$1; shift; W=/workspace/.wrangler/wt; NS=spd$RANDOM; PORT=$(python3 -c "import socket;s=socket.socket();s.bind((\"127.0.0.1\",0));print(s.getsockname()[1])")
set -a; . $W/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE=${STATE-postgres://postgres:local@127.0.0.1/postgres}; STATE_PREFIX=$NS/; set +a
cd $W; node "$@" ${ENTRY:-hosts/node/.built/start.mjs} ${BUILD:-/tmp/obuild}/.cloudflare/output/v1/workers/default /tmp/$NS $PORT > /tmp/$NS.log 2>&1 & P=$!
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.1; done
curl -s -X PUT -H 'authorization: Bearer offline' -H 'content-type: application/json' -d '{"type":"api_key","key":"offline"}' http://127.0.0.1:$PORT/credentials/anthropic >/dev/null
echo "$L: $(node /workspace/.wrangler/lean/speed.mjs $PORT)"; kill -9 $P
