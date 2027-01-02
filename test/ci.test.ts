import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { ALL_SUITES, jobsFor, parseJob, readSuites, sayOfGitHub } from "../scripts/ci-plan.ts";
import { verdictOn } from "../scripts/ci-run.ts";
import { failuresIn, tally } from "../scripts/failures.ts";
import { ours, shard } from "../scripts/shard.ts";

const ROOT = join(import.meta.dirname, "..");
const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
let dir = "";
let bin = "";

const git = (...args: Array<string>) => {
  const { stdout, stderr, status } = spawnSync("git", args, {
    cwd: join(dir, "here"),
    encoding: "utf8",
    env: { ...process.env, ...IDENTITY },
  });
  expect(status, stderr).toBe(0);
  return stdout.trim();
};

const program = (name: string, script: string) =>
  writeFileSync(join(bin, name), `#!/bin/bash\n${script}\n`, { mode: 0o700 });

function ci(args: Array<string>, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [join(ROOT, "scripts/ci.ts"), ...args], {
    cwd: join(dir, "here"),
    encoding: "utf8",
    env: {
      ...process.env,
      ...IDENTITY,
      CI_JOB: undefined,
      CHECK_DIR: undefined,
      ...env,
      PATH: `${bin}:${process.env["PATH"]}`,
    },
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ci-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  spawnSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", join(dir, "origin.git")]);
  spawnSync("git", ["init", "--quiet", "--initial-branch=main", join(dir, "here")]);
  git("config", `url.${join(dir, "origin.git")}.insteadOf`, "https://github.com/some/repo.git");
  git("remote", "add", "origin", "https://github.com/some/repo.git");
  git("config", "remote.origin.url", "https://github.com/some/repo.git");
  mkdirSync(join(dir, "here/scripts"));
  mkdirSync(join(dir, "here/web"));
  writeFileSync(join(dir, "here/scripts/check-public.ts"), "");
  writeFileSync(join(dir, "here/web/app.ts"), "1\n");
  writeFileSync(join(dir, "here/.gitignore"), ".wrangler/\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  git("push", "--quiet", "origin", "HEAD:main");
  // What is on the remote as the run starts is what GitHub tests.
  program(
    "gh",
    `printf '%s\\n' "$@" >> '${dir}/asked'
     case "$*" in
       *dispatches*) git -C '${dir}/origin.git' for-each-ref --format='%(refname) %(objectname)' refs/heads/agent-ci > '${dir}/tested'
         echo '{"workflow_run_id": 7, "html_url": "https://runs/7"}' ;;
       *visibility*) echo public ;;
     esac`,
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("tests the files as they are, changes that aren't committed included, and leaves no branch", () => {
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "here/web/app.ts"), "2\n");
  writeFileSync(join(dir, "here/web/forgotten.ts"), "");
  const { status, stdout, stderr } = ci(["unit", "check"]);
  expect(status, stderr).toBe(0);
  const [, sha = ""] = /agent-ci\/\w+ (\w+)/.exec(readFileSync(join(dir, "tested"), "utf8")) ?? [];
  expect(stdout).toContain(`github_watch: some/repo@${sha}`);
  expect(stdout).toContain("uncommitted");
  expect(stdout).toMatch(/Left out, .*: web\/forgotten\.ts$/m);
  expect(git("show", `${sha}:web/app.ts`)).toBe("2");
  expect(git("rev-parse", `${sha}^`, "HEAD").split("\n")).toEqual([head, head]);
  expect(git("status", "--porcelain")).toBe("M web/app.ts\n?? web/forgotten.ts");
  expect(readFileSync(join(dir, "asked"), "utf8")).toContain(
    'inputs[jobs]=["unit 1/2","unit 2/2","check"]',
  );
  expect(git("ls-remote", "origin", "refs/heads/agent-ci/*")).toBe("");
});

it("takes the suites that the changes ask for, and the commit itself when all is committed", () => {
  writeFileSync(join(dir, "here/web/app.ts"), "2\n");
  git("commit", "--quiet", "-am", "second");
  const { stdout, stderr } = ci([]);
  expect(stdout, stderr).toContain("check, unit, offline, ui, loads, layout on ");
  expect(stdout).toContain(`some/repo@${git("rev-parse", "HEAD")}`);
  expect(stdout).not.toContain("uncommitted");
  expect(ci(["smoke"]).status).toBe(0);
  const asked = readFileSync(join(dir, "asked"), "utf8");
  expect(asked).toContain("inputs[live]=smoke");
  expect(asked).toContain("inputs[jobs]=[]");
});

it("pushes nothing for a bad request, nor when the files hold what isn't for the public", () => {
  for (const names of [["deploy"], ["smoke", "e2e"]]) {
    expect(ci(names)).toMatchObject({ status: 2, stdout: "" });
  }
  writeFileSync(join(dir, "here/scripts/check-public.ts"), 'console.log("a key"); process.exit(1)');
  expect(ci(["check"])).toMatchObject({ status: 2, stderr: expect.stringContaining("a key") });
  expect(git("ls-remote", "origin", "refs/heads/agent-ci/*")).toBe("");
});

it("leaves what a job found for one look at the run", () => {
  program(
    "npm",
    `echo "$2 $SHARD"; echo ' FAIL  test/a.test.ts > adds'; echo 'AssertionError: 1, not 2'; echo ' Test Files  1 failed (1)'; exit 1`,
  );
  const summary = join(dir, "summary");
  const checks = join(dir, "checks");
  const run = ci([], { CI_JOB: "unit 2/2", CHECK_DIR: checks, GITHUB_STEP_SUMMARY: summary });
  expect(run.status).toBe(1);
  expect(run.stdout).toContain("test 2/2\n");
  expect(run.stdout).toContain(
    "::error title=unit 2/2%3A test/a.test.ts > adds::AssertionError: 1, not 2",
  );
  expect(readFileSync(summary, "utf8")).toContain("AssertionError: 1, not 2");
  expect(JSON.parse(readFileSync(join(checks, "failures.json"), "utf8"))).toEqual([
    { title: "test/a.test.ts > adds", text: "AssertionError: 1, not 2" },
  ]);
  program("npm", "exit 0");
  expect(ci([], { CI_JOB: "check" }).status).toBe(0);
});

const job = (name: string, conclusion: string | null) => ({
  name: `tests / ${name}`,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  started_at: "2027-01-01T08:00:00Z",
  completed_at: conclusion === null ? null : "2027-01-01T08:01:40Z",
});

it("says what came of a run, and keeps its receipts where a run here leaves them", () => {
  const run = { status: "completed", conclusion: "failure", head_sha: "a".repeat(40) };
  writeFileSync(join(dir, "run"), JSON.stringify({ ...run, html_url: "https://runs/7" }));
  const jobs = [job("unit 1/2", "failure"), job("unit 2/2", "failure"), job("check", "success")];
  writeFileSync(join(dir, "jobs"), JSON.stringify({ jobs }));
  const receipt = `2027-01-01T08:01:00Z ${"a".repeat(40)} test (1/2) failed (1) "test/a.test.ts: adds"\n`;
  const failures = JSON.stringify([{ title: "test/a.test.ts > adds", text: "1, not 2" }]);
  writeFileSync(join(dir, "receipt"), receipt);
  writeFileSync(join(dir, "failures"), failures);
  program(
    "gh",
    `case "$*" in
       *jobs*) cat '${dir}/jobs' ;;
       *actions/runs/7*) cat '${dir}/run' ;;
       *download*) for at in 1 2; do mkdir -p "\${@: -1}/evidence-unit-$at"; cp '${dir}/receipt' "\${@: -1}/evidence-unit-$at/test.log"; cp '${dir}/failures' "\${@: -1}/evidence-unit-$at/failures.json"; done ;;
       *) exit 1 ;;
     esac`,
  );
  const { status, stdout, stderr } = ci(["result", "7"]);
  expect(status, stderr).toBe(1);
  expect(stdout).toMatch(/✗ unit 1\/2 100 s\n.*\n✓ check 100 s/);
  // Both machines had the same.
  expect(stdout.match(/1, not 2/g)).toHaveLength(1);
  expect(stdout).toContain("test/a.test.ts: adds");
  const kept = readFileSync(join(dir, "here/.wrangler/checks/test.log"), "utf8");
  expect(kept).toBe(receipt + receipt);
});

it("shares a suite out without leaving any of it, or running any twice", () => {
  const all = Array.from({ length: 23 }, (_, at) => at);
  for (const suite of ALL_SUITES) {
    const jobs = jobsFor([suite]).map(parseJob);
    expect(jobs.every((job) => job?.suite === suite)).toBe(true);
    const shared = jobs.flatMap((job) => ours(all, shard(job?.shard ?? "")));
    expect(shared.toSorted((a, b) => a - b)).toEqual(all);
  }
  expect(shard("")).toEqual({ part: 1, parts: 1 });
  expect(() => shard("3/2")).toThrow("SHARD is 3/2");
  expect(readSuites(["unit", "e2e", "unit"])).toEqual({ suites: ["unit"], live: "e2e" });
});

it("starts without names what AGENTS.md calls the usual suites, from the page of Actions too", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/agent-ci.yml"), "utf8");
  const [, jobs = ""] = /^ +default: '(\[.*\])'$/m.exec(workflow) ?? [];
  expect(JSON.parse(jobs)).toEqual(jobsFor(["check", "unit", "offline"]));
});

it("runs suites many times over with the workflow of main, also on a commit from before", () => {
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "here/web/app.ts"), "2\n");
  git("commit", "--quiet", "-am", "second");
  const { status, stdout, stderr } = ci(["ui", "--times", "3", "--at", "HEAD~"]);
  expect(status, stderr).toBe(0);
  expect(stdout).toContain("npm run ci -- result 7");
  const asked = readFileSync(join(dir, "asked"), "utf8");
  expect(asked).toContain("workflows/repeats.yml/dispatches");
  // What comes of it must not show as a check of a commit that somebody watches.
  const [, from = ""] = /^ref=agent-ci\/(\w+)$/m.exec(asked) ?? [];
  expect([first, git("rev-parse", "HEAD"), git("rev-parse", "origin/main")]).not.toContain(from);
  expect(git("rev-parse", `${from}^`)).toBe(git("rev-parse", "origin/main"));
  expect(asked).toContain(`inputs[sha]=${first}`);
  expect(asked).toContain("inputs[times]=[1,2,3]");
  expect(readFileSync(join(dir, "tested"), "utf8")).toContain(first);
  expect(git("ls-remote", "origin", "refs/heads/agent-ci/*")).toBe("");
  expect(ci(["ui", "--times", "0"]).status).toBe(2);
  expect(ci(["e2e", "--times", "2"]).status).toBe(2);
  expect(parseJob("tests / ui 2/2 · 14")).toEqual(parseJob("ui 2/2"));
});

