import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { jobsFor } from "../scripts/ci-plan.ts";
import { covers, retryArgs, suitesFor } from "../scripts/release-plan.ts";

const SCRIPT = resolve("scripts/release.ts");
const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

let dir = "";
let suiteLog = "";

function git(cwd: string, ...args: Array<string>): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...IDENTITY },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function clone(name: string): string {
  const path = join(dir, name);
  git(dir, "clone", "--quiet", join(dir, "origin.git"), path);
  return path;
}

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file} ${Math.random()}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "--quiet", "-m", `change ${file}`);
  return git(cwd, "rev-parse", "HEAD");
}

type Run = { status: Promise<number>; output: () => string; pid: number };

/** Starts `npm run release` in a clone; its suites are a script that notes each run in `suiteLog`. */
function release(cwd: string, holder: string, env: NodeJS.ProcessEnv = {}): Run {
  let output = "";
  const proc = spawn(process.execPath, [SCRIPT], {
    cwd,
    detached: true,
    env: {
      ...process.env,
      ...IDENTITY,
      RELEASE_HOLDER: holder,
      RELEASE_RUN: `sh ${join(dir, "suite.sh")}`,
      RELEASE_SETUP: "true",
      RELEASE_WORKTREE: join(dir, `${holder}-release`),
      RELEASE_TURN_SECONDS: "60",
      RELEASE_RENEW_SECONDS: "1",
      RELEASE_POLL_SECONDS: "0.3",
      SUITE_LOG: suiteLog,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  proc.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const status = new Promise<number>((done) => {
    proc.on("close", (code) => done(code ?? 137));
  });
  if (proc.pid === undefined) {
    throw new Error("release did not start");
  }
  return { status, output: () => output, pid: proc.pid };
}

/** Starts a release as the agent `id`, in a folder called `workspace` like every agent's on E2B. */
function releaseAs(id: string, folder: string, env: NodeJS.ProcessEnv = {}): Run {
  mkdirSync(join(dir, folder));
  const cwd = clone(`${folder}/workspace`);
  commit(cwd, `${folder}.ts`);
  return release(cwd, id, { RELEASE_HOLDER: undefined, CLOUD_AGENTS_AGENT_ID: id, ...env });
}

type SuiteRun = { phase: string; suite: string; sha: string; holder: string; at: number };

function suiteRuns(): Array<SuiteRun> {
  return readFileSync(suiteLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [phase = "", suite = "", sha = "", holder = "", at = "0"] = line.split(" ");
      return { phase, suite, sha, holder, at: Number(at) };
    });
}

function testedSuites(sha: string): Set<string> {
  return new Set(
    suiteRuns().flatMap((run) => (run.phase === "end" && run.sha === sha ? [run.suite] : [])),
  );
}

async function until(test: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await new Promise((done) => {
      setTimeout(done, 100);
    });
  }
}

const TURN = "refs/heads/release-turn";

/** A turn as another agent would hold it, renewed now; `nth` tells two of the same moment apart. */
function turnOf(holder: string, nth: number): string {
  const origin = join(dir, "origin.git");
  const now = new Date().toISOString();
  return git(
    origin,
    "commit-tree",
    git(origin, "hash-object", "-t", "tree", "-w", "/dev/null"),
    "-m",
    `release turn held by ${holder}\n\nholder: ${holder}\nkey: other${nth}\nprocess: elsewhere/${nth}\nsince: ${now}\nrenewed: ${now}`,
  );
}

function setTurn(sha: string): string {
  return `git -C '${join(dir, "origin.git")}' update-ref ${TURN} ${sha}`;
}

/**
 * A PATH whose git runs one line of the file `script` after each listing of the turn, as another agent that renews
 * the turn, or gives it back, between this release's listing and its fetch.
 */
function gitWithTurnChanges(script: string): string {
  const bin = join(dir, "bin");
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      `'${real}' "$@"`,
      "status=$?",
      `if [ "$1" = ls-remote ] && [ "$3" = ${TURN} ] && [ -s '${script}' ]; then`,
      `  change=$(head -n 1 '${script}'); sed -i 1d '${script}'; PATH='${dirname(real)}':$PATH sh -c "$change"`,
      "fi",
      "exit $status",
    ].join("\n"),
    { mode: 0o755 },
  );
  return `${bin}:${process.env["PATH"] ?? ""}`;
}

