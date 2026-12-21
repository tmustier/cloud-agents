#!/bin/sh
# Publish the searchable part of a knowledge base repository (origin/main) for cloud sandboxes.
# KB_REPO_DIR in .env points at a local clone laid out the way the store's own `kb` command expects.
# Reads the Git objects only, so it never touches the checkout's working tree.
# Skips upload when origin/main has not moved since the last publish (pass --force to override).
set -eu

force=0
for arg in "$@"; do
  if [ "$arg" = "--force" ]; then
    force=1
  fi
done

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
env_file="$(dirname "$0")/../.env"
if [ -f "$env_file" ]; then
  set -a
  . "$env_file"
  set +a
fi
store="${KB_REPO_DIR:?Set KB_REPO_DIR in .env to a local clone of the knowledge base repository}"
state_dir="${XDG_CACHE_HOME:-$HOME/.cache}/cloud-agents"
state_file="$state_dir/kb-published-rev"
lock_dir="$state_dir/publish-kb.lock"

mkdir -p "$state_dir"
if ! mkdir "$lock_dir" 2>/dev/null; then
  echo "kb publish already running"
  exit 0
fi

out="$(mktemp -d)"
trap 'rm -rf "$out" "$lock_dir"' EXIT

git -C "$store" fetch -q origin main
full_rev="$(git -C "$store" rev-parse origin/main)"
short_rev="$(git -C "$store" rev-parse --short origin/main)"

if [ "$force" -eq 0 ] && [ -f "$state_file" ] && [ "$(cat "$state_file")" = "$full_rev" ]; then
  echo "kb snapshot $short_rev already current"
  exit 0
fi

# Raw originals that items read from (`original_path`), wherever they live; kb opens them when it indexes.
git -C "$store" grep -h -o '"original_path": *"[^"]*"' origin/main -- works x \
  | sed -E 's/.*"original_path": *"([^"]*)"/\1/' | grep -v '^works/\|^x/' | sort -u > "$out/originals"
kb_name="$(basename "$(git -C "$store" remote get-url origin)" .git)"
git -C "$store" archive --format=tar \
  --add-virtual-file="REVISION:$kb_name $short_rev, published $(date -u +%Y-%m-%dT%H:%M:%SZ)
" origin/main x works scripts collections ':(glob)raw/x-inbox/*/folder-membership.json' $(cat "$out/originals") \
  | zstd -q -T0 -12 -o "$out/kb-store.tar.zst"

cd "$(dirname "$0")/.."
attempt=1
until npx wrangler r2 object put cloud-agents-kb/kb-store.tar.zst --remote --file "$out/kb-store.tar.zst" \
  --content-type application/zstd >/dev/null; do
  if [ "$attempt" -ge 3 ]; then
    echo "kb upload failed after 3 attempts" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 10
done

printf '%s\n' "$full_rev" > "$state_file.tmp"
mv "$state_file.tmp" "$state_file"
echo "published kb snapshot $short_rev ($(du -h "$out/kb-store.tar.zst" | cut -f1))"
