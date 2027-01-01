import kb from "../container/kb?raw";

export const KB_BOOTSTRAP = `cat > /usr/local/bin/kb <<'KB_WRAPPER'
${kb}
KB_WRAPPER
chmod +x /usr/local/bin/kb
touch /run/kb-on-demand`;

/** Puts what Debian packages hold, as `scripts/debian-packages.ts` packs them, from stdin in a folder of their own. */
export const unpackPackages = (folder: string) => `python3 -I -c '
import base64, gzip, subprocess, sys
with gzip.GzipFile(fileobj=sys.stdin.buffer) as packages:
    for archive in packages.read().splitlines():
        subprocess.run(["dpkg-deb", "-x", "-", sys.argv[1]], input=base64.b64decode(archive, validate=True), check=True)
' "${folder}"`;
