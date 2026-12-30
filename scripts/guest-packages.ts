import { createHash } from "node:crypto";
import { RUNTIME_PACKAGES, RUNTIME_ASSETS } from "../src/remote-runtime.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function guestPackage(url: string, sha256: string) {
  const cache = join(import.meta.dirname, "..", "node_modules", ".cache", "guest-packages");
  await mkdir(cache, { recursive: true });
  const file = join(cache, sha256);
  const cached = await readFile(file).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  });
  const valid = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex") === sha256;
  if (cached && valid(cached)) {
    return cached;
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Downloading ${url}: HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) {
    throw new Error(`SHA256 mismatch for ${url}`);
  }
  await writeFile(file, bytes);
  return bytes;
}

export async function runtimeAssets() {
  const assets = await Promise.all(
    RUNTIME_PACKAGES.map(async ({ name, url, sha256, size }) => {
      const source = await guestPackage(url, sha256);
      if (source.length !== size) {
        throw new Error(`Size mismatch for ${name}`);
      }
      let offset = 0;
      return RUNTIME_ASSETS.filter((asset) => asset.archive === name).map((asset) => {
        const part = source.subarray(offset, offset + asset.size);
        offset += asset.size;
        return { fileName: `machine/${asset.name}`, source: part };
      });
    }),
  );
  return assets.flat();
}
