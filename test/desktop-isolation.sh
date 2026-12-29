#!/bin/bash
# Runs in a fresh test agent, with its own desktop and Chrome profile.
set -euo pipefail
profile=$HOME/.config/desktop-chrome
owner=(python3 -I /usr/local/sbin/desktop-chrome.py)
other=$(mktemp -d)
google-chrome-stable --headless --no-sandbox --no-first-run --user-data-dir="$other" --remote-debugging-port=0 about:blank </dev/null >"$other/browser.log" 2>&1 &
headless=$!
# Chrome's helpers can still write to its profile for a moment after it has ended.
trap 'kill "$headless" 2>/dev/null || true; wait "$headless" || true; until rm -rf "$other"; do sleep .1; done' EXIT
until test -s "$other/DevToolsActivePort"; do kill -0 "$headless"; sleep .1; done
port=$(head -1 "$other/DevToolsActivePort")
check() {
  curl -fsS "http://127.0.0.1:$port/json/version" >/dev/null
  "${owner[@]}" ready "$profile"
  pid=$(readlink "$profile/SingletonLock")
  pid=${pid##*-}
  [[ "$pid" != "$headless" ]]
}

mkdir -p "$profile"
ln -sfn "$(hostname)-$headless" "$profile/SingletonLock"
desktop >/dev/null &
first=$!
desktop >/dev/null
wait "$first"
check
old=$pid
desktop >/dev/null
check
[[ "$pid" == "$old" ]]
mkdir "$other/stale"
ln -s "$(hostname)-$pid" "$other/stale/SingletonLock"
"${owner[@]}" close "$other/stale"
check
kill -KILL "$pid"
desktop >/dev/null
check
[[ "$pid" != "$old" ]]
for route in --route-on --route-off; do
  old=$pid
  desktop "$route" >/dev/null
  check
  [[ "$pid" != "$old" ]]
done
"${owner[@]}" close "$profile"
[[ $("${owner[@]}" status "$profile") == stopped ]]
[[ ! -e /proc/$pid/exe ]]
ln -sfn "$(hostname)-$$" "$profile/SingletonLock"
"${owner[@]}" close "$profile"
desktop >/dev/null
check
