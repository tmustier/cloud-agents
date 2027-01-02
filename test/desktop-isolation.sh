#!/bin/bash
# Runs in a fresh test agent, with its own desktop and Chrome profile. $1 names the part: startup, routes or shutdown.
set -euo pipefail
profile=$HOME/.config/desktop-chrome
if [ -x /usr/local/sbin/desktop-chrome ]; then
  owner=(/usr/local/sbin/desktop-chrome)
else
  owner=(python3 -I /usr/local/sbin/desktop-chrome.py)
fi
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
case "$1" in
startup)
  ln -sfn "$(hostname)-$headless" "$profile/SingletonLock"
  desktop >/dev/null &
  first=$!
  desktop >/dev/null
  wait "$first"
  check
  old=$pid
  mkdir "$other/bin"
  cat >"$other/bin/python3" <<'SH'
#!/bin/sh
echo "$*" >> "$checks"
exec /usr/bin/python3 "$@"
SH
  printf '#!/bin/sh\nexit 1\n' >"$other/bin/npm"
  chmod +x "$other/bin/"*
  BASH_ENV= checks="$other/checks" PATH="$other/bin:$PATH" agent-browser get url >/dev/null
  if [ -x /usr/local/sbin/desktop-ready ]; then
    [[ ! -s "$other/checks" ]]
  else
    [[ $(wc -l < "$other/checks") == 1 ]]
    grep -q 'desktop-chrome.py ready ' "$other/checks"
  fi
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
  ;;
routes)
  desktop >/dev/null
  check
  for route in --route-on --route-off; do
    old=$pid
    desktop "$route" >/dev/null
    check
    [[ "$pid" != "$old" ]]
  done
  ;;
shutdown)
  desktop >/dev/null
  check
  # Killed with SIGTERM, Chrome loses the tab every time and the cookie often.
  agent-browser open 'https://example.com/?last-moment' >/dev/null
  agent-browser eval 'document.cookie="lastmoment=session"' >/dev/null
  pid=$(readlink "$profile/SingletonLock")
  pid=${pid##*-}
  "${owner[@]}" close "$profile"
  [[ $("${owner[@]}" status "$profile") == stopped ]]
  python3 - "$profile/Default/Cookies" <<'PY'
import sqlite3, sys
assert sqlite3.connect(sys.argv[1]).execute("SELECT 1 FROM cookies WHERE name = 'lastmoment'").fetchone()
PY
  [[ ! -e /proc/$pid/exe ]]
  ln -sfn "$(hostname)-$$" "$profile/SingletonLock"
  "${owner[@]}" close "$profile"
  desktop >/dev/null
  check
  curl -fsS http://127.0.0.1:9222/json | grep -q 'example.com/?last-moment'
  ;;
*)
  echo "Name a part: startup, routes or shutdown" >&2
  exit 2
  ;;
esac
