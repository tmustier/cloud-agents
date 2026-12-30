import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vite-plus/test";

function setup(project: string, error: string, persistent = false) {
  const cwd = mkdtempSync(join(tmpdir(), "setup-"));
  try {
    mkdirSync(join(cwd, "clients/pi-roam"), { recursive: true });
    writeFileSync(
      join(cwd, "npm"),
      `#!/bin/bash
[[ "$*" == 'ci --ignore-scripts --no-audit --no-fund' ]] || exit 2
if [[ $PWD == */clients/pi-roam ]]; then echo pi-roam; else echo root; fi
if [[ $PWD == "$FAIL_IN" && ( ! -f attempted || $PERSIST == yes ) ]]; then
  touch attempted
  echo "npm error code $ERROR" >&2
  exit 37
fi
`,
      { mode: 0o755 },
    );
    writeFileSync(join(cwd, "sleep"), '#!/bin/bash\necho "sleep $1"\n', { mode: 0o755 });
    return spawnSync("bash", [resolve(import.meta.dirname, "../.agents/setup")], {
      cwd,
      encoding: "utf8",
      // agent-default (not a user rule): 2026-12-30 — bound a regression that retries forever.
      timeout: 5000,
      env: {
        PATH: `${cwd}:${process.env.PATH}`,
        FAIL_IN: resolve(cwd, project),
        ERROR: error,
        PERSIST: persistent ? "yes" : "no",
      },
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const project of [".", "clients/pi-roam"]) {
  const first = project === "." ? "root\n" : "root\npi-roam\n";
  it(`retries only the reset install in ${project}`, () => {
    const result = setup(project, "ECONNRESET");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout.replace(/sleep [1-3]/, "sleep")).toBe(
      first +
        "npm error code ECONNRESET\nsleep\n" +
        (project === "." ? "root\n" : "") +
        "pi-roam\n",
    );
  });
  it(`keeps package errors and exit status in ${project} without retrying`, () => {
    const result = setup(project, "EINTEGRITY");
    expect(result.status, result.stdout + result.stderr).toBe(37);
    expect(result.stdout).toBe(first + "npm error code EINTEGRITY\n");
  });
}

it("returns the second reset instead of retrying forever", () => {
  const result = setup(".", "ECONNRESET", true);
  expect(result.status, result.stdout + result.stderr).toBe(37);
  expect(result.stderr).toContain("npm error code ECONNRESET");
  expect(result.stdout.match(/root\n/g)).toHaveLength(2);
});
