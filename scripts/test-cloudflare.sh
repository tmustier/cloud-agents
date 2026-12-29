#!/usr/bin/env bash
if [ -f .env ]; then
  set -a
  # shellcheck source=/dev/null
  . ./.env
  set +a
fi
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  if [ "${GH_TOKEN:-}" = added-by-egress ]; then
    export CLOUDFLARE_API_TOKEN=set-by-cloud-agents
  elif [ ! -f .env ] && [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    echo 'Outside a cloud sandbox, set CLOUDFLARE_ACCOUNT_ID in .env (see .env.example) for Wrangler.' >&2
    return 1
  else
    CLOUDFLARE_API_TOKEN="$(./node_modules/.bin/wrangler auth token --json | node -e '
      const input = require("fs").readFileSync(0, "utf8");
      const token = input && JSON.parse(input).token;
      if (!token) process.exit(1);
      process.stdout.write(token);
    ')" || return 1
    export CLOUDFLARE_API_TOKEN
  fi
fi
if [ "$CLOUDFLARE_API_TOKEN" = set-by-cloud-agents ]; then
  in_sandbox="  export CLOUDFLARE_API_TOKEN=set-by-cloud-agents CLOUDFLARE_ACCOUNT_ID="
fi
if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ] || [ "$CLOUDFLARE_API_TOKEN" = set-by-cloud-agents ]; then
  test_account="$(node scripts/test-account.mjs)" || return 1
  export CLOUDFLARE_ACCOUNT_ID="$test_account"
  unset test_account
fi
