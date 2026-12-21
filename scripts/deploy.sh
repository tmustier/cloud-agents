#!/usr/bin/env bash
# Deploys with cf, using Wrangler's sign-in unless CLOUDFLARE_API_TOKEN is set.
# cf keeps its own credentials, which may be signed in to a different account than Wrangler.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  set -a
  # shellcheck source=/dev/null
  . ./.env
  set +a
fi
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID in .env (see .env.example)}"
: "${CLOUD_AGENTS_OWNER:?Set CLOUD_AGENTS_OWNER in .env (see .env.example)}"
export CLOUDFLARE_ACCOUNT_ID CLOUD_AGENTS_OWNER
node scripts/prepare-container.mjs
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  CLOUDFLARE_API_TOKEN="$(npx wrangler auth token --json 2>/dev/null | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).token)')"
  export CLOUDFLARE_API_TOKEN
fi
# --force: this script is the only way the Worker is deployed, so there is no remote change to protect.
exec npx cf deploy --force "$@"
