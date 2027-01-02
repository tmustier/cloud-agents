#!/bin/bash
# For a schedule: prints nothing while the benchmark runs, and says so once it is done or has stopped.
out=/workspace/bench
if [ -f "$out/DONE" ]; then echo "BENCH DONE"; cat "$out/DONE"; exit 0; fi
if [ -f "$out/running" ] && kill -0 "$(cat "$out/running")" 2>/dev/null; then exit 0; fi
echo "BENCH STOPPED: the harness is not running and has not finished."
tail -5 "$out/harness.log" 2>/dev/null
