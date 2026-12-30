#!/usr/bin/env bash
set -euo pipefail

# Deploys, or with --delete removes, a throwaway copy of the Worker from this checkout, to try a change with real
# agents. Usage: scripts/test-copy.sh <name> [--delete]. It works on a signed-in Mac and in a cloud agent's sandbox,
# where the platform adds the Cloudflare login to requests for test copies.

cd "$(dirname "$0")/.."
usage() {
  echo 'Usage: scripts/test-copy.sh <name> [--delete] (lowercase letters, digits and hyphens, up to 31 characters)' >&2
  exit 2
}
name=
delete=false
for arg in "$@"; do
  if [[ "$arg" == --delete && "$delete" == false ]]; then
    delete=true
  elif [[ -z "$name" && "$arg" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]]; then
    name="$arg"
  else
    usage
  fi
done
[[ -n "$name" ]] || usage
export CLOUD_AGENTS_WORKER="cloud-agents-test-$name"
secrets=".test-copy-$name.env"

. scripts/test-cloudflare.sh

workers_url() {
  local subdomain
  subdomain="$(curl -fsS -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
    | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).result.subdomain)')"
  printf 'https://%s.%s.workers.dev' "$CLOUD_AGENTS_WORKER" "$subdomain"
}

# Deleting the Worker leaves its sandboxes billing until Cloudflare's inactivity timeout, about 20 minutes.
stop_sandboxes() {
  local url token
  token="$(sed -n 's/^API_TOKEN=//p' "$secrets")"
  url="$(workers_url)"
  curl -fsS -H "authorization: Bearer $token" "$url/agents?all=1" \
    | node -e 'for (const row of JSON.parse(require("fs").readFileSync(0))) console.log(row.id)' \
    | xargs -r -P 16 -I{} curl -sS -o /dev/null -X POST -H "authorization: Bearer $token" "$url/agents/{}/stop-sandbox"
}

if [ "$delete" = true ]; then
  if [ -f "$secrets" ]; then
    stop_sandboxes || echo "Could not stop the copy's sandboxes first; they stop by themselves within about 20 minutes." >&2
  fi
  ./node_modules/.bin/cf workers delete "$CLOUD_AGENTS_WORKER" --delete-containers --force
  rm -f "$secrets"
  exit 0
fi

if [ ! -f "$secrets" ] || ! grep -q '^PROFILE_KEY=' "$secrets"; then
  [ -f "$secrets" ] || (umask 077 && printf 'API_TOKEN=%s\n' "$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')" >"$secrets")
  printf 'PROFILE_KEY=%s\n' "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')" >>"$secrets"
fi
scripts/deploy.sh --no-provision --secrets-file "$secrets"
url="$(workers_url)"
cat <<EOF

$CLOUD_AGENTS_WORKER is deployed. To use it:
  export CLOUD_AGENTS_URL=$url
  export CLOUD_AGENTS_TOKEN=\$(sed -n 's/^API_TOKEN=//p' $secrets)
${in_sandbox:+$in_sandbox$CLOUDFLARE_ACCOUNT_ID
}  node cli/cloud-agents.ts whoami
It has no model sign-in yet. A cloud agent gives it one with the test_copy_login tool (worker $CLOUD_AGENTS_WORKER and
that token); on a Mac, "node cli/cloud-agents.ts test-copy-login $CLOUD_AGENTS_WORKER" does the same from the live
service. The copy then asks Anthropic through the live service, which keeps the sign-in. Read its logs with: ./node_modules/.bin/wrangler tail $CLOUD_AGENTS_WORKER --format json
Remove it when done: scripts/test-copy.sh $name --delete
EOF
