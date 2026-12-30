import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { pluginOptions } from "../offline/config.ts";

const ROOT = join(import.meta.dirname, "..");

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
  }
}

describe("offline mode", () => {
  it("rejects a second separator before it can hide a test filter", () => {
    const { status, stderr } = spawnSync(
      process.execPath,
      ["scripts/test-offline.mjs", "--", "-t", "email"],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    expect(status).toBe(1);
    expect(stderr).toContain('npm run test:offline -- -t "email"');
  });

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

  for (const [at, moment] of [
    ["spawn", "inside spawn"],
    ["vp", "while vp ignores SIGTERM"],
  ]) {
    it(`leaves no server behind when interrupted ${moment}`, async ({ signal }) => {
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
        env: { ...process.env, INTERRUPT_AT: at, NODE_OPTIONS: "--import=./test/hold-offline.mjs" },
      });
      let group: number | undefined;
      try {
        const [ready] = await once(starting.stdout, "data", { signal });
        const pid = Number(ready);
        expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
        group = pid;
        const ended = once(starting, "exit", { signal });
        starting.kill(at === "spawn" ? "SIGINT" : "SIGTERM");
        if (at === "spawn") {
          starting.stdin.end("continue");
        }
        await ended;
        expect(starting.signalCode).toBeNull();
        expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
        group = undefined;
      } finally {
        starting.kill("SIGKILL");
        if (group !== undefined) {
          killGroup(group);
        }
        rmSync(state, { recursive: true, force: true, maxRetries: 5 });
      }
    });
  }
});
