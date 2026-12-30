import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Sail's Debian 12 devbox has FUSE, but not the SquashFS kernel driver.
const packages = [
  [
    "f/fuse3/libfuse3-3_3.14.0-4_amd64.deb",
    "bf535cec5e965823fd03199b4029f9e9f3952111eb12824b5d2b96c8cca1a918",
  ],
  [
    "l/lzo2/liblzo2-2_2.10-2_amd64.deb",
    "4f08e092c76e425295a498cd547dc9b8f6a595473f3020ab8c96309b29872636",
  ],
  [
    "s/squashfuse/squashfuse_0.1.105-1_amd64.deb",
    "456c2a1d323cfa544a75b5ad9148058c69538e7dc565c75ad3d2be970e1c2dde",
  ],
] as const;

export async function sailboxPackages() {
  const cache = join(import.meta.dirname, "..", "node_modules", ".cache", "sailbox");
  await mkdir(cache, { recursive: true });
  const archives = await Promise.all(
    packages.map(async ([path, sha256]) => {
      const file = join(cache, sha256);
      const cached = await readFile(file).catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
          return undefined;
        }
        throw error;
      });
      const valid = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex") === sha256;
      if (cached && valid(cached)) {
        return cached.toString("base64");
      }
      const response = await fetch(`https://deb.debian.org/debian/pool/main/${path}`);
      if (!response.ok) {
        throw new Error(`Downloading ${path}: HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!valid(bytes)) {
        throw new Error(`SHA256 mismatch for ${path}`);
      }
      await writeFile(file, bytes);
      return bytes.toString("base64");
    }),
  );
  return gzipSync(archives.join("\n"));
}
