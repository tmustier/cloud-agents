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
if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" = cloud-agents ] && [ "${ALLOW_OUTDATED_DEPLOY:-}" != 1 ]; then
  if ! git fetch --quiet origin main; then
    echo "Not deploying: could not fetch origin/main to check this checkout is up to date. Set ALLOW_OUTDATED_DEPLOY=1 to deploy anyway." >&2
    exit 1
  fi
  if ! git merge-base --is-ancestor FETCH_HEAD HEAD; then
    echo "Not deploying: this checkout is missing $(git rev-list --count HEAD..FETCH_HEAD) commit(s) from origin/main, and deploying would remove them from production. Run 'git merge origin/main' first, or set ALLOW_OUTDATED_DEPLOY=1 to roll back on purpose (see docs/image-memory-rca.md)." >&2
    exit 1
  fi
fi
node scripts/prepare-container.mjs
node scripts/prepare-skills.mjs
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  CLOUDFLARE_API_TOKEN="$(npx wrangler auth token --json 2>/dev/null | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).token)')"
  export CLOUDFLARE_API_TOKEN
fi
# GitHub's webhooks need an address without a sign-in, which the custom domain has.
subdomain="$(curl -fsS -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
  | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).result.subdomain)')"
export WORKER_ORIGIN="https://${CLOUD_AGENTS_WORKER:-cloud-agents}.$subdomain.workers.dev"
# --force: this script is the only way the Worker is deployed, so there is no remote change to protect.
exec npx cf deploy --force "$@"
