#!/bin/sh
# Install and load a macOS LaunchAgent that sends a personal instructions file to the Worker whenever it changes.
set -eu

if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <file, such as ~/.pi/agent/AGENTS.md>" >&2
  exit 1
fi
file="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
repo_dir="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$repo_dir/.env" ]; then
  dotenv_exports="$(node -e '
    const fs = require("node:fs");
    const util = require("node:util");
    const parsed = util.parseEnv(fs.readFileSync(process.argv[1], "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      process.stdout.write(`export ${key}=\x27${String(value).replaceAll("\x27", "\x27\\\x27\x27")}\x27\n`);
    }
  ' "$repo_dir/.env")"
  eval "$dotenv_exports"
fi
label="${LAUNCHD_LABEL_PREFIX:-dev.cloud-agents}.cloud-agents-publish-instructions"
node_bin="$(command -v node)"
plist="$HOME/Library/LaunchAgents/$label.plist"
log_file="$HOME/Library/Logs/cloud-agents-publish-instructions.log"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

# agent-default (not a user rule): 2026-12-22 — also daily, in case the Mac was offline when the file changed.
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$label</string>
	<key>ProgramArguments</key>
	<array>
		<string>$node_bin</string>
		<string>$repo_dir/cli/cloud-agents.ts</string>
		<string>instructions</string>
		<string>push</string>
		<string>$file</string>
	</array>
	<key>WatchPaths</key>
	<array>
		<string>$file</string>
	</array>
	<key>StartInterval</key>
	<integer>86400</integer>
	<key>RunAtLoad</key>
	<true/>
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
