#!/usr/bin/env bash
set -euo pipefail

# Installs a macOS LaunchAgent that keeps an outbound Mac/Rex runner connected to cloud-agents.
# Usage: scripts/install-mac-runner.sh <runner-id> [cwd]

RUNNER_ID="${1:-mac}"
RUNNER_CWD="${2:-$HOME/projects}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$REPO_DIR/.env" ]; then
  set -a
  # shellcheck source=/dev/null
  . "$REPO_DIR/.env"
  set +a
fi
LABEL="${LAUNCHD_LABEL_PREFIX:-dev.cloud-agents}.cloud-agents-runner.${RUNNER_ID}"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG="$HOME/Library/Logs/cloud-agents-runner-${RUNNER_ID}.log"
NODE_BIN="$(command -v node)"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${REPO_DIR}/cli/cloud-agents.ts</string>
    <string>runner</string>
    <string>start</string>
    <string>${RUNNER_ID}</string>
    <string>--cwd</string>
    <string>${RUNNER_CWD}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${HOME}/.local/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG}</string>
  <key>StandardErrorPath</key>
  <string>${LOG}</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed and started LaunchAgent ${LABEL} (logs: ${LOG})"
