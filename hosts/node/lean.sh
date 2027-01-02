#!/bin/bash
# lean.sh <build> <data> <port>: the server with what was measured to cost it least memory and no speed (DESIGN.md,
# "What a program costs"): built to JavaScript first, a young generation sized for small bursts, a collection once
# objects went to rest, and an allocator that gives freed memory back, if the machine has jemalloc.
cd "$(dirname "$0")/../.." || exit 1
npx esbuild hosts/node/start.ts --bundle --splitting --platform=node --format=esm --packages=external --outdir=hosts/node/.built --out-extension:.js=.mjs --log-level=warning || exit 1
J=$(ls /usr/lib/*/libjemalloc.so.2 2>/dev/null | head -1)
[ -n "$J" ] && export LD_PRELOAD=$J MALLOC_CONF="narenas:1,dirty_decay_ms:1000,muzzy_decay_ms:1000,background_thread:true"
exec node --expose-gc --max-semi-space-size=1 hosts/node/.built/start.mjs "$@"
