import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";

const folders = new Set<string>();
afterEach(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
  folders.clear();
});

function run(args: Array<string>, suites?: string) {
  const dir = mkdtempSync(join(tmpdir(), "agent-ci-"));
  folders.add(dir);
  for (const [name, command] of Object.entries({
    gh: `if [[ $1 == repo ]]; then echo owner/repo; else echo "$*"; fi`,
    git: `if [[ $1 == rev-parse ]]; then echo abc123; else echo "$*"; fi`,
    npm: `echo "$*"; [[ $2 != test ]]`,
  })) {
    writeFileSync(join(dir, name), `#!/bin/bash\n${command}\n`, { mode: 0o700 });
  }
  const summary = join(dir, "summary");
  writeFileSync(summary, "");
  const { status, stdout } = spawnSync("scripts/ci.sh", args, {
    encoding: "utf8",
    env: {
      PATH: `${dir}:/usr/bin:/bin`,
      GITHUB_ACTIONS: String(suites !== undefined),
      CI_SUITES: suites,
      GITHUB_STEP_SUMMARY: summary,
      CHECK_DIR: join(dir, "checks"),
    },
  });
  return { status, stdout, summary: readFileSync(summary, "utf8") };
}

it("dispatches the pushed revision, with the live suite separate from uncredentialed checks", () => {
  const { status, stdout } = run(["check", "smoke", "offline"]);
  expect(status).toBe(0);
  expect(stdout).toContain("push origin abc123:refs/heads/agent-ci/abc123");
  expect(stdout).toContain(
    "ref=agent-ci/abc123 -f inputs[suites]=check offline -f inputs[live]=smoke",
  );
  expect(stdout).toContain("owner/repo@abc123");
  expect(run(["e2e"]).stdout).toContain("inputs[suites]=none -f inputs[live]=e2e");
});

it("rejects bad requests before pushing or running anything", () => {
  for (const answer of [
    run([]),
    run(["smoke", "e2e"]),
    run(["check", "deploy"]),
    run([], "unit e2e"),
    run([], "check; echo bad"),
  ]) {
    expect(answer).toMatchObject({ status: 2, stdout: "" });
  }
});

it("runs the remaining suites and fails the job even if the last suite passes", () => {
  const { status, summary } = run([], "unit clients specs offline ui loads layout");
  expect(status).toBe(1);
  expect(summary).toContain("`npm run test`: failed");
  for (const name of [
    "check:clients",
    "check:specs",
    "test:offline",
    "test:ui",
    "test:loads",
    "test:layout",
  ]) {
    expect(summary).toContain(`\`npm run ${name}\`: passed`);
  }
});
