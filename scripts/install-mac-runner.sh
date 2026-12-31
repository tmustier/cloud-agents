#!/usr/bin/env bash
set -euo pipefail

# Installs a macOS LaunchAgent that keeps an outbound local Mac runner connected to cloud-agents. The runner gets its
# own copy of its code and helper, so that this checkout can change under it. Run it again to update that copy: a runner
# that is up moves to it once no agent is using it. It also works when run through that very runner.
# Usage: scripts/install-mac-runner.sh [runner-id] [cwd]
# Without a cwd it keeps the one installed before, or else takes ~/projects.

RUNNER_ID="${1:-mac}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$REPO_DIR/.env" ]; then
  dotenv_exports="$(node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const parsed = util.parseEnv(fs.readFileSync(process.argv[1], "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      process.stdout.write(`export ${key}=\x27${String(value).replaceAll("\x27", "\x27\\\x27\x27")}\x27\n`);
    }
  ' "$REPO_DIR/.env")"
  eval "$dotenv_exports"
fi

if ! [[ "$RUNNER_ID" =~ ^[a-z0-9][a-z0-9._-]{0,31}$ ]]; then
  echo "Invalid runner id: $RUNNER_ID" >&2
  exit 1
fi

xml_escape() {
  node -e '
    const s = process.argv[1];
    process.stdout.write(
      s.replaceAll("&", "&amp;")
       .replaceAll("<", "&lt;")
       .replaceAll(">", "&gt;")
       .replaceAll("\"", "&quot;")
       .replaceAll("\x27", "&apos;")
    );
  ' "$1"
}

LABEL="${LAUNCHD_LABEL_PREFIX:-dev.cloud-agents}.cloud-agents-runner.${RUNNER_ID}"
if [ -z "${LAUNCHD_LABEL_PREFIX:-}" ]; then
  for existing in "$HOME"/Library/LaunchAgents/*.cloud-agents-runner."$RUNNER_ID".plist; do
    if [ -f "$existing" ]; then LABEL="$(basename "$existing" .plist)"; fi
  done
fi
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG="$HOME/Library/Logs/cloud-agents-runner-${RUNNER_ID}.log"
DOMAIN="gui/$(id -u)"

# macOS ties permissions such as Full Disk Access to the path of the program, so an installed runner keeps its Node.
installed() {
  [ -f "$PLIST" ] && plutil -convert json -o - "$PLIST" | node -e '
    const { ProgramArguments: args = [] } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const value = process.argv[1] === "node" ? args[0] : args[args.indexOf("--cwd") + 1];
    if (args.includes("--cwd") || process.argv[1] === "node") process.stdout.write(value ?? "");
  ' "$1"
}
NODE_BIN="$(installed node || true)"
if ! [ -x "$NODE_BIN" ]; then NODE_BIN="$(command -v node)"; fi
RUNNER_CWD="${2:-$(installed cwd || true)}"
RUNNER_CWD="${RUNNER_CWD:-$HOME/projects}"
if ! node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const cwd = process.argv[1];
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) process.exit(1);
  }
  if (!path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) process.exit(1);
' "$RUNNER_CWD"; then
  echo "RUNNER_CWD must be an existing absolute directory with no newlines or control characters." >&2
  exit 1
fi

ENTRY="$("$NODE_BIN" "$REPO_DIR/cli/runner-copy.ts" "$RUNNER_ID" "$RUNNER_CWD")"

LABEL_XML="$(xml_escape "$LABEL")"
NODE_BIN_XML="$(xml_escape "$NODE_BIN")"
ENTRY_XML="$(xml_escape "$ENTRY")"
RUNNER_ID_XML="$(xml_escape "$RUNNER_ID")"
RUNNER_CWD_XML="$(xml_escape "$RUNNER_CWD")"
HOME_XML="$(xml_escape "$HOME")"
LOG_XML="$(xml_escape "$LOG")"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

NEW_PLIST="$(mktemp)"
cat >"$NEW_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL_XML}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN_XML}</string>
    <string>${ENTRY_XML}</string>
    <string>${RUNNER_ID_XML}</string>
    <string>--cwd</string>
    <string>${RUNNER_CWD_XML}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${HOME_XML}/.local/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_XML}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_XML}</string>
</dict>
</plist>
EOF

if cmp -s "$NEW_PLIST" "$PLIST" && launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  rm "$NEW_PLIST"
  echo "Updated the copy of ${LABEL}. The runner moves to it within half a minute of being idle (logs: ${LOG})"
  exit 0
fi
mv "$NEW_PLIST" "$PLIST"
touch "$LOG"
LOG_START="$(wc -c <"$LOG")"

# Stopping the runner ends what runs through it, this script included, so a process of its own does the exchange.
"$NODE_BIN" -e '
  const { spawn } = require("node:child_process");
  const log = require("node:fs").openSync(process.argv[4], "a");
  const script = `
    launchctl bootout "$1/$2" 2>/dev/null
    for _ in $(seq 60); do
      launchctl print "$1/$2" >/dev/null 2>&1 || break
      sleep 1
    done
    for _ in $(seq 60); do
      launchctl bootstrap "$1" "$3" 2>/dev/null
      if launchctl print "$1/$2" >/dev/null 2>&1; then exit 0; fi
      sleep 1
    done
    echo "launchctl could not start $2 again"`;
  spawn("/bin/bash", ["-c", script, "exchange", ...process.argv.slice(1, 4)], {
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
' "$DOMAIN" "$LABEL" "$PLIST" "$LOG"

for _ in $(seq 60); do
  if tail -c "+$((LOG_START + 1))" "$LOG" | grep "connected to" >/dev/null; then
    echo "The runner ${RUNNER_ID} is connected, from its own copy (logs: ${LOG})"
    exit 0
  fi
  sleep 1
done
echo "The runner ${RUNNER_ID} has not connected yet. The end of ${LOG}:" >&2
tail -n 15 "$LOG" >&2
exit 1
