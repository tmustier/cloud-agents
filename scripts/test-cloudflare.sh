#!/usr/bin/env bash
if [ -f .env ]; then
  set -a
  # shellcheck source=/dev/null
  . ./.env
  set +a
  CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:-$(./node_modules/.bin/wrangler auth token --json 2>/dev/null | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).token)')}"
  export CLOUDFLARE_API_TOKEN
elif [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  export CLOUDFLARE_API_TOKEN=set-by-cloud-agents
  in_sandbox="  export CLOUDFLARE_API_TOKEN=set-by-cloud-agents CLOUDFLARE_ACCOUNT_ID="
fi
if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  CLOUDFLARE_ACCOUNT_ID="$(curl -fsS -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    https://api.cloudflare.com/client/v4/accounts \
    | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).result[0].id)')"
  export CLOUDFLARE_ACCOUNT_ID
fi
