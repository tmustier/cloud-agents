import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { INVESTIGATE_FAILED_CHECK } from "../src/agent-rules";
import { casesIn } from "../scripts/failing";

it("keeps a failing case when the next run passes, without recording test data or credentials", () => {
  const cwd = mkdtempSync(join(tmpdir(), "check-"));
  const run = (code: number, check = "test:e2e") =>
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../scripts/check-run.ts"),
        "node -e",
        `
      console.log("Sign in with token fictional-preview-token");
      if (${code}) {
        if (process.env.npm_lifecycle_event === "test:ui") {
          console.log("✗ aPressIsHeard");
          console.log("UI evidence: test-ui-run1/output.log");
          process.exit(${code});
        }
        console.error("\\u001b[31m FAIL \\u001b[0m test/jobs.test.ts > restores job for private@example.org");
        console.error("AssertionError: expected fictional-job-data");
        console.error(" ❯ test/jobs.test.ts:32:9");
      }
      process.exitCode = ${code};
    `,
      ],
      {
        cwd,
        env: {
          ...process.env,
          npm_lifecycle_event: check,
          CHECK_REVISION: "a".repeat(40),
          CHECK_DIR: ".wrangler/checks",
        },
        encoding: "utf8",
      },
    );
  try {
    const first = run(7);
    expect(first.status).toBe(7);
    expect(first.stdout).toContain("fictional-preview-token");
    expect(first.stderr).toContain(INVESTIGATE_FAILED_CHECK);
    const retry = run(0);
    expect(retry.status).toBe(0);
    expect(retry.stderr).toContain("test/jobs.test.ts:32:9");
    expect(retry.stderr).toContain(INVESTIGATE_FAILED_CHECK);
    expect(retry.stderr).not.toMatch(/private|fictional/);
    const log = readFileSync(join(cwd, ".wrangler/checks/test-e2e.log"), "utf8");
    expect(log).toContain("a".repeat(40));
    expect(log).toMatch(
      /test:e2e .*failed \(7\).*test\/jobs.test.ts:32:9.*AssertionError "test\/jobs.test.ts"\n.*test:e2e .*passed/,
    );
    expect(log).not.toMatch(/private|fictional|unrelated/);
    expect(run(0).stderr).not.toContain(INVESTIGATE_FAILED_CHECK);
    expect(run(1, "test:ui").status).toBe(1);
    const after = run(0, "test:ui");
    expect(after.stderr).toContain("aPressIsHeard test-ui-run1/output.log");
    expect(after.stderr).not.toContain("fictional-preview-token");
  } finally {
    rmSync(cwd, { recursive: true });
  }
});

