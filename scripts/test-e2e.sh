#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if git rev-parse --verify --quiet origin/release >/dev/null; then
  node scripts/check-rpc.ts || echo 'Check mixed-version compatibility before releasing.' >&2
else
  echo 'No origin/release here; skipped the Durable Object method comparison.' >&2
fi
if [[ "${GH_TOKEN:-}" == added-by-egress ]]; then
  . scripts/test-cloudflare.sh
  if [[ ! -f .env ]]; then
    settings="$(node scripts/live-settings.mjs)"
    eval "$settings"
  fi
  # Cloudflare builds what is missing, for longer than the tests give their deployment.
  scripts/images.sh
fi
# Beside the run, as it changes nothing the run uses.
node scripts/e2e-old-copies.mjs || echo 'Could not delete old kept test copies.' >&2 &
export SUITE=agent
exec ./node_modules/.bin/vp test run --test-timeout=900000 --hook-timeout=900000 --reporter=verbose "$@"
