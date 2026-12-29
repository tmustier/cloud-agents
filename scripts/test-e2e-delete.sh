#!/usr/bin/env bash
# Deletes the test copies that `npm run test:e2e` kept in this checkout for its next run, with their sandboxes.
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob
found=false
for file in .test-copy-e2e-*.env; do
  name="${file#.test-copy-}"
  name="${name%.env}"
  lock=".wrangler/e2e-locks/$name"
  if [[ -f "$lock" ]] && kill -0 "$(cat "$lock")" 2>/dev/null; then
    echo "Leaving cloud-agents-test-$name: a run here still uses it." >&2
    continue
  fi
  found=true
  scripts/test-copy.sh "$name" --delete
  rm -f "$lock"
done
[[ "$found" == true ]] || echo "No test copy kept here."
