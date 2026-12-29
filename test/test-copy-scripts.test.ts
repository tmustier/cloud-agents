import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vite-plus/test";

it("deletes a named copy in either order and rejects ambiguous arguments before deploy", () => {
  const cwd = mkdtempSync(join(tmpdir(), "test-copy-"));
  try {
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(join(cwd, "node_modules/.bin"), { recursive: true });
    for (const script of ["test-copy.sh", "test-cloudflare.sh"]) {
      copyFileSync(`scripts/${script}`, join(cwd, "scripts", script));
    }
    writeFileSync(join(cwd, "node_modules/.bin/cf"), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    const run = (...args: Array<string>) =>
      spawnSync("bash", ["scripts/test-copy.sh", ...args], {
        cwd,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"],
          CLOUDFLARE_ACCOUNT_ID: "account",
          CLOUDFLARE_API_TOKEN: "token",
        },
      });
    for (const args of [
      ["demo", "--delete"],
      ["--delete", "demo"],
    ]) {
      const result = run(...args);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe(
        "workers delete cloud-agents-test-demo --delete-containers --force",
      );
    }
    for (const args of [["--delete"], ["demo", "--delet"], ["-demo"], ["demo", "other"]]) {
      expect(run(...args).status).toBe(2);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
