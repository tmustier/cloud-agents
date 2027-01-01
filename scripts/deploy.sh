#!/usr/bin/env bash
# Deploys with cf, using Wrangler's sign-in unless CLOUDFLARE_API_TOKEN is set.
# cf keeps its own credentials, which may be signed in to a different account than Wrangler.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${CLOUD_AGENTS_OFFLINE:-}" = "1" ]; then
  echo "Not deploying: CLOUD_AGENTS_OFFLINE=1 is set. Unset CLOUD_AGENTS_OFFLINE before deploying." >&2
  exit 1
fi
if [ -f .env ]; then
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1 && git ls-files --error-unmatch .env >/dev/null 2>&1; then
    echo "Not deploying: .env is tracked by git. Remove it from git (git rm --cached .env) before deploying." >&2
    exit 1
  fi
  dotenv_exports="$(node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const parsed = util.parseEnv(fs.readFileSync(".env", "utf8"));
    const blocked = new Set(["WRANGLER_CI_OVERRIDE_NAME", "CLOUDFLARE_CI_OVERRIDE_WORKER_NAME"]);
    for (const [key, value] of Object.entries(parsed)) {
      if (blocked.has(key) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      process.stdout.write(`export ${key}=\x27${String(value).replaceAll("\x27", "\x27\\\x27\x27")}\x27\n`);
    }
  ')"
  eval "$dotenv_exports"
fi
if [ "${CLOUD_AGENTS_OFFLINE:-}" = "1" ]; then
  echo "Not deploying: CLOUD_AGENTS_OFFLINE=1 is set (in env or .env). Unset CLOUD_AGENTS_OFFLINE before deploying." >&2
  exit 1
fi
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID in .env (see .env.example)}"
if ! [[ "$CLOUDFLARE_ACCOUNT_ID" =~ ^[A-Fa-f0-9]{32}$ ]]; then
  echo "Not deploying: CLOUDFLARE_ACCOUNT_ID must be a 32-character hex string." >&2
  exit 1
fi
export CLOUDFLARE_ACCOUNT_ID
if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" != cloud-agents ]; then
  # Workers Builds has these replace the name of any Worker deployed there by its own, which is the live one's.
  unset CLOUDFLARE_CI_OVERRIDE_WORKER_NAME WRANGLER_CI_OVERRIDE_NAME
fi
if [[ "${CLOUD_AGENTS_WORKER:-}" == cloud-agents-test-* && -n "${E2E_TIME_ZONE:-}" ]]; then
  export CLOUD_AGENTS_TIME_ZONE="$E2E_TIME_ZONE"
fi

refresh_wrangler_token() {
  local auth_json token
  auth_json="$(./node_modules/.bin/wrangler auth token --json 2>/dev/null || true)"
  token="$(printf '%s' "$auth_json" | node -e 'try { const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (d.token) process.stdout.write(d.token); } catch {}')"
  if [ -z "$token" ]; then
    return 1
  fi
  CLOUDFLARE_API_TOKEN="$token"
  export CLOUDFLARE_API_TOKEN
}

using_wrangler_token=0
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  if ! refresh_wrangler_token; then
    echo "Not deploying: Wrangler is not signed in and CLOUDFLARE_API_TOKEN is not set. Run 'npx wrangler login' first." >&2
    exit 1
  fi
  using_wrangler_token=1
fi

cf_curl() {
  printf 'header = "authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" | curl -K - "$@"
}

if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" = cloud-agents ] && [ "${ALLOW_OUTDATED_DEPLOY:-}" != 1 ]; then
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1 && git remote get-url origin >/dev/null 2>&1; then
    existing_status="$(cf_curl -sS -o /dev/null -w '%{http_code}' \
      "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/cloud-agents/settings" || echo 000)"
    if [ "$existing_status" != "404" ]; then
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
  fi
fi

# Workers Builds and cloud agents' sandboxes have no .env.
if [ ! -f .env ]; then
  settings="$(node scripts/live-settings.mjs)"
  eval "$settings"
fi
: "${CLOUD_AGENTS_OWNER:?Set CLOUD_AGENTS_OWNER in .env (see .env.example)}"
if ! [[ "$CLOUD_AGENTS_OWNER" =~ ^[a-z0-9][a-z0-9._-]{0,31}$ ]]; then
  echo "Not deploying: CLOUD_AGENTS_OWNER '$CLOUD_AGENTS_OWNER' must be 1-32 lowercase characters matching [a-z0-9][a-z0-9._-]*." >&2
  exit 1
fi
case "$CLOUD_AGENTS_OWNER" in
  control|directory|admin|system|owner|default)
    echo "Not deploying: CLOUD_AGENTS_OWNER cannot be reserved name '$CLOUD_AGENTS_OWNER'. Pick a handle such as your GitHub username." >&2
    exit 1
    ;;
esac
export CLOUD_AGENTS_OWNER

if [ -n "${ACCESS_TEAM_DOMAIN:-}" ]; then
  ACCESS_TEAM_DOMAIN="$(node -e 'process.stdout.write(process.argv[1].trim().replace(/^https?:\/\//i, "").replace(/\/+$/, ""))' "$ACCESS_TEAM_DOMAIN")"
  export ACCESS_TEAM_DOMAIN
fi

if [ -n "${API_TOKEN:-}" ] && [ "${#API_TOKEN}" -lt 32 ]; then
  echo "Not deploying: API_TOKEN must be at least 32 characters (generate one with: openssl rand -hex 32)." >&2
  exit 1
fi

