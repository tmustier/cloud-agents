#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -f .env && "${GH_TOKEN:-}" == added-by-egress ]]; then
  . scripts/test-cloudflare.sh
  settings="$(node scripts/live-settings.mjs)"
  eval "$settings"
fi
export SUITE=agent
exec ./node_modules/.bin/vp test run --test-timeout=900000 --hook-timeout=900000 --reporter=verbose "$@"