/** A PATH whose git reaches no remote while the file `away` is there, as when GitHub answers 502. */
function gitWhileAway(away: string): string {
  const bin = join(dir, "bin-away");
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      `case "$1" in fetch|ls-remote|push) if [ -e '${away}' ]; then`,
      "  echo 'fatal: unable to access:' >&2; echo 'error: 502' >&2; exit 128",
      "fi;; esac",
      `exec '${real}' "$@"`,
    ].join("\n"),
    { mode: 0o755 },
  );
  return `${bin}:${process.env["PATH"] ?? ""}`;
}

/** Makes `cwd`'s origin look like one on GitHub, whose `gh` counts the builds of a commit as `builds` prints them. */
function onGitHub(cwd: string, builds: string): string {
  git(
    cwd,
    "config",
    `url.${join(dir, "origin.git")}.insteadOf`,
    "https://github.com/some/repo.git",
  );
  git(cwd, "config", "remote.origin.url", "https://github.com/some/repo.git");
  const bin = join(dir, "bin-gh");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${builds}\n`, { mode: 0o755 });
  return `${bin}:${process.env["PATH"] ?? ""}`;
}

/** A public repository whose suites run on GitHub: `verdicts` holds what each ended with, from when it is there. */
function withActions(cwd: string) {
  const verdicts = join(dir, "verdicts");
  const asked = join(dir, "asked");
  const runs = join(dir, "runs");
  writeFileSync(asked, "");
  writeFileSync(runs, '{"workflow_runs": []}');
  const answer = join(dir, "answer.cjs");
  writeFileSync(
    answer,
    `const { readFileSync, appendFileSync, existsSync, mkdirSync, writeFileSync } = require("node:fs");
    const args = process.argv.slice(2);
    const path = args[1] ?? "";
    const sha = () => /head_sha=(\\w+)|\\/commits\\/(\\w+)/.exec(path)?.[1];
    const verdicts = existsSync(${JSON.stringify(verdicts)}) ? JSON.parse(readFileSync(${JSON.stringify(verdicts)}, "utf8")) : undefined;
    const say = (value) => console.log(JSON.stringify(value));
    if (args.includes(".visibility")) console.log("public");
    else if (path.includes("check-runs")) console.log("0");
    else if (path.includes("/dispatches")) {
      appendFileSync(${JSON.stringify(asked)}, args.join(" ") + "\\n");
      say({ workflow_run_id: 7, html_url: "https://runs/7" });
    } else if (path.includes("/runs?")) console.log(readFileSync(${JSON.stringify(runs)}, "utf8"));
    else if (path.includes("/jobs")) {
      const jobs = Object.entries(verdicts ?? { check: null }).map(([name, conclusion]) => ({
        name: "tests / " + name, conclusion, status: conclusion === null ? "queued" : "completed",
        started_at: "2027-01-01T08:00:00Z", completed_at: "2027-01-01T08:02:00Z" }));
      say({ jobs });
    } else if (path.includes("/actions/runs/")) say({ status: verdicts ? "completed" : "in_progress", head_sha: "${"c".repeat(40)}", html_url: "https://runs/7" });
    else if (path.includes("/issues")) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      process.exit(1);
    } else if (args[0] === "run") {
      const into = args.at(-1) + "/evidence-unit-1-2";
      mkdirSync(into, { recursive: true });
      writeFileSync(into + "/test.log", 'x test failed (1) "test/a.test.ts: adds"\\n');
      writeFileSync(into + "/failures.json", JSON.stringify([{ title: "adds", text: "1, not 2" }]));
    } else process.exit(1);`,
  );
  return {
    path: onGitHub(cwd, `exec '${process.execPath}' '${answer}' "$@"`),
    asked: () => readFileSync(asked, "utf8"),
    has: () => writeFileSync(runs, '{"workflow_runs": [{"id": 7, "html_url": "https://runs/7"}]}'),
    end: (changes: Record<string, string> = {}) => {
      const passed = jobsFor(["check", "unit", "offline"]).map((name) => [name, "success"]);
      writeFileSync(verdicts, JSON.stringify({ ...Object.fromEntries(passed), ...changes }));
    },
  };
}

const remote = (cwd: string, ref: string) =>
  git(cwd, "ls-remote", "origin", ref).split(/\s/)[0] ?? "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "release-"));
  suiteLog = join(dir, "suites.log");
  writeFileSync(suiteLog, "");
  writeFileSync(
    join(dir, "suite.sh"),
    [
      'echo "start $1 $(git rev-parse HEAD) $RELEASE_HOLDER $(date +%s%N)" >> "$SUITE_LOG"',
      'if [ -n "${SUITE_HOOK:-}" ]; then sh -c "$SUITE_HOOK" hook "$1" || exit 1; fi',
      'sleep "${SUITE_SLEEP:-0.1}"',
      'echo "end $1 $(git rev-parse HEAD) $RELEASE_HOLDER $(date +%s%N)" >> "$SUITE_LOG"',
    ].join("\n"),
  );
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", "origin.git");
  const seed = clone("seed");
  writeFileSync(join(seed, ".gitignore"), ".wrangler/\n");
  git(seed, "add", ".gitignore");
  commit(seed, "src.ts");
  git(seed, "push", "--quiet", "origin", "HEAD:main", "HEAD:release");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("npm run release", () => {
  it("says that an image is missing when that kept the live suite from beginning", async () => {
    const cwd = clone("a");
    const head = commit(cwd, "a.ts");
    const slowOpen = join(dir, "slow-open.cjs");
    writeFileSync(
      slowOpen,
      `const fs = require("node:fs");
      const open = fs.open;
      fs.open = (path, ...rest) => String(path).endsWith("test-e2e.log")
        ? setTimeout(() => open(path, ...rest), 500)
        : open(path, ...rest);`,
    );
    const run = release(cwd, "a", {
      NODE_OPTIONS: `--require ${slowOpen}`,
      SUITE_HOOK: `if [ "$1" = test:e2e ]; then echo "images: not published: sandbox:12: the build failed: https://builds/1" >&2; exit 1; fi`,
    });
    expect(await run.status).toBe(1);
    expect(run.output()).toContain(
      "not released: test:e2e couldn't begin on " +
        `${head.slice(0, 8)}, as an image is not published: sandbox:12: the build failed: https://builds/1`,
    );
  });

  it("lets two agents release at once, one after the other, each moving release only to what was tested", async () => {
    const a = clone("a");
    const b = clone("b");
    commit(a, "a.ts");
    commit(b, "b.ts");
    const go = join(dir, "go");
    const first = release(a, "agent-a", {
      SUITE_HOOK: `while [ ! -e '${go}' ]; do sleep 0.1; done`,
    });
    await until(() => suiteRuns().length > 0);
    const second = release(b, "agent-b", {});
    await until(() => second.output().includes("waiting: the turn is held by agent-a"));
    const turns = new Set<string>();
    await until(() => turns.add(remote(a, "refs/heads/release-turn")).size > 3);
    const status = spawnSync(process.execPath, [SCRIPT, "--status"], {
      cwd: b,
      encoding: "utf8",
      env: { ...process.env, ...IDENTITY },
    });
    expect(status).toMatchObject({
      status: 0,
      stdout: expect.stringContaining("the turn is held by agent-a"),
    });
    writeFileSync(go, "");
    expect([await first.status, await second.status], first.output() + second.output()).toEqual([
      0, 0,
    ]);

    const released = remote(a, "refs/heads/release");
    git(a, "fetch", "--quiet", "origin");
    for (const work of ["a.ts", "b.ts"]) {
      expect(git(a, "show", `${released}:${work}`)).toContain(work);
    }
    expect([...testedSuites(released)].toSorted()).toEqual([
      "check",
      "test",
      "test:e2e",
      "test:offline",
    ]);
    // One holder at a time; the live suite beside the others, which run one after another.
    let running: Array<SuiteRun> = [];
    for (const run of suiteRuns()) {
      if (run.phase === "start") {
        expect(running.every((other) => other.holder === run.holder)).toBe(true);
        expect(
          running.filter(
            (other) => !other.suite.startsWith("test:e2e") && !run.suite.startsWith("test:e2e"),
          ),
        ).toEqual([]);
        running.push(run);
      } else {
        running = running.filter(
          (other) => !(other.suite === run.suite && other.holder === run.holder),
        );
      }
    }
    expect(remote(a, "refs/heads/release-turn")).toBe("");
    git(a, "fetch", "--quiet", "origin", "+refs/notes/releases:refs/notes/releases");
    expect(git(a, "notes", "--ref=releases", "show", released)).toMatch(
      / released on [\da-f]{40} by agent-/,
    );
  });

  it("gives the turn to those waiting in the order they came, even with the same name", async () => {
    const a = clone("a");
    const b = clone("b");
    const c = clone("c");
    commit(a, "a.ts");
    commit(b, "b.ts");
    commit(c, "c.ts");
    const go = join(dir, "go");
    const name = "e2b.local:workspace";
    const first = release(a, name, { SUITE_HOOK: `while [ ! -e '${go}' ]; do sleep 0.1; done` });
    await until(() => suiteRuns().length > 0);
    const second = release(b, name, {
      SUITE_HOOK: '[ "$1" = check ] && touch "$SUITE_LOG.b"; true',
    });
    await until(() => second.output().includes("0 ahead of us in line"));
    const third = release(c, "agent-c");
    await until(() => third.output().includes("1 ahead of us in line"));
    expect(git(c, "ls-remote", "origin", "refs/heads/release-queue/*").split("\n")).toHaveLength(2);
    writeFileSync(go, "");
    expect([await first.status, await second.status, await third.status]).toEqual([0, 0, 0]);
    expect(first.output() + second.output()).not.toContain("took over");
    const order = suiteRuns().flatMap((run) =>
      run.phase === "start" && run.suite === "check" ? [run.sha] : [],
    );
    const holders = suiteRuns().flatMap((run) =>
      run.phase === "start" && run.suite === "check" ? [run.holder] : [],
    );
    expect(holders.slice(0, 2)).toEqual([name, name]);
    expect(new Set(order).size).toBe(order.length);
    expect(git(a, "ls-remote", "origin", "refs/heads/release-queue/*")).toBe("");
  });

  it("takes the turn from a holder that died, once the turn is no longer renewed", async () => {
    const a = clone("a");
    const b = clone("b");
    commit(a, "a.ts");
    commit(b, "b.ts");
    const dying = release(a, "agent-a", { SUITE_SLEEP: "30", RELEASE_TURN_SECONDS: "6" });
    await until(() => dying.output().includes("running check"));
    process.kill(-dying.pid, "SIGKILL");
    await dying.status;
    const turn = remote(b, "refs/heads/release-turn");
    expect(turn).not.toBe("");

    const startedAt = Date.now();
    const next = release(b, "agent-b", { RELEASE_TURN_SECONDS: "6" });
    expect(await next.status, next.output()).toBe(0);
    expect(next.output()).toContain("waiting: the turn is held by agent-a since");
    expect(next.output()).toMatch(/took over the turn from agent-a, not renewed since/);
    expect(Date.now() - startedAt).toBeGreaterThan(2000);
    git(b, "fetch", "--quiet", "origin");
    expect(git(b, "show", `${remote(b, "refs/heads/release")}:b.ts`)).toContain("b.ts");
  });

  it("goes on waiting when the turn is renewed or given back between listing it and fetching it", async () => {
    const origin = join(dir, "origin.git");
    const b = clone("b");
    const work = commit(b, "b.ts");
    const [first, renewed, again] = [1, 2, 3].map((nth) => turnOf("agent-x", nth));
    git(origin, "update-ref", TURN, first ?? "");
    const changes = join(dir, "turn-changes");
    writeFileSync(
      changes,
      `${setTurn(renewed ?? "")}\n${setTurn(again ?? "")}\ngit -C '${origin}' update-ref -d ${TURN}\n`,
    );
    const waiting = release(b, "agent-b", { PATH: gitWithTurnChanges(changes) });
    expect(await waiting.status, waiting.output()).toBe(0);
    expect(waiting.output()).toContain("waiting: the turn is held by agent-x since");
    expect(readFileSync(changes, "utf8")).toBe("");
    expect(remote(b, "refs/heads/release")).toBe(work);
  });

  it("doesn't move release once someone else took the turn, even when it had no time to notice", async () => {
    const a = clone("a");
    commit(a, "a.ts");
    const before = remote(a, "refs/heads/release");
    const theirs = turnOf("agent-x", 1);
    const late = release(a, "agent-a", {
      RELEASE_RENEW_SECONDS: "60",
      SUITE_HOOK: `[ "$1" = test:offline ] && ${setTurn(theirs)}; true`,
    });
    expect(await late.status, late.output()).toBe(1);
    expect(late.output()).toContain("not released: someone took the turn over");
    expect(remote(a, "refs/heads/release")).toBe(before);
    expect(remote(a, TURN)).toBe(theirs);
  });

  it("keeps its place in line, and its turn, while GitHub can't be reached for a moment", async () => {
    const [a, b] = [clone("a"), clone("b")];
    commit(a, "a.ts");
    commit(b, "b.ts");
    const [away, go] = [join(dir, "away"), join(dir, "go")];
    const waitForGo = `while [ ! -e '${go}' ]; do sleep 0.1; done`;
    const holding = release(a, "agent-a", { SUITE_HOOK: `[ "$1" != check ] || { ${waitForGo}; }` });
    await until(() => holding.output().includes("running check"));
    const waiting = release(b, "agent-b", {
      PATH: gitWhileAway(away),
      SUITE_HOOK: `[ "$1" != test:e2e ] || { touch '${away}'; sleep 3; }`,
    });
    await until(() => waiting.output().includes("the turn is held by agent-a"));
    writeFileSync(away, "");
    await until(() => waiting.output().includes("waiting: trying again after"));
    expect(waiting.output()).toContain("unable to access: error: 502");
    rmSync(away);
    writeFileSync(go, "");
    expect(await holding.status, holding.output()).toBe(0);

    await until(() => /keeping a receipt: trying again after/.test(waiting.output()), 40_000);
    rmSync(away);
    expect(await waiting.status, waiting.output()).toBe(0);
    expect(waiting.output()).not.toContain("not released");
    git(b, "fetch", "--quiet", "origin");
    expect(git(b, "show", `${remote(b, "refs/heads/release")}:b.ts`)).toContain("b.ts");
  });

  it("gives up once GitHub has been away for as long as a turn lasts", async () => {
    const a = clone("a");
    commit(a, "a.ts");
    const before = remote(a, "refs/heads/release");
    const away = join(dir, "away");
    const run = release(a, "agent-a", {
      PATH: gitWhileAway(away),
      RELEASE_TURN_SECONDS: "2",
      SUITE_HOOK: `touch '${away}'; sleep 5`,
    });
    expect(await run.status, run.output()).toBe(1);
    expect(run.output()).toContain("not released");
    expect(remote(a, "refs/heads/release")).toBe(before);
  });

  it("says when Cloudflare builds nothing of what it released", async () => {
    const a = clone("a");
    const builds = join(dir, "builds");
    const path = onGitHub(
      a,
      `released=$(git -C '${join(dir, "origin.git")}' rev-parse release)
      case "$2" in *$released*) [ ! -e '${builds}' ] || { echo 1; exit; };; esac; echo 0`,
    );
    commit(a, "a.ts");
    const silent = release(a, "agent-a", { PATH: path, RELEASE_BUILD_SECONDS: "1" });
    expect(await silent.status, silent.output()).toBe(0);
    expect(silent.output()).toMatch(/^release: released: .*IT ISN'T LIVE: Cloudflare started no/m);
    commit(a, "b.ts");
    writeFileSync(builds, "");
    const built = release(a, "agent-a", { PATH: path });
    expect(await built.status, built.output()).toBe(0);
    expect(built.output()).toMatch(/^release: released: /m);
    expect(built.output()).not.toContain("IT ISN'T LIVE");
  });

  describe("on GitHub's machines", () => {
    it("releases what passed there, running only the live suite here", async () => {
      const a = clone("a");
      const work = commit(a, "a.ts");
      const actions = withActions(a);
      const run = release(a, "agent-a", { PATH: actions.path, RELEASE_BUILD_SECONDS: "1" });
      await until(() => testedSuites(work).has("test:e2e"));
      expect(remote(a, "refs/heads/release")).not.toBe(work);
      actions.end();
      expect(await run.status, run.output()).toBe(0);
      expect(remote(a, "refs/heads/release")).toBe(work);
      expect([...testedSuites(work)]).toEqual(["test:e2e"]);
      expect(actions.asked()).toContain(`ref=agent-ci/${work}`);
      expect(actions.asked()).toContain("inputs[suites]=check unit offline");
      git(a, "fetch", "--quiet", "origin", "+refs/notes/releases:refs/notes/releases");
      expect(git(a, "notes", "--ref=releases", "show", work)).toMatch(
        /test:offline passed on [\da-f]{40} by agent-a in 2 min \(https:\/\/runs\/7\)/,
      );
    });

    it("takes a run that the commit has already, and releases nothing that failed there", async () => {
      const a = clone("a");
      const work = commit(a, "a.ts");
      const actions = withActions(a);
      actions.has();
      actions.end({ "unit 2/2": "failure" });
      const before = remote(a, "refs/heads/release");
      // The run is from before and didn't pass, so unit gets a new one; the others count. The live suite ends
      // while GitHub is asked about the failed case, and something it started keeps its output open.
      const run = release(a, "agent-a", {
        PATH: actions.path,
        SUITE_HOOK: '[ "$1" = test:e2e ] && setsid sleep 2 & true',
      });
      expect(await run.status, run.output()).toBe(1);
      expect(actions.asked()).toContain("inputs[suites]=unit ");
      expect(run.output()).toContain("not released: test didn't pass");
      expect(run.output()).toContain("1, not 2");
      expect(remote(a, "refs/heads/release")).toBe(before);

      actions.end();
      const again = release(a, "agent-a", { PATH: actions.path, RELEASE_BUILD_SECONDS: "1" });
      expect(await again.status, again.output()).toBe(0);
      expect(actions.asked().trim().split("\n")).toHaveLength(1);
      expect(remote(a, "refs/heads/release")).toBe(work);
    });
  });

  it("answers --status to a reader that stops reading", () => {
    const a = clone("a");
    const shown = spawnSync(
      "bash",
      ["-c", 'set -o pipefail; "$0" "$1" --status | true', process.execPath, SCRIPT],
      { cwd: a, encoding: "utf8", env: { ...process.env, ...IDENTITY } },
    );
    expect(shown.stderr).toBe("");
    expect(shown.status).toBe(0);
  });

  it("tells agents apart on machines and in folders of the same name", async () => {
    const [first = "", second = ""] = [crypto.randomUUID(), crypto.randomUUID()];
    const holding = releaseAs(first, "one", { SUITE_SLEEP: "1" });
    await until(() => holding.output().includes("running check"));
    const waiting = releaseAs(second, "two");
    await until(() => waiting.output().includes(`the turn is held by ${first}`));
    expect(await holding.status).toBe(0);
    expect(await waiting.status).toBe(0);
    expect(waiting.output()).not.toContain("an earlier run of ours");
  });

  it("gives the turn back and stops its suite when it is stopped", async () => {
    const a = clone("a");
    commit(a, "a.ts");
    const before = remote(a, "refs/heads/release");
    const stopped = release(a, "agent-a", { SUITE_SLEEP: "30" });
    await until(() => stopped.output().includes("running check"));
    process.kill(stopped.pid, "SIGTERM");
    expect(await stopped.status).toBe(130);
    expect(stopped.output()).toContain("not released: stopped by SIGTERM");
    expect(remote(a, "refs/heads/release-turn")).toBe("");
    expect(remote(a, "refs/heads/release")).toBe(before);
    expect(suiteRuns().filter((run) => run.phase === "end")).toEqual([]);
  });

  it("releases the commit it tested when main moves on, and nothing when release was moved meanwhile", async () => {
    const a = clone("a");
    const other = clone("other");
    const work = commit(a, "a.ts");
    const later = join(dir, "later");
    git(dir, "clone", "--quiet", join(dir, "origin.git"), later);
    const pushLater = `[ "$1" = test:e2e ] && cd ${later} && git pull --quiet origin main && echo x >> late.ts && git add late.ts && git commit --quiet -m late && git push --quiet origin HEAD:main; true`;
    const moved = release(a, "agent-a", { SUITE_HOOK: pushLater });
    expect(await moved.status).toBe(0);
    const released = remote(a, "refs/heads/release");
    expect(released).toBe(work);
    expect(remote(a, "refs/heads/main")).not.toBe(work);
    expect(testedSuites(work).has("test:e2e")).toBe(true);

    commit(a, "a2.ts");
    const emergency = commit(other, "hotfix.ts");
    git(other, "pull", "--quiet", "--rebase", "origin", "main");
    git(other, "push", "--quiet", "origin", "HEAD:main");
    const byHand = `[ "$1" = test:e2e ] && cd ${join(dir, "other")} && git push --quiet origin HEAD:refs/heads/release; true`;
    const refused = release(a, "agent-a", { SUITE_HOOK: byHand });
    expect(await refused.status).toBe(1);
    expect(refused.output()).toMatch(
      /not released: release moved to [\da-f]{8} while [\da-f]{8} was tested/,
    );
    expect(remote(a, "refs/heads/release")).not.toBe(remote(a, "refs/heads/main"));
    expect(emergency).not.toBe("");

    const before = suiteRuns().length;
    const again = release(a, "agent-a");
    expect(await again.status).toBe(0);
    expect(again.output()).toContain("receipts already cover");
    expect(suiteRuns().length).toBe(before);
    expect(remote(a, "refs/heads/release")).toBe(remote(a, "refs/heads/main"));
  });

  it("doesn't release a commit whose checkout changed during its tests", async () => {
    const a = clone("a");
    const work = commit(a, "a.ts");
    const before = remote(a, "refs/heads/release");
    const dirty = release(a, "agent-a", {
      SUITE_HOOK: '[ "$1" = test ] && echo changed >> src.ts; true',
    });
    expect(await dirty.status).toBe(1);
    expect(dirty.output()).toContain("the release checkout is no longer exactly");
    expect(remote(a, "refs/heads/release")).toBe(before);
    expect(remote(a, "refs/heads/main")).toBe(work);
    expect(remote(a, "refs/heads/release-turn")).toBe("");
  });
});

