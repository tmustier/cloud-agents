#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Parity probe failed at line $LINENO: $BASH_COMMAND" >&2' ERR

node_version=$(node -v)
npm_version=$(npm -v)
echo "Node $node_version, npm $npm_version"
[[ $node_version == v26.15.1 && $npm_version == 11.21.3 ]]
python3 --version
git --version
for name in theory-of-mind docx pdf xlsx socratic-tutor unslop visual-verify; do
  test -s "/opt/skills/$name/SKILL.md"
done
test -s /opt/skills/docx/scripts/templates/comments.xml
test -s /opt/skills/xlsx/scripts/office/schemas/ISO-IEC29500-4_2016/sml.xsd
printf '{"form_fields":[]}' | python3 /opt/skills/pdf/scripts/check_bounding_boxes.py /dev/stdin | grep -F SUCCESS
echo 'Built-in skill files and Python helper passed'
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
python3 -I - <<'PY'
import socket, subprocess
with socket.socket() as server:
    server.bind(('127.0.0.1', 0))
    server.listen()
    port = format(server.getsockname()[1], '04X')
    version = subprocess.check_output(['npm', 'view', 'is-number@7.0.0', 'version', '--fetch-retries=0', '--cache', 'npm-cache'], text=True)
    if version.strip() != '7.0.0':
        raise ValueError('Fresh npm lookup failed')
    with open('/proc/net/tcp') as sockets:
        listeners = [line.split()[1] for line in sockets if line.split()[3] == '0A' and line.split()[1].endswith(':' + port)]
    if listeners != ['0100007F:' + port]:
        raise ValueError('Loopback server acquired an extra listener')
print('npm and localhost passed')
PY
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
google-chrome --version | grep -F '159.0.8154.112'
agent-browser --version | grep -F '0.45.1'
google-chrome --headless=new --no-sandbox --disable-dev-shm-usage --user-data-dir="$tmp/profile" --dump-dom 'data:text/html,<script>document.title="headless"</script>' 2>chrome-errors | grep -F '<title>headless</title>'
echo 'sandbox parity passed'
