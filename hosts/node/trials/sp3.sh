N=$1; KIND=${2:-pg}; NS=sp$RANDOM; PORT=$(python3 -c "import socket;s=socket.socket();s.bind((\"127.0.0.1\",0));print(s.getsockname()[1])")
NS=$NS bash /workspace/.wrangler/tools/many.sh $KIND $PORT /tmp/$NS $N > /tmp/$NS.log 2>&1 & P=$!
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.2; done; sleep 1
curl -s -X PUT -H 'authorization: Bearer offline' -H 'content-type: application/json' -d '{"type":"api_key","key":"offline"}' http://127.0.0.1:$PORT/credentials/anthropic >/dev/null
echo "$N server(s) on $KIND: $(node /workspace/.wrangler/lean/speed.mjs $PORT)"
pkill -P $P; kill $P 2>/dev/null; pkill -f "hosts/node/start.ts.*/tmp/$NS" ; rm -rf /tmp/$NS
