import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export function guestSkills(context: string, browser = false) {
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
      ...(browser
        ? [
            "desktop/chrome-policy.json",
            "-C",
            join(import.meta.dirname, ".."),
            "scripts/guest-browser/google-chrome",
            "scripts/guest-browser/agent-browser",
            "scripts/guest-browser/ensure-guest-browser",
            "scripts/install-browser.sh",
            "scripts/install-guest-runtime.sh",
            "src/browser-parts.json",
          ]
        : []),
    ],
    { maxBuffer: Infinity },
  );
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    base64: bytes.toString("base64"),
  };
}
