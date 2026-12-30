export const SAILBOX_INSTALL = `python3 -I -c '
import base64, gzip, subprocess, sys
with gzip.GzipFile(fileobj=sys.stdin.buffer) as packages:
    for archive in packages.read().splitlines():
        subprocess.run(["dpkg-deb", "-x", "-", "/opt/squashfuse"], input=base64.b64decode(archive, validate=True), check=True)
'
cat >/sbin/mount.squashfs <<'MOUNT'
#!/bin/sh
export LD_LIBRARY_PATH=/opt/squashfuse/lib/x86_64-linux-gnu
exec /opt/squashfuse/usr/bin/squashfuse -o ro "$1" "$2" 9>&- </dev/null >/dev/null
MOUNT
chmod +x /sbin/mount.squashfs`;
