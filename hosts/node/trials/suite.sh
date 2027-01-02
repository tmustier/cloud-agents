#!/bin/bash
# suite.sh <disk|pg|vg|workerd> [vitest args]: the whole offline suite on one host, two runners at a time
KIND=$1; shift; NS=s$(date +%s); W=/workspace/.wrangler/wt; L=/workspace/.wrangler/tools/logs/$KIND; rm -rf $L; mkdir -p $L; cd $W
export STATE_KEY=local STATE_SECRET=locallocal STATE_REGION=us-east-1 OFFLINE_HOST=node
case $KIND in
  workerd) unset OFFLINE_HOST;;
  vg) mkdir -p /tmp/s3/vg/$NS; export STATE=http://127.0.0.1:9101/$NS;;
  pg) (cd /tmp; su postgres -c "createdb $NS"); export STATE=postgres://postgres:local@127.0.0.1/$NS;;
esac
T=$(mktemp -d); S=$(date +%s)
for i in 1 2; do SUITE=offline OFFLINE_BUILD=/tmp/obuild OFFLINE_TAKEN=$T NO_COLOR=1 node_modules/.bin/vp test run --test-timeout=60000 --hook-timeout=60000 --reporter=verbose "$@" > $L/run$i.log 2>&1 & done; wait
echo "$KIND: $(cat $L/*.log | rg -c '^ ✓') passed, $(cat $L/*.log | rg -c '^ ×') failed, $(( $(date +%s) - S )) s" | tee $L/result
cat $L/run*.log | rg -A1 '^ ×' | sed 's/.*stand-in model > //' | cut -c1-200 | head -40
