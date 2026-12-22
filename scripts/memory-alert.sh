#!/usr/bin/env bash
# Creates or updates the Cloudflare alert that emails when an agent runs out of memory.
# Usage: scripts/memory-alert.sh <email>...
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
# shellcheck source=/dev/null
. ./.env
set +a
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID in .env (see .env.example)}"
[ $# -gt 0 ] || { echo "usage: $0 <email>..." >&2; exit 1; }

worker="${CLOUD_AGENTS_WORKER:-cloud-agents}"
name="$worker: agent out of memory"
body="$(WORKER="$worker" NAME="$name" node - "$@" <<'JS'
const { WORKER, NAME, CLOUDFLARE_ACCOUNT_ID } = process.env;
// agent-default (not a user rule): 2026-12-22 — checked every 5 minutes, repeated hourly while it lasts.
const query = `SELECT COUNT(*) AS value FROM logs.workersLogs
WHERE accountTag = '${CLOUDFLARE_ACCOUNT_ID}' AND scriptName = '${WORKER}'
  AND (error LIKE '%exceeded its memory limit%' OR attributes['event'] = 'agent_out_of_memory')`;
console.log(JSON.stringify({
  name: NAME,
  description: "An agent went over its 128 MB of memory, or its host kept stopping until the run failed. See docs/image-memory-rca.md in tmustier/cloud-agents.",
  alert_type: "custom_analytics",
  enabled: true,
  alert_interval: "1h",
  mechanisms: { email: process.argv.slice(2).map((id) => ({ id })) },
  filters: {
    source: ["sql_api"],
    selectors: [query],
    alert_trigger_preferences: ["threshold"],
    alert_trigger_preferences_operator: [">"],
    alert_trigger_preferences_value: ["0"],
    alert_trigger_preferences_short_window: ["5m"],
    execution_interval: ["5m"],
  },
}));
JS
)"
id="$(npx cf alerting policies list | NAME="$name" node -e '
  const found = JSON.parse(require("fs").readFileSync(0)).find((p) => p.name === process.env.NAME);
  process.stdout.write(found?.id ?? "")')"
if [ -n "$id" ]; then
  npx cf alerting policies update "$id" --body "$body"
else
  npx cf alerting policies create --body "$body"
fi
