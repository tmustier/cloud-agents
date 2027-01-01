import { gzipSync } from "node:zlib";
import { guestPackage } from "./guest-packages.ts";

const LZO = [
  "l/lzo2/liblzo2-2_2.10-2_amd64.deb",
  "4f08e092c76e425295a498cd547dc9b8f6a595473f3020ab8c96309b29872636",
] as const;

const SQUASHFS_TOOLS = [
  "s/squashfs-tools/squashfs-tools_4.5.1-1_amd64.deb",
  "3f96b16c9b985ea03cf70f90a05f4dc5c15039e845326f8f4293a3280fd0b2f4",
] as const;

// Sail's Debian 12 devbox has FUSE, but not the SquashFS kernel driver.
const SQUASHFUSE = [
  SQUASHFS_TOOLS,
  [
    "f/fuse3/libfuse3-3_3.14.0-4_amd64.deb",
    "bf535cec5e965823fd03199b4029f9e9f3952111eb12824b5d2b96c8cca1a918",
  ],
  LZO,
  [
    "s/squashfuse/squashfuse_0.1.105-1_amd64.deb",
    "456c2a1d323cfa544a75b5ad9148058c69538e7dc565c75ad3d2be970e1c2dde",
  ],
] as const;

async function packed(packages: ReadonlyArray<readonly [string, string]>) {
  const archives = await Promise.all(
    packages.map(async ([path, sha256]) => {
      const bytes = await guestPackage(`https://deb.debian.org/debian/pool/main/${path}`, sha256);
      return bytes.toString("base64");
    }),
  );
  return gzipSync(archives.join("\n"));
}

export const sailboxPackages = () => packed(SQUASHFUSE);
/** What makes an image of a workspace, on Debian 12 and 13 alike. */
export const squashfsTools = () => packed([LZO, SQUASHFS_TOOLS]);
