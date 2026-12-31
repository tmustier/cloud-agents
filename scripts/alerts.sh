#!/usr/bin/env bash
# Usage: scripts/alerts.sh [--job-watch] <email>...
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  dotenv_exports="$(node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const parsed = util.parseEnv(fs.readFileSync(".env", "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      process.stdout.write(`export ${key}=\x27${String(value).replaceAll("\x27", "\x27\\\x27\x27")}\x27\n`);
    }
  ')"
  eval "$dotenv_exports"
fi
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID in .env (see .env.example)}"
[ $# -gt 0 ] || { echo "usage: $0 <email>..." >&2; exit 1; }

worker="${CLOUD_AGENTS_WORKER:-cloud-agents}"
operator='>'
threshold=0
window=5m

alert() {
  local name="$1" description="$2" condition="$3" body id
  shift 3
  body="$(WORKER="$worker" NAME="$name" DESCRIPTION="$description" CONDITION="$condition" \
    OPERATOR="$operator" THRESHOLD="$threshold" WINDOW="$window" node - "$@" <<'JS'
const { WORKER, NAME, DESCRIPTION, CONDITION, CLOUDFLARE_ACCOUNT_ID } = process.env;
// agent-default (not a user rule): 2026-12-22 — checked every 5 minutes, repeated hourly while it lasts.
const query = `SELECT COUNT(*) AS value FROM logs.workersLogs
WHERE accountTag = '${CLOUDFLARE_ACCOUNT_ID}' AND scriptName = '${WORKER}'
  AND (${CONDITION})`;
console.log(JSON.stringify({
  name: NAME,
  description: DESCRIPTION,
  alert_type: "custom_analytics",
  enabled: true,
  alert_interval: "1h",
  mechanisms: { email: process.argv.slice(2).map((id) => ({ id })) },
  filters: {
    source: ["sql_api"],
    selectors: [query],
    alert_trigger_preferences: ["threshold"],
    alert_trigger_preferences_operator: [process.env.OPERATOR],
    alert_trigger_preferences_value: [process.env.THRESHOLD],
    alert_trigger_preferences_short_window: [process.env.WINDOW],
    execution_interval: ["5m"],
  },
}));
JS
)"
  id="$(./node_modules/.bin/cf alerting policies list | NAME="$name" node -e '
    const found = JSON.parse(require("fs").readFileSync(0)).find((p) => p.name === process.env.NAME);
    process.stdout.write(found?.id ?? "")')"
  if [ -n "$id" ]; then
    ./node_modules/.bin/cf alerting policies update "$id" --body "$body"
  else
    ./node_modules/.bin/cf alerting policies create --body "$body"
  fi
}

if [ "$1" = --job-watch ]; then
  [ "$#" -ge 2 ] || { echo "usage: $0 --job-watch <email>..." >&2; exit 1; }
  shift
  : "${CLOUD_AGENTS_OWNER:?Set CLOUD_AGENTS_OWNER in .env}"
  [[ "$CLOUD_AGENTS_OWNER" =~ ^[A-Za-z0-9_.@-]+$ ]] || exit 1
  # agent-default (not a user rule): 2026-12-24 — three ten-minute checks without a heartbeat.
  operator='<'
  threshold=1
  window=30m
  # One for all jobs, as Cloudflare allows an account 5 alerts of this kind.
  alert "$worker: job watch is silent" \
    "No scheduled job was checked in 30 minutes. See cloud-agents jobs watches, Slack delivery and Worker availability. The jobs themselves may be healthy." \
    "timestamp >= NOW() - INTERVAL '30' MINUTE AND attributes['owner'] = '$CLOUD_AGENTS_OWNER' AND attributes['event'] = 'job_watch_ok'" "$@"
  exit 0
fi

alert "$worker: agent out of memory" \
  "An agent went over its 128 MB of memory, or its host kept stopping until the run failed. See docs/image-memory-rca.md." \
  "error LIKE '%exceeded its memory limit%' OR attributes['event'] = 'agent_out_of_memory'" "$@"

# The logs also hold agents' requests to other sites, whose errors are not the Worker's.
own="url LIKE 'https://$worker.%'"
[ "$worker" != "cloud-agents" ] || [ -z "${CLOUD_AGENTS_DOMAIN:-}" ] || own="$own OR url LIKE 'https://$CLOUD_AGENTS_DOMAIN/%'"
alert "$worker: failing" \
  "The Worker answered with an error or crashed. Agents cannot report this themselves: their own alerts go through it." \
  "(httpStatus >= 500 AND ($own)) OR attributes['\$workers.outcome'] = 'exception' OR attributes['\$workers.outcome'] = 'exceededCpu'" "$@"
