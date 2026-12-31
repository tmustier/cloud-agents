#!/usr/bin/env bash
set -euo pipefail

# Installs a macOS LaunchAgent that keeps an outbound local Mac runner connected to cloud-agents.
# Usage: scripts/install-mac-runner.sh <runner-id> [cwd]

RUNNER_ID="${1:-mac}"
RUNNER_CWD="${2:-$HOME/projects}"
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
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG="$HOME/Library/Logs/cloud-agents-runner-${RUNNER_ID}.log"
NODE_BIN="$(command -v node)"

LABEL_XML="$(xml_escape "$LABEL")"
NODE_BIN_XML="$(xml_escape "$NODE_BIN")"
REPO_DIR_XML="$(xml_escape "$REPO_DIR")"
RUNNER_ID_XML="$(xml_escape "$RUNNER_ID")"
RUNNER_CWD_XML="$(xml_escape "$RUNNER_CWD")"
HOME_XML="$(xml_escape "$HOME")"
LOG_XML="$(xml_escape "$LOG")"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL_XML}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN_XML}</string>
    <string>${REPO_DIR_XML}/cli/cloud-agents.ts</string>
    <string>runner</string>
    <string>start</string>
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

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed and started LaunchAgent ${LABEL} (logs: ${LOG})"