const layout = (folder: string) => ({
  title: `Focus, iPad — /tmp/${folder}/Focus.png`,
  text: "a",
});

it("counts on how many machines each case failed", () => {
  const rule = { title: "nothingShakes", text: "b" };
  expect(tally([[layout("x"), rule, rule], [], [layout("y")]])).toEqual([
    { title: "2 × Focus, iPad", text: "a" },
    { title: "1 × nothingShakes", text: "b" },
  ]);
});

/** A run of `unit` of which two machines are to say how they did. */
const state = (passes: Array<boolean | undefined>, isOver = false) => ({
  sha: "",
  url: "",
  isRepeated: false,
  isOver,
  passed: false,
  minutes: 0,
  jobs: passes.map((passed, at) => {
    const name = `unit ${at + 1}/2`;
    return { name, job: parseJob(name), passed, seconds: 1 };
  }),
});

it("takes a suite to have passed once all its machines did", () => {
  expect(verdictOn("unit", state([true, undefined]))).toBeUndefined();
  expect(verdictOn("unit", state([true]))).toBeUndefined();
  expect(verdictOn("unit", state([true, true]))).toBe(true);
  expect(verdictOn("unit", state([undefined, false]))).toBe(false);
  // Cancelled before the second began.
  expect(verdictOn("unit", state([true], true))).toBe(false);
});

