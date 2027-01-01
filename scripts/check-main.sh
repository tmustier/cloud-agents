#!/usr/bin/env bash
set -euo pipefail

repo="${CLOUD_AGENTS_REPO:-$( (git remote get-url origin 2>/dev/null || true) | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')}"
: "${repo:?Set CLOUD_AGENTS_REPO=owner/name or run inside a GitHub checkout}"
state=$PWD/.wrangler/hourly
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9
sha=$(gh api "repos/$repo/commits/main" --jq .sha)
[[ $sha =~ ^[0-9a-f]{40}$ ]]
last= good= result=
if [[ -f $state/status ]]; then
  read -r last good result < "$state/status"
  if [[ $sha == "$last" ]]; then exit 0; fi
fi

range() {
  if [[ $good && $good != - ]]; then echo "compare/$good...$sha"; else echo "commit/$sha"; fi
}

# GitHub tests each push to main of a public repository (.github/workflows/ci.yml).
if [[ $(gh api "repos/$repo" --jq .visibility 2>/dev/null) == public ]]; then
  read -r run conclusion < <(gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$sha" \
    --jq '.workflow_runs[0] | "\(.id) \(.conclusion)"') || true
  case "${conclusion:-}" in
    success) echo "$sha $sha passed" > "$state/status" ;;
    failure|timed_out|startup_failure)
      echo "$sha ${good:--} failed" > "$state/status"
      if [[ $result != failed ]]; then
        echo "Check failed on GitHub: https://github.com/$repo/$(range). See npm run ci -- result $run"
      fi ;;
    *) echo "GitHub has no result for $sha yet" >&2; exit 1 ;;
  esac
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/source"
gh api "repos/$repo/tarball/$sha" | tar xz --strip-components=1 -C "$work/source"
cd "$work/source"
git init -q
git add -Af
if [[ $(node -v) != "v$(cat .node-version)" ]]; then
  echo "Check runner has $(node -v), expected $(cat .node-version)" >&2
  exit 1
fi

export GH_REPO=$repo CHECK_DIR=$state/checks CHECK_REVISION=$sha
log=$state/latest.log
run() {
  echo "+ $*"
  "$@"
}
timing_sensitive() {
  # agent-default (not a user rule): 2026-12-27 — retry timing-sensitive suites once.
  run "$@" || {
    echo "$sha retry: $*" | tee -a "$state/retries.log"
    run "$@" || return $?
    echo "Passed on retry: $* at $sha. Both runs in $log; history in $CHECK_DIR." >&3
  }
}
suite() {
  run npm ci --ignore-scripts --no-audit --no-fund
  (cd clients/pi-roam && run npm ci --ignore-scripts --no-audit --no-fund)
  run npm run check
  timing_sensitive npm test
  run npm run check:specs
  run npm run check:clients
  VITEST=1 run ./node_modules/.bin/vp build --outDir "$work/page"
  timing_sensitive npm run test:offline
}

set +e
(set -e; suite) 3>&1 > "$log" 2>&1
code=$?
set -e
if [[ $code == 0 ]]; then
  echo "$sha $sha passed" > "$state/next"
elif (( code >= 128 )) || grep -Eq 'npm error code (EAI_AGAIN|ECONNRESET|ETIMEDOUT|E429|E50[0234])|ENOSPC|heap out of memory' "$log"; then
  echo "Check runner interrupted on $sha; retry next hour. See $log" >&2
  exit 1
else
  echo "$sha ${good:--} failed" > "$state/next"
  if [[ $result != failed ]]; then
    cp "$log" "$state/first-failure.log"
    echo "Check failed: $(grep '^+ ' "$log" | tail -1) https://github.com/$repo/$(range). Investigate $state/first-failure.log"
  fi
fi
mv "$state/next" "$state/status"
