import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import process from "node:process";

/** Serves the preview with the long history used by SCREENS; stops when this process exits. */
export async function previewPage(): Promise<string> {
  const root = join(import.meta.dirname, "..");
  const build = mkdtempSync(join(tmpdir(), "preview-"));
  const preview = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), "0"], {
    cwd: root,
    env: { ...process.env, TMPDIR: build, PREVIEW_MANY: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  process.on("exit", () => {
    preview.kill();
    rmSync(build, { recursive: true, force: true });
  });

  let errors = "";
  preview.stderr.on("data", (text: Buffer) => {
    errors += text.toString();
  });
  for await (const line of createInterface({ input: preview.stdout })) {
    if (/^http:\/\/localhost:\d+$/.test(line)) {
      return line;
    }
  }
  throw new Error(`The preview couldn't start: ${errors}`);
}
