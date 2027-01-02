set -a; . /workspace/.wrangler/wt/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE_REGION=us-east-1
case $1 in disk) STATE=;; vg) mkdir -p /tmp/s3/vg/$NS; STATE=http://127.0.0.1:9101/$NS;; pg) STATE=postgres://postgres:local@127.0.0.1/postgres; STATE_PREFIX=$NS/;; esac
set +a; cd /workspace/.wrangler/wt; exec node $NODEARGS hosts/node/start.ts /tmp/obuild/.cloudflare/output/v1/workers/default $3 $2
