#!/bin/sh
set -eu
archive=${1:?Usage: install-browser.sh ARCHIVE SHA256}
expected=${2:?Missing browser SHA256}
actual=$(sha256sum < "$archive")
if [ "${actual%% *}" != "$expected" ]; then
  echo 'Browser archive SHA256 mismatch' >&2
  exit 1
fi
work=$(mktemp -d /opt/remote-browser.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
tar --zstd --no-same-owner -xf "$archive" -C "$work"
printf '%s\n' "$expected" > "$work/sha256"
chmod 755 "$work"
rm -rf /opt/remote-browser
mv "$work" /opt/remote-browser
