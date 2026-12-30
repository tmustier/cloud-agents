import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export function guestSkills(context: string) {
  for (const entry of readdirSync(join(context, "skills"), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isDirectory() && !entry.isFile()) {
      throw new Error(`Unsupported skill entry: ${join(entry.parentPath, entry.name)}`);
    }
  }
  const bytes = execFileSync(
    "tar",
    [
      "--sort=name",
      "--mtime=@0",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=u+rwX,go+rX,go-w",
      "-czf",
      "-",
      "-C",
      context,
      "skills",
    ],
    { maxBuffer: Infinity },
  );
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    base64: bytes.toString("base64"),
  };
}
