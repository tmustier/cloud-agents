import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { pluginOptions } from "../offline/config.ts";

const ROOT = join(import.meta.dirname, "..");

describe("offline mode", () => {
  it("can't be built, so it can't be deployed", { timeout: 60_000 }, () => {
    expect(() => pluginOptions({ command: "build", mode: "offline" })).toThrow("development");
    expect(pluginOptions({ command: "build", mode: "production" })).toEqual({});
    const out = mkdtempSync(join(tmpdir(), "cloud-agents-build-"));
    try {
      const { status, stdout, stderr } = spawnSync(
        "npx",
        ["vp", "build", "--mode", "offline", "--outDir", out],
        { cwd: ROOT, env: { ...process.env, VITEST: "" }, encoding: "utf8" },
      );
      expect(status).not.toBe(0);
      expect(stdout + stderr).toContain("Offline mode is only for development");
      expect(readdirSync(out)).toEqual([]);
    } finally {
      rmSync(out, { recursive: true });
    }
  });

  it("leaves no server behind when it is interrupted while starting", async () => {
    const state = mkdtempSync(join(tmpdir(), "cloud-agents-interrupted-"));
    const port = await new Promise<number>((resolve) => {
      const server = createServer().listen(0, () => {
        const address = server.address();
        server.close(() =>
          resolve(typeof address === "object" && address !== null ? address.port : 0),
        );
      });
    });
    const script = `import { startOffline } from "./offline/start.ts"; await startOffline({ port: ${port}, state: ${JSON.stringify(state)} });`;
    const starting = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: ROOT,
      stdio: "ignore",
    });
    const running = () =>
      spawnSync("ps", ["-Ao", "stat=,args="], { encoding: "utf8" })
        .stdout.split("\n")
        .filter((line) => line.includes(String(port)) && !line.startsWith("Z"))
        .filter((line) => line.includes("--strictPort"));
    try {
      await vi.waitUntil(() => running().length > 1, { timeout: 20_000, interval: 100 });
      starting.kill("SIGINT");
      await vi.waitUntil(() => running().length === 0, { timeout: 20_000, interval: 100 });
    } finally {
      starting.kill("SIGKILL");
      rmSync(state, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 60_000);
});
