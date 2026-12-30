#!/bin/bash
set -euo pipefail
out=$(realpath "${1:?Usage: scripts/pack-browser.sh OUTPUT.tar.zst}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{lib,locales,fonts,licenses}
cat > "$work/fonts.conf" <<'XML'
<fontconfig>
  <dir>/opt/remote-browser/fonts</dir>
  <cachedir prefix="xdg">fontconfig</cachedir>
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
  <alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>
</fontconfig>
XML
cp /opt/tools/node_modules/agent-browser/LICENSE "$work/licenses/agent-browser"
cp -r /usr/share/common-licenses "$work/licenses/"
/usr/bin/google-chrome --version | tee "$work/chrome-version"
/usr/local/bin/agent-browser --version | tee "$work/agent-browser-version"
cp -L /usr/bin/certutil /usr/local/bin/agent-browser "$work/"
cp -r /usr/share/fonts/truetype/{dejavu,liberation} "$work/fonts/"
cd /opt/google/chrome
cp chrome chrome_crashpad_handler chrome_{100,200}_percent.pak resources.pak icudtl.dat v8_context_snapshot.bin libvk_swiftshader.so libvulkan.so.1 vk_swiftshader_icd.json "$work/"
cp locales/en-US*.pak "$work/locales/"
cd "$work"
# NSS loads these modules by name, so ldd does not list them.
cp -L /usr/lib/x86_64-linux-gnu/{libfreebl3,libfreeblpriv3,libnssckbi,libnssdbm3,libsoftokn3,libssl3}.so lib/
cp /usr/lib/x86_64-linux-gnu/{libfreebl3,libfreeblpriv3,libnssdbm3,libsoftokn3}.chk lib/
binaries=(chrome chrome_crashpad_handler agent-browser certutil)
ldd "${binaries[@]}" lib/*.so ./*.so* > libraries
if grep 'not found' libraries >&2; then exit 1; fi
awk '$2 == "=>" && $3 ~ /^\// {print $3}' libraries | sort -u | xargs cp -Lt lib/
rm libraries
cp -L /lib64/ld-linux-x86-64.so.2 lib/
libs=()
for lib in lib/*; do
  libs+=("/usr/lib/x86_64-linux-gnu/${lib##*/}")
done
dpkg-query -S "${libs[@]}" /usr/bin/certutil /usr/share/fonts/truetype/{dejavu,liberation}/*.ttf \
  | cut -d: -f1 | sort -u | while read -r package; do
      cp "/usr/share/doc/$package/copyright" "licenses/$package"
      dpkg-query -W "$package"
    done > licenses/packages
# The guests use an older glibc than the Cloudflare image. Keep its loader and libs together.
for file in "${binaries[@]}"; do
  patchelf --set-interpreter /opt/remote-browser/lib/ld-linux-x86-64.so.2 --force-rpath --set-rpath '$ORIGIN/lib' "$file"
done
tar --sort=name --mtime=@0 --owner=0 --group=0 -cf - . | zstd -T2 -10 -o "$out"
sha256sum "$out"
stat -c '%s bytes' "$out"