it.runIf(process.platform === "linux")(
  "wakes the hourly checker on a recovered retry without reporting a break or losing the first failure",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "hourly-"));
    try {
      const result = spawnSync(
        "bash",
        [
          "-ec",
          `
      root=$PWD
      mkdir -p sample/clients/pi-roam sample/node_modules/.bin
      node -p 'process.versions.node' > sample/.node-version
      ln -s /bin/true sample/node_modules/.bin/vp
      gh() {
        case "$2" in
          */commits/main) echo "$sha";;
          */tarball/*) tar czf - -C "$root" sample;;
          *) return 1;;
        esac
      }
      npm() {
        if [[ $1 == test ]]; then
          npm_lifecycle_event=test node "$fixture/scripts/check-run.ts" 'if test -f tried; then exit 0; fi; touch tried; echo "FAIL test/jobs.test.ts"; exit 2'
        fi
      }
      export -f gh npm
      export root sha=$(printf 'b%.0s' {1..40})
      bash "$fixture/scripts/check-main.sh"
      bash "$fixture/scripts/check-main.sh"
    `,
        ],
        {
          cwd,
          env: {
            ...process.env,
            CLOUD_AGENTS_REPO: "example/cloud-agents",
            fixture: join(import.meta.dirname, ".."),
          },
          encoding: "utf8",
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n")).toHaveLength(1);
      expect(result.stdout).toContain("Passed on retry: npm test");
      const saved = (name: string) => readFileSync(join(cwd, ".wrangler/hourly", name), "utf8");
      expect(saved("status")).toContain("passed");
      expect(saved("checks/test.log")).toMatch(
        /b{40} test failed \(2\) test\/jobs.test.ts "test\/jobs.test.ts"\n.*b{40} test passed/,
      );
      expect(saved("latest.log")).toContain(INVESTIGATE_FAILED_CHECK);
    } finally {
      rmSync(cwd, { recursive: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "takes GitHub's word for main in a public repository, and tells of a failure once",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "hourly-"));
    try {
      const hourly = (commit: string, run: string) =>
        spawnSync(
          "bash",
          [
            "-ec",
            `gh() { case "$2" in */commits/main) echo "$sha";; */runs*) echo "$run";; *) echo public;; esac; }
             export -f gh; bash "$fixture/scripts/check-main.sh"`,
          ],
          {
            cwd,
            env: {
              ...process.env,
              CLOUD_AGENTS_REPO: "example/cloud-agents",
              fixture: join(import.meta.dirname, ".."),
              sha: commit.repeat(40),
              run,
            },
            encoding: "utf8",
          },
        );
      expect(hourly("a", "6 null").status).toBe(1);
      expect(hourly("a", "6 success")).toMatchObject({ status: 0, stdout: "" });
      const failed = hourly("b", "7 failure");
      expect(failed.status, failed.stderr).toBe(0);
      expect(failed.stdout).toContain(`compare/${"a".repeat(40)}...${"b".repeat(40)}`);
      expect(failed.stdout).toContain("npm run ci -- result 7");
      expect(hourly("c", "8 failure").stdout).toBe("");
    } finally {
      rmSync(cwd, { recursive: true });
    }
  },
);

it("keeps replayable layout and write cases without paths, browser errors or duplicate summaries", () => {
  const root = mkdtempSync(join(tmpdir(), "daily-"));
  const checks = join(root, "history");
  const cwd = join(root, "checkout");
  const run = (check: string, command: string, ...args: Array<string>) => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/check-run.ts"), command, ...args],
      {
        cwd,
        env: {
          ...process.env,
          npm_lifecycle_event: check,
          CHECK_DIR: checks,
          CHECK_REVISION: "b".repeat(40),
          LAYOUT_SHOTS: "private-shots",
          PROPERTY_SEED: "-1234",
          GH_REPO: "",
        },
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(1);
    return readFileSync(join(checks, `${check.replace(":", "-")}.log`), "utf8");
  };
  try {
    mkdirSync(cwd);
    const writes = run(
      "test:writes",
      "node -e",
      `
      console.log("✗ Scheduled → Run now, refused: private@example.com");
      console.log("✗ Scheduled → Run now, refused: another error");
      console.log("✗ Send message → Send, saved: Error: private-token");
      console.log("✗ Scheduled → Run now\\n    refused: private@example.com");
      process.exitCode = 1;
    `,
    );
    expect(casesIn(writes)).toEqual([
      "test:writes: Scheduled → Run now, refused",
      "test:writes: Send message → Send, saved",
    ]);
    expect(writes).not.toMatch(/private|another error/);
    const loads = run(
      "test:loads",
      "node -e",
      `
      console.log("✓ Threads, phone");
      console.log("✗ Chat with an older message link, phone\\n    reopened: loads again what it showed before (private@example.com)");
      console.log("✗ Chat with an older message link, wide\\n    first: p.quiet moved 58 px");
      console.log("✗ Focus, wide\\n    again: 2 loading at once");
      process.exitCode = 1;
    `,
    );
    expect(casesIn(loads)).toEqual([
      "test:loads: Chat with an older message link",
      "test:loads: Focus",
    ]);
    expect(loads).not.toMatch(/private/);
    const written = run(
      "test:layout",
      "node -e",
      `
      console.log("✓ Search, written in, iPhone: as it opens");
      console.log("✗ Reply on a card, written in, iPhone on its side — /private/a.png");
      console.log("✗ Reply on a card, written in, iPhone on its side: private question?, iOS says bar — /private/b.png");
      console.log("✗ Search, written in, iPhone on its side in Safari, 338 px, once turned: as it opens — /private/c.png");
      console.log("✗ Reply, on devices keyboard draft, Duo open — /private/d.png");
      process.exitCode = 1;
    `,
    );
    expect(casesIn(written)).toEqual([
      "test:layout: Reply on a card, written in, iPhone on its side",
      "test:layout: Search, written in, iPhone on its side in Safari, 338 px, once turned",
      "test:layout: Reply, on devices keyboard draft, Duo open",
    ]);
    expect(written).not.toMatch(/private/);
    writeFileSync(
      join(cwd, "fake.mjs"),
      `
      import { registerHooks } from "node:module";
      registerHooks({ load(url, context, next) {
        if (url.endsWith("/scripts/preview.ts")) return {shortCircuit:true, format:"module", source:'export const previewPage = () => ""'};
        if (url.endsWith("/test/chrome.ts")) return {shortCircuit:true, format:"module", source:'export function closeChrome() {} export const openInChrome = () => ({ enableTouch(){}, run: () => ({value:["private-token"]}), said: () => [], picture: () => "picture", close(){} })'};
        return next(url, context);
      }});
    `,
    );
    rmSync(join(checks, "test-layout.log"));
    const layout = run(
      "test:layout",
      "node --import ./fake.mjs",
      join(import.meta.dirname, "../scripts/test-layout.ts"),
      "Files of an agent, 320×568 100% dark varied",
    );
    const file = "Files-of-an-agent-320-568-100-dark-varied.png";
    expect(readFileSync(join(cwd, "private-shots", file), "utf8")).toBe("picture");
    rmSync(cwd, { recursive: true });
    expect(layout).not.toContain("private");
    expect(casesIn(layout)).toEqual(["test:layout: Files of an agent, 320×568 100% dark varied"]);
    expect(layout).toContain("seed -1234");
    const folder = /test-layout-[\w-]+/.exec(layout)?.[0] ?? "";
    expect(readFileSync(join(checks, folder, file), "utf8")).toBe("picture");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
