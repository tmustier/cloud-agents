import { unpackPackages } from "./remote-bootstrap";

export const SQUASH_TOOLS = "/opt/squashfuse";
export const SAILBOX_INSTALL = `${unpackPackages(SQUASH_TOOLS)}
cat >/sbin/mount.squashfs <<'MOUNT'
#!/bin/sh
export LD_LIBRARY_PATH=${SQUASH_TOOLS}/lib/x86_64-linux-gnu
exec ${SQUASH_TOOLS}/usr/bin/squashfuse -o ro "$1" "$2" 9>&- </dev/null >/dev/null
MOUNT
chmod +x /sbin/mount.squashfs`;
