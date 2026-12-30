#!/usr/bin/env bash
set -euo pipefail
umask 077

repo="${CLOUD_AGENTS_REPO:-$( (git remote get-url origin 2>/dev/null || true) | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')}"
: "${repo:?Set CLOUD_AGENTS_REPO=owner/name or run inside a GitHub checkout}"
git fetch -q origin release
sha=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
result=$(gh api "repos/$repo/commits/$sha/check-runs?filter=latest&per_page=100" \
  --jq '[.check_runs[] | select(.name == "Workers Builds: cloud-agents" and .app.slug == "cloudflare-workers-and-pages")] | max_by(.id) | .conclusion // "pending"')
if [[ $result != success ]]; then exit 0; fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src/choices" "$work/scripts"
for file in scripts/choice-run.ts src/parse.ts src/choices/fixture.ts; do
  git show "$sha:$file" > "$work/$file"
done
node "$work/scripts/choice-run.ts" --scheduled --revision "${sha:0:10}"
