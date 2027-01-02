#!/bin/bash
# Starts or resumes the benchmark in an Antigravity agent's sandbox. Env: REPS TASKS ARMS WORKERS BENCH_GIST.
set -u
here=$(cd "$(dirname "$0")" && pwd)
out=/workspace/bench
mkdir -p "$out"
if [ -f "$out/running" ] && kill -0 "$(cat "$out/running")" 2>/dev/null; then echo "already running"; tail -3 "$out/harness.log"; exit 0; fi
if [ ! -f "$out/schedule.json" ]; then BENCH_OUT=$out node "$here/harness.mjs" plan "${REPS:-1}" "${TASKS:-}" "${ARMS:-}"; fi
(cd "$here" && BENCH_OUT=$out BENCH_GIST=${BENCH_GIST:-} setsid nohup node harness.mjs run --workers "${WORKERS:-4}" >>"$out/run.out" 2>&1 </dev/null &)
sleep 30
tail -6 "$out/harness.log"