it("says that GitHub can run a suite only after all of it took long here", () => {
  expect(sayOfGitHub("test:offline", 620_000)).toContain("10.3 min. `npm run ci -- offline`");
  expect(sayOfGitHub("test:offline", 20_000)).toBeUndefined();
  expect(sayOfGitHub("test:e2e", 620_000)).toBeUndefined();
});

it("finds the failures in the log of each kind of suite", () => {
  const vitest = [
    "✗ said by a test itself",
    "⎯⎯⎯ Failed Tests 2 ⎯⎯⎯",
    "",
    " \u001B[31mFAIL\u001B[39m  test/a.test.ts > adds",
    " FAIL  test/a.test.ts > takes away",
    "Error: no",
    " ❯ test/a.test.ts:3:1",
    "⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯",
    " Test Files  1 failed (1)",
  ].join("\n");
  const text = "Error: no\n ❯ test/a.test.ts:3:1";
  expect(failuresIn(vitest)).toEqual([
    { title: "test/a.test.ts > adds", text: "" },
    { title: "test/a.test.ts > takes away", text },
  ]);
  const own = "✓ Archive, phone\n✗ Focus, wide\n    first: p moved 58 px\n✓ Cost, wide\n1 broken.";
  expect(failuresIn(own)).toEqual([{ title: "Focus, wide", text: "first: p moved 58 px" }]);
  expect(failuresIn("error: Lint or type issues found")).toEqual([]);
});
