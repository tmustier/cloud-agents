#!/bin/bash
# cover.sh: which part of the loaded code runs at all, for a start alone and for eight agents
W=/workspace/.wrangler/wt; NS=cov$RANDOM; PORT=$((9500 + RANDOM % 300)); C=/tmp/$NS-cov; WORK=$1
set -a; . $W/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE=postgres://postgres:local@127.0.0.1/postgres; STATE_PREFIX=$NS/; HOST_REST_MS=1000; NODE_V8_COVERAGE=$C; set +a
cd $W; node hosts/node/.built/start.mjs /tmp/obuild/.cloudflare/output/v1/workers/default /tmp/$NS $PORT > /tmp/$NS.log 2>&1 & P=$!
api(){ curl -s -X $1 -H 'authorization: Bearer offline' -H 'content-type: application/json' ${3:+-d "$3"} http://127.0.0.1:$PORT$2; }
until [ "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$PORT/)" = 401 ]; do sleep 0.1; done
if [ "$WORK" = agents ]; then api PUT /credentials/anthropic '{"type":"api_key","key":"offline"}' >/dev/null
for i in 1 2 3 4 5 6 7 8; do api POST /agents "{\"task\":\"number $i\\n/tool_search {\\\"query\\\":\\\"schedule 1\\\"}\"}" >/dev/null; done; api GET /agents >/dev/null; sleep 4; fi
kill -TERM $P; wait $P 2>/dev/null; sleep 0.5
python3 - $C "$WORK" <<'P'
import json,sys,glob,os,collections
loaded=ran=0; per=collections.Counter(); perl=collections.Counter()
for f in glob.glob(sys.argv[1]+"/*.json"):
    for s in json.load(open(f))["result"]:
        u=s["url"]
        if "/bundle/" not in u and "/.built/" not in u: continue
        path=u.replace("file://","")
        n=os.path.getsize(path); cov=bytearray(n+1)
        rs=[r for fn in s["functions"] for r in fn["ranges"]]
        rs.sort(key=lambda r:(r["startOffset"],-r["endOffset"]))
        for r in rs:
            v=1 if r["count"]>0 else 0
            cov[r["startOffset"]:r["endOffset"]]=bytes([v])*(r["endOffset"]-r["startOffset"])
        k=os.path.basename(path); perl[k]+=n; per[k]+=sum(cov); loaded+=n; ran+=sum(cov)
print(sys.argv[2] or "start only", ": loaded %.1f MB of code, ran %.2f MB (%.0f%%)"%(loaded/1e6,ran/1e6,100*ran/loaded))
for k,v in perl.most_common(6): print("   %-34s loaded %.2f MB, ran %.2f MB"%(k,v/1e6,per[k]/1e6))
P
