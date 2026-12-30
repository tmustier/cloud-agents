#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Parity probe failed at line $LINENO: $BASH_COMMAND" >&2' ERR

node_version=$(node -v)
npm_version=$(npm -v)
echo "Node $node_version, npm $npm_version"
[[ $node_version == v26.15.1 && $npm_version == 11.21.3 ]]
python3 --version
git --version
tmp=$(mktemp -d /workspace/.parity.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q source
python3 -I - <<'PY'
from PIL import Image, __version__
print('Pillow', __version__)
if __version__ != '13.0.0':
    raise ValueError('Pillow version mismatch')
Image.new('RGB', (3, 2), (12, 34, 56)).save('source/pixel.png')
with Image.open('source/pixel.png') as image:
    if image.getpixel((2, 1)) != (12, 34, 56):
        raise ValueError('Pillow PNG round trip failed')
PY
git -C source add pixel.png
npm view is-number@7.0.0 version --fetch-retries=0 --cache "$tmp/npm-cache" | grep -Fx 7.0.0
tar -C source -cf - . | zstd -1 -q > workspace.tar.zst
tar -tf workspace.tar.zst | grep -Fx ./pixel.png
mkdir restored
zstd -dc < workspace.tar.zst | tar -x -C restored
git -C restored diff --exit-code
git -C restored ls-files --error-unmatch pixel.png
node --input-type=module <<'JS'
const response = await fetch('https://registry.npmjs.org/npm/latest');
if (!response.ok || (await response.json()).name !== 'npm') {
  throw new Error(`npm registry: ${response.status}`);
}
JS
echo 'sandbox parity passed'
