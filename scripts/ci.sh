#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  read -ra selected <<<"${CI_SUITES:?Set CI_SUITES to the suites to run}"
  set -- "${selected[@]}"
fi

suites=()
live=none
for suite in "$@"; do
  case "$suite" in
    check) suites+=(check) ;;
    unit) suites+=(test) ;;
    clients|specs) suites+=("check:$suite") ;;
    offline|ui|loads|layout) suites+=("test:$suite") ;;
    e2e|smoke)
      if [[ $live != none || ${GITHUB_ACTIONS:-} == true ]]; then
        echo 'Choose one live suite with the separate live input.' >&2
        exit 2
      fi
      live=$suite ;;
    *) echo "Unknown suite: $suite" >&2; exit 2 ;;
  esac
done
if (( $# == 0 )); then
  echo 'Usage: npm run ci -- <check unit clients specs offline ui loads layout e2e|smoke ...>' >&2
  exit 2
fi

if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  mkdir -p "$CHECK_DIR"
  failed=0
  for suite in "${suites[@]}"; do
    echo "::group::npm run $suite"
    if npm run "$suite"; then status=passed; else status=failed; failed=1; fi
    echo '::endgroup::'
    echo "- \`npm run $suite\`: $status" >> "$GITHUB_STEP_SUMMARY"
  done
  exit "$failed"
fi

if ! git diff --quiet HEAD --; then
  echo 'Commit your changes first: CI runs the committed HEAD, not the working tree.' >&2
  exit 1
fi
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
sha=$(git rev-parse HEAD)
branch=agent-ci/$sha
git push origin "$sha:refs/heads/$branch"
echo "After the run: git push origin --delete $branch"
checks=()
for suite in "$@"; do
  if [[ $suite != "$live" ]]; then checks+=("$suite"); fi
done
gh api "repos/$repo/actions/workflows/agent-ci.yml/dispatches" \
  -H 'X-GitHub-Api-Version: 2026-03-10' \
  -f "ref=$branch" -f "inputs[suites]=${checks[*]:-none}" -f "inputs[live]=$live" \
  --jq '"\(.html_url)\nResults: gh run view \(.workflow_run_id) --log-failed"'
echo "Watch with github_watch: $repo@$sha"
