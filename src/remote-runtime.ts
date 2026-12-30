export const RUNTIME_PACKAGES = [
  {
    name: "node.tar.xz",
    url: "https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz",
    sha256: "382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae",
    size: 34_979_808,
  },
  {
    name: "pillow.whl",
    url: "https://files.pythonhosted.org/packages/36/46/f509b74787f40ce0627501089d630b2c741b63b244c1f40b640b3b01e181/pillow-13.0.0-cp311-cp311-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl",
    sha256: "a625df9a2a5597fa5e5266e01aefc82604bb85d291e3547981e863560d75da6c",
    size: 7_140_667,
  },
  {
    name: "zstd.deb",
    url: "https://deb.debian.org/debian/pool/main/libz/libzstd/zstd_1.5.4+dfsg2-5_amd64.deb",
    sha256: "3f6f833ae2fd533a0c9238310aef1148f51a64aa5d5f1278451ddc793d4d6d15",
    size: 700_656,
  },
];

// Cloudflare Workers static assets have a 25 MiB per-file limit.
export const RUNTIME_ASSETS = RUNTIME_PACKAGES.flatMap(({ name, size }) =>
  name === "node.tar.xz"
    ? [
        { archive: name, name: "node-0", size: Math.ceil(size / 2) },
        { archive: name, name: "node-1", size: Math.floor(size / 2) },
      ]
    : [{ archive: name, name, size }],
);

export const RUNTIME_READY = `test "$(node --version)" = v26.15.1 &&
test "$(npm --version)" = 11.21.3 &&
python3 -I -c 'import PIL, PIL.Image, sys; sys.exit(PIL.__version__ != "13.0.0")' &&
zstd --version | grep -Fq 'v1.5.4,'`;

const install = `sha256sum -c - <<'SHA'
${RUNTIME_PACKAGES.map(({ name, sha256 }) => `${sha256}  ${name}`).join("\n")}
SHA
rm -rf /usr/local/lib/node_modules/npm
rm -f /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx
tar -xJf node.tar.xz -C /usr/local --no-same-owner --strip-components 1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md
python3 -I -c 'import sysconfig, zipfile; zipfile.ZipFile("pillow.whl").extractall(sysconfig.get_path("platlib"))'
dpkg-deb -x zstd.deb zstd-package
install -m 755 zstd-package/usr/bin/zstd /usr/local/bin/zstd
hash -r
${RUNTIME_READY}`;

function installer(acquire: string) {
  return `(
set -e
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
${acquire}
${install}
)`;
}

export const RUNTIME_INSTALL = installer(`cat /tmp/node-0 /tmp/node-1 > node.tar.xz
rm /tmp/node-0 /tmp/node-1
mv /tmp/pillow.whl /tmp/zstd.deb .`);

export const RUNTIME_BAKE = installer(
  RUNTIME_PACKAGES.map(({ name, url }) => `curl -fsSL -o ${name} '${url}'`).join("\n"),
);