secrets_file=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  case "${args[$i]}" in
    --secrets-file)
      if ((i + 1 < ${#args[@]})); then
        secrets_file="${args[$((i + 1))]}"
      fi
      ;;
    --secrets-file=*)
      secrets_file="${args[$i]#--secrets-file=}"
      ;;
  esac
done
if [ -n "$secrets_file" ] && [ -f "$secrets_file" ]; then
  node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const raw = fs.readFileSync(process.argv[1], "utf8");
    let data;
    try {
      const parsed = JSON.parse(raw);
      data = parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      data = util.parseEnv(raw);
    }
    const token = typeof data.API_TOKEN === "string" ? data.API_TOKEN : "";
    if (token !== "" && token.length < 32) {
      console.error("Not deploying: API_TOKEN in " + process.argv[1] + " must be at least 32 characters (generate one with: openssl rand -hex 32).");
      process.exit(1);
    }
  ' "$secrets_file"
fi

# Check prerequisites before slow container builds.
subdomain_resp="$(cf_curl -sS -w '\n%{http_code}' \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain")"
subdomain_code="$(printf '%s' "$subdomain_resp" | tail -n1)"
subdomain_body="$(printf '%s' "$subdomain_resp" | sed '$d')"
subdomain="$(printf '%s' "$subdomain_body" | node -e 'try { const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (d?.result?.subdomain) process.stdout.write(d.result.subdomain); } catch {}')"
if [ "$subdomain_code" != "200" ] || [ -z "$subdomain" ]; then
  echo "Not deploying: no workers.dev subdomain is registered for account $CLOUDFLARE_ACCOUNT_ID (HTTP $subdomain_code). Register one at https://dash.cloudflare.com/$CLOUDFLARE_ACCOUNT_ID/workers-and-pages first." >&2
  exit 1
fi
# GitHub's webhooks need an address without a sign-in, which the custom domain has.
export WORKER_ORIGIN="https://${CLOUD_AGENTS_WORKER:-cloud-agents}.$subdomain.workers.dev"

if [ "${CLOUD_AGENTS_WORKER:-cloud-agents}" = cloud-agents ] && [ -z "${WORKERS_CI:-}" ]; then
  r2_resp="$(cf_curl -sS -w '\n%{http_code}' \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets")"
  r2_code="$(printf '%s' "$r2_resp" | tail -n1)"
  r2_body="$(printf '%s' "$r2_resp" | sed '$d')"
  if [ "$r2_code" != "200" ]; then
    r2_disabled="$(printf '%s' "$r2_body" | node -e 'try { const d = JSON.parse(require("fs").readFileSync(0, "utf8")); const disabled = Array.isArray(d?.errors) && d.errors.some(e => e?.code === 10042 || /enable r2/i.test(String(e?.message ?? ""))); if (disabled) process.stdout.write("1"); } catch {}')"
    if [ "$r2_disabled" = "1" ] || [ "$r2_code" = "403" ]; then
      echo "Not deploying: R2 Object Storage is not enabled on account $CLOUDFLARE_ACCOUNT_ID. Enable R2 at https://dash.cloudflare.com/$CLOUDFLARE_ACCOUNT_ID/r2/overview first." >&2
      exit 1
    fi
  fi
fi

node scripts/prepare-container.mjs
node scripts/prepare-skills.mjs
images="$(node scripts/images.mjs)"
eval "$images"

if [ "$using_wrangler_token" = 1 ]; then
  if ! refresh_wrangler_token; then
    echo "Not deploying: could not refresh Wrangler sign-in after container builds. Run 'npx wrangler login' and retry." >&2
    exit 1
  fi
fi

tag="$(git rev-parse --short=10 HEAD 2>/dev/null || echo "tarball")"
commit_msg="$(git log -1 --format=%s 2>/dev/null | cut -c1-90 || true)"
: "${commit_msg:=deploy}"
WORKER_REVISION="$tag"
# A test copy deployed again from the same commit can tell the new code from the old by this.
if [[ "${CLOUD_AGENTS_WORKER:-}" == cloud-agents-test-* && -n "${E2E_DEPLOY_ID:-}" ]]; then
  WORKER_REVISION="$tag+$E2E_DEPLOY_ID"
fi
export WORKER_REVISION
node scripts/check-settings.mjs
# --force: this script is the only way the Worker is deployed, so there is no remote change to protect.
deploy() {
  ./node_modules/.bin/cf deploy --force --tag "$tag" --message "$commit_msg" "$@"
}
said="$(mktemp)"
trap 'rm -f "$said"' EXIT
# agent-default (not a user rule): 2026-12-30
attempts=3
for ((attempt = 1; ; attempt++)); do
  status=0
  { deploy "$@" 2>&1 >&3 | tee "$said" >&2; } 3>&1 || status=$?
  if [ "$status" = 0 ] || [ "$attempt" = "$attempts" ]; then
    exit "$status"
  fi
  output="$(tr -s ' │\n' ' ' <"$said")"
  case "$output" in
    # cf looks up a new class's namespace once, and Cloudflare's list can lack it just after the upload. cf then leaves
    # out the containers and the address, and its advice is to run it again.
    *'application settings were not fully applied'*)
      reason="Cloudflare did not take the containers' settings."
      ;;
    # cf sends an upload again when its answer is lost or a 5xx, with the same single-use token for the assets. When
    # Cloudflare had taken the first one, it refuses the second, and cf leaves out the containers and the address. Only a
    # new run gets a new token.
    *'Completion token has already been consumed'*)
      reason="Cloudflare took the upload, but cf did not get its answer and sent it again."
      ;;
    *)
      exit "$status"
      ;;
  esac
  echo "$reason Deploying again ($((attempt + 1)) of $attempts)." >&2
  sleep "${DEPLOY_RETRY_SECONDS:-5}"
done
