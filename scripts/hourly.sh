#!/usr/bin/env bash
set -euo pipefail
state=.wrangler/hourly
mkdir -p "$state"
if [[ ! -e $state/pending ]]; then touch "$state/pending"; fi
# agent-default (not a user rule): 2026-12-27 — allow cleanup before the schedule's 30 minute timeout.
if timeout 28m bash -ec '
  script=$(gh api "repos/tmustier/cloud-agents/contents/scripts/check-main.sh?ref=main" -H "Accept: application/vnd.github.raw+json")
  test -n "$script"
  bash -c "$script"
' 2>"$state/runner.log"; then
  rm -f "$state/pending" "$state/alerted"
# agent-default (not a user rule): 2026-12-27 — three hours without a check result.
elif [[ ! -e $state/alerted ]] && (( $(date +%s) - $(stat -c %Y "$state/pending") >= 3 * 3600 )); then
  echo "No main check result since $(date -ur "$state/pending"). See $state/runner.log and $state/latest.log"
  touch "$state/alerted"
fi