describe("the suites a release runs", () => {
  it("follows AGENTS.md: the full live suite unless only the page or documentation changed", () => {
    expect(suitesFor(["src/agent.ts"])).toEqual(["check", "test", "test:offline", "test:e2e"]);
    expect(suitesFor(["web/app.tsx", "README.md"])).toEqual([
      "check",
      "test",
      "test:offline",
      "test:ui",
      "test:loads",
      "test:layout",
      "test:e2e:smoke",
    ]);
    expect(suitesFor(["docs/reference.md"])).toEqual(["check", "test", "test:e2e:smoke"]);
    expect(suitesFor(["web/app.tsx", "scripts/deploy.sh"]).at(-1)).toBe("test:e2e");
    expect(covers(new Set(["test:e2e"]), "test:e2e:smoke")).toBe(true);
    expect(covers(new Set(["test:e2e:smoke"]), "test:e2e")).toBe(false);
  });

  it("runs again only the cases that failed, where the suite can run them alone", () => {
    expect(
      retryArgs("test:e2e", [
        "test/agent.e2e.test.ts: live agent > restores a named profile (in a second sandbox)",
        "test/agent.e2e.test.ts: takes a secret off a page",
      ]),
    ).toEqual([
      "test/agent.e2e.test.ts",
      "-t",
      String.raw`restores a named profile \(in a second sandbox\)|takes a secret off a page`,
    ]);
    expect(retryArgs("test:ui", ["test:ui: aPressIsHeard"])).toBeUndefined();
    expect(retryArgs("test", ["test/sandbox.test.ts"])).toBeUndefined();
    expect(retryArgs("check", ["src/a.ts:1:1"])).toBeUndefined();
  });
});
