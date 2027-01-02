#!/bin/bash
# many.sh <pg|vg> <port> <data> <count>: several servers behind one port; NS names the setup
set -a; . /workspace/.wrangler/wt/.dev.vars.offline; STATE_KEY=local; STATE_SECRET=locallocal; STATE_REGION=us-east-1; STATE_PREFIX=$NS/
case $1 in vg) mkdir -p /tmp/s3/vg/many; STATE=http://127.0.0.1:9101/many;; pg) STATE=postgres://postgres:local@127.0.0.1/postgres;; esac
set +a; cd /workspace/.wrangler/wt; exec node hosts/node/many.ts /tmp/obuild/.cloudflare/output/v1/workers/default $3 $2 $4
