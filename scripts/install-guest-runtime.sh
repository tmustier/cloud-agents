#!/bin/sh
set -eu
version=$1
root=${2%/}
install -D -m 644 desktop/chrome-policy.json "$root/etc/opt/chrome/policies/managed/cloud-agents.json"
install -D -m 755 scripts/install-browser.sh "$root/usr/local/libexec/install-browser.sh"
install -m 755 scripts/guest-browser/ensure-guest-browser "$root/usr/local/libexec/"
python3 -I -c 'import json; m=json.load(open("src/browser-parts.json")); print(m["sha256"]); [print(p["sha256"]) for p in m["parts"]]' > "$root/usr/local/libexec/guest-browser-parts"
install -D -m 755 scripts/guest-browser/google-chrome "$root/usr/bin/google-chrome"
ln -sf google-chrome "$root/usr/bin/chromium"
ln -sf google-chrome "$root/usr/bin/google-chrome-stable"
install -D -m 755 scripts/guest-browser/agent-browser "$root/usr/local/bin/agent-browser"
find skills -type f -print > required
if [ -e "$root/opt/skills" ]; then mv "$root/opt/skills" previous; fi
mv skills "$root/opt/skills"
mv required "$root/opt/skills/.runtime-files"
printf '%s\n' "$version" > "$root/opt/skills/.runtime-version"
