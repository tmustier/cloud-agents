import { join } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const hash = (part: Buffer) => createHash("sha256").update(part).digest("hex");

export function browserParts(archive: Buffer) {
  // agent-default (not a user rule): 2026-12-30 — below the upload limits of both Cloudflare and the provider proxies.
  const chunk = 32 * 1024 * 1024;
  const parts = [];
  for (let offset = 0; offset < archive.length; offset += chunk) {
    const part = archive.subarray(offset, offset + chunk);
    parts.push({ sha256: hash(part), size: part.length });
  }
  if (!parts.length) {
    throw new Error("Empty browser archive");
  }
  return { sha256: hash(archive), parts };
}

if (import.meta.main) {
  const [file, mode] = process.argv.slice(2);
  if (!file || (mode && mode !== "--publish")) {
    throw new Error("Usage: node scripts/browser-parts.ts ARCHIVE [--publish]");
  }
  const archive = readFileSync(file);
  const manifest = browserParts(archive);
  if (!mode) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } else {
    const expected: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, "../src/browser-parts.json"), "utf8"),
    );
    if (JSON.stringify(expected) !== JSON.stringify(manifest)) {
      throw new Error("Not the pinned browser pack");
    }
    let offset = 0;
    for (const { sha256, size } of manifest.parts) {
      const url = `https://environment.cloud-agents.internal/browser/${sha256}`;
      execFileSync("curl", ["-fsS", "-X", "PUT", "--data-binary", "@-", url], {
        input: archive.subarray(offset, offset + size),
      });
      if (hash(execFileSync("curl", ["-fsS", url], { maxBuffer: size })) !== sha256) {
        throw new Error(`Incorrect R2 checksum: ${sha256}`);
      }
      process.stdout.write(`Stored ${sha256} (${size} bytes)\n`);
      offset += size;
    }
  }
}
