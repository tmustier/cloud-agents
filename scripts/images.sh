#!/usr/bin/env bash
# Sees to it that the images of this checkout are published: npm run images [-- --publish]
# --publish has Cloudflare build a commit that isn't on main, or one whose build failed.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/test-cloudflare.sh
node scripts/prepare-container.mjs
node scripts/prepare-skills.mjs
node scripts/images.mjs "$@" >/dev/null
