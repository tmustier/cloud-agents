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
export CLOUDFLARE_ACCOUNT_ID
if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" != cloud-agents ]; then
  # Workers Builds has these replace the name of any Worker deployed there by its own, which is the live one's.
  unset CLOUDFLARE_CI_OVERRIDE_WORKER_NAME WRANGLER_CI_OVERRIDE_NAME
fi
if [[ "${CLOUD_AGENTS_WORKER:-}" == cloud-agents-test-* && -n "${E2E_TIME_ZONE:-}" ]]; then
  export CLOUD_AGENTS_TIME_ZONE="$E2E_TIME_ZONE"
fi
if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" = cloud-agents ] && [ "${ALLOW_OUTDATED_DEPLOY:-}" != 1 ]; then
  if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
    git fetch --quiet --unshallow origin || true
  fi
  if ! git fetch --quiet origin main; then
    echo "Not deploying: could not fetch origin/main to check this checkout is up to date. Set ALLOW_OUTDATED_DEPLOY=1 to deploy anyway." >&2
    exit 1
  fi
  # Workers Builds sets WORKERS_CI. It releases the commit its branch points to, which may be an older one to go back.
  if [ -n "${WORKERS_CI:-}" ]; then
    if ! git merge-base --is-ancestor HEAD FETCH_HEAD; then
      echo "Not deploying: $(git rev-parse --short HEAD) is not on origin/main. Merge it there first." >&2
      exit 1
    fi
  elif ! git merge-base --is-ancestor FETCH_HEAD HEAD; then
    echo "Not deploying: this checkout is missing $(git rev-list --count HEAD..FETCH_HEAD) commit(s) from origin/main, and deploying would remove them from production. Run 'git merge origin/main' first, or set ALLOW_OUTDATED_DEPLOY=1 to roll back on purpose (see docs/image-memory-rca.md)." >&2
    exit 1
  fi
fi
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  auth_json="$(./node_modules/.bin/wrangler auth token --json 2>/dev/null || true)"
  CLOUDFLARE_API_TOKEN="$(printf '%s' "$auth_json" | node -e 'try { const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (d.token) process.stdout.write(d.token); } catch {}')"
  if [ -z "$CLOUDFLARE_API_TOKEN" ]; then
    echo "Not deploying: Wrangler is not signed in and CLOUDFLARE_API_TOKEN is not set. Run 'npx wrangler login' first." >&2
    exit 1
  fi
  export CLOUDFLARE_API_TOKEN
fi
# Workers Builds and cloud agents' sandboxes have no .env.
if [ ! -f .env ]; then
  settings="$(node scripts/live-settings.mjs)"
  eval "$settings"
fi
: "${CLOUD_AGENTS_OWNER:?Set CLOUD_AGENTS_OWNER in .env (see .env.example)}"
if [ "$CLOUD_AGENTS_OWNER" = "owner" ] || [ "$CLOUD_AGENTS_OWNER" = "admin" ]; then
  echo "Not deploying: CLOUD_AGENTS_OWNER cannot be reserved name '$CLOUD_AGENTS_OWNER'. Pick a handle such as your GitHub username." >&2
  exit 1
fi
export CLOUD_AGENTS_OWNER
if [ -n "${API_TOKEN:-}" ] && [ "${#API_TOKEN}" -lt 32 ]; then
  echo "Not deploying: API_TOKEN must be at least 32 characters (generate one with: openssl rand -hex 32)." >&2
  exit 1
fi
node scripts/prepare-container.mjs
node scripts/prepare-skills.mjs
images="$(node scripts/images.mjs)"
eval "$images"
# GitHub's webhooks need an address without a sign-in, which the custom domain has.
subdomain="$(curl -fsS -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
  | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).result.subdomain)')"
export WORKER_ORIGIN="https://${CLOUD_AGENTS_WORKER:-cloud-agents}.$subdomain.workers.dev"
tag="$(git rev-parse --short=10 HEAD)"
WORKER_REVISION="$tag"
# A test copy deployed again from the same commit can tell the new code from the old by this.
if [[ "${CLOUD_AGENTS_WORKER:-}" == cloud-agents-test-* && -n "${E2E_DEPLOY_ID:-}" ]]; then
  WORKER_REVISION="$tag+$E2E_DEPLOY_ID"
fi
export WORKER_REVISION
node scripts/check-settings.mjs
# --force: this script is the only way the Worker is deployed, so there is no remote change to protect.
exec ./node_modules/.bin/cf deploy --force --tag "$tag" --message "$(git log -1 --format=%s | cut -c1-90)" "$@"
