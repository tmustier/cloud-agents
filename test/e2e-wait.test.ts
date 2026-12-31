import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vite-plus/test";

it("names a missing live log and reads a custom one, even if the signed-in line is still missing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "e2e-log-"));
  const run = (...args: Array<string>) =>
    spawnSync(process.execPath, [resolve("scripts/e2e-wait.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      timeout: 4000,
    });
  try {
    const missing = run();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(".wrangler/e2e.log");
    expect(missing.stderr).toContain("scripts/e2e-wait.mjs");
    const log = "my run.log";
    const request = "Waiting for a model sign-in. Use test_copy_login";
    writeFileSync(join(cwd, log), request + "\n");
    expect(run(log).stdout.trim()).toBe(request);
    writeFileSync(join(cwd, log), request + "\n[e2e 28.2s] signed in\n");
    expect(run(log, "--until-signed-in")).toMatchObject({
      status: 0,
      stdout: "Signed in. The run goes on.\n",
    });
    writeFileSync(
      join(cwd, log),
      request + "\n Test Files 1 passed\n Tests 2 passed\n Duration 1s\n",
    );
    const ended = run(log);
    expect(ended.status).toBe(0);
    expect(ended.stdout).toContain("2 passed");
    expect(ended.stdout).not.toContain(request);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("ends with a release's result, after the sign-in it asked for", () => {
  const cwd = mkdtempSync(join(tmpdir(), "e2e-log-"));
  const run = (...args: Array<string>) =>
    spawnSync(process.execPath, [resolve("scripts/e2e-wait.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      timeout: 4000,
    });
  try {
    const request = "Waiting for a model sign-in. Call test_copy_login with worker w and token t";
    writeFileSync(join(cwd, "release.log"), `release: running test:e2e on 1234abcd\n${request}\n`);
    expect(run("release.log").stdout.trim()).toBe(request);
    writeFileSync(
      join(cwd, "release.log"),
      `release: running test:e2e on 1234abcd\n${request}\n[12s] signed in\nrelease: not released: test:e2e didn't pass on 1234abcd\n`,
    );
    const failed = run("release.log", "--after-login");
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("not released");
    writeFileSync(join(cwd, "release.log"), "release: released: release moved from a to b\n");
    expect(run("release.log").status).toBe(0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
