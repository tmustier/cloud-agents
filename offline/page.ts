import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Builds the page as it is released and gives its folder, which goes when this process ends. Two builds at once in one
 * checkout fail, so whoever starts several servers builds it once and names the folder in `OFFLINE_PAGE`.
 */
export function buildPage(): string {
  const folder = mkdtempSync(join(tmpdir(), "offline-page-"));
  process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
  const env = { ...process.env, VITEST: "1" };
  execFileSync("npx", ["vp", "build", "--outDir", folder, "--emptyOutDir"], {
    cwd: join(import.meta.dirname, ".."),
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
  return folder;
}
