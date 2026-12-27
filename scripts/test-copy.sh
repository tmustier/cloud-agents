#!/usr/bin/env bash
set -euo pipefail

# Deploys, or with --delete removes, a throwaway copy of the Worker from this checkout, to try a change with real
# agents. Usage: scripts/test-copy.sh <name> [--delete]. It works on a signed-in Mac and in a cloud agent's sandbox,
# where the platform adds the Cloudflare login to requests for test copies.

cd "$(dirname "$0")/.."
name="${1:?Usage: scripts/test-copy.sh <name> [--delete]}"
export CLOUD_AGENTS_WORKER="cloud-agents-test-$name"
secrets=".test-copy-$name.env"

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

if [ "${2:-}" = --delete ]; then
  ./node_modules/.bin/cf workers delete "$CLOUD_AGENTS_WORKER" --delete-containers --force
  rm -f "$secrets"
  exit 0
fi

if [ ! -f "$secrets" ] || ! grep -q '^PROFILE_KEY=' "$secrets"; then
  [ -f "$secrets" ] || (umask 077 && printf 'API_TOKEN=%s\n' "$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')" >"$secrets")
  printf 'PROFILE_KEY=%s\n' "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')" >>"$secrets"
fi
scripts/deploy.sh --no-provision --secrets-file "$secrets"
subdomain="$(curl -fsS -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
  | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).result.subdomain)')"
cat <<EOF

$CLOUD_AGENTS_WORKER is deployed. To use it:
  export CLOUD_AGENTS_URL=https://$CLOUD_AGENTS_WORKER.$subdomain.workers.dev
  export CLOUD_AGENTS_TOKEN=\$(sed -n 's/^API_TOKEN=//p' $secrets)
${in_sandbox:+$in_sandbox$CLOUDFLARE_ACCOUNT_ID
}  node cli/cloud-agents.ts whoami
It has no model sign-in yet. A cloud agent gives it one with the test_copy_login tool (worker $CLOUD_AGENTS_WORKER and
that token); on a Mac, "node cli/cloud-agents.ts test-copy-login $CLOUD_AGENTS_WORKER" does the same from the live
service. Read its logs with: ./node_modules/.bin/wrangler tail $CLOUD_AGENTS_WORKER --format json
Remove it when done: scripts/test-copy.sh $name --delete
EOF
