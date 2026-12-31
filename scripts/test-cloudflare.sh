#!/usr/bin/env bash
if [ -f .env ]; then
  dotenv_exports="$(node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const parsed = util.parseEnv(fs.readFileSync(".env", "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      process.stdout.write(`export ${key}=\x27${String(value).replaceAll("\x27", "\x27\\\x27\x27")}\x27\n`);
    }
  ')" || return 1
  eval "$dotenv_exports"
  unset dotenv_exports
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
