#!/bin/sh
# Install and load a macOS LaunchAgent that publishes the knowledge base snapshot to R2 whenever origin/main moves.
set -eu

repo_dir="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$repo_dir/.env" ]; then
  set -a
  . "$repo_dir/.env"
  set +a
fi
label="${LAUNCHD_LABEL_PREFIX:-dev.cloud-agents}.cloud-agents-publish-kb"
node_bin="$(dirname "$(command -v node)")"
plist="$HOME/Library/LaunchAgents/$label.plist"
log_file="$HOME/Library/Logs/cloud-agents-publish-kb.log"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

# agent-default (not a user rule): 2026-12-09 — check origin/main hourly (no-op when unchanged) so nightly pushes land in R2 automatically.
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$label</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/sh</string>
		<string>$repo_dir/scripts/publish-kb.sh</string>
	</array>
	<key>WorkingDirectory</key>
	<string>$repo_dir</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>$node_bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
	</dict>
	<key>StartInterval</key>
	<integer>3600</integer>
	<key>RunAtLoad</key>
	<true/>
	<key>Nice</key>
	<integer>10</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>$log_file</string>
	<key>StandardErrorPath</key>
	<string>$log_file</string>
</dict>
</plist>
EOF

uid="$(id -u)"
launchctl bootout "gui/$uid" "$plist" 2>/dev/null || true
launchctl bootstrap "gui/$uid" "$plist"
echo "Installed and loaded $label ($plist)"
