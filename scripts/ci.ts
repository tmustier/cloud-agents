// npm run ci [-- check unit clients specs offline ui loads layout e2e|smoke] [--wait]
// npm run ci -- ui offline --times 20 [--at <commit>]
// npm run ci -- result [run] [--wait]
// The first runs suites on GitHub's machines, on the files as they are here, committed or not. Without names it takes
// those that AGENTS.md asks for after the changes since main. The second runs them over and over, which shows what fails
// now and then, also on a commit from before. The last says what came of either.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { parseJob, readSuites, suiteOf } from "./ci-plan.ts";
import type { Suite } from "./ci-plan.ts";
import {
  fetchEvidence,
  isPublic,
  readIfThere,
  repositoryIn,
  startRepeats,
  startRun,
  stateOf,
} from "./ci-run.ts";
import type { RunState } from "./ci-run.ts";
import { casesIn, lookUp } from "./failing.ts";
import { endOf, failuresIn, saveFailures, savedFailures, shown, tally } from "./failures.ts";
import { suitesFor } from "./release-plan.ts";

const LAST = ".wrangler/ci/last";
// agent-default (not a user rule): 2027-01-01 — how often `--wait` looks.
const LOOK_MS = 10_000;
// agent-default (not a user rule): 2027-01-02 — how long GitHub, or the way to it, can be away meanwhile.
const AWAY_MS = 600_000;

const say = (line: string) => process.stdout.write(`${line}\n`);

// `npm run ci -- result | head` closes the pipe while there is more to say.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") {
    throw error;
  }
});

function git(args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}): string {
  const { status, stdout, stderr } = spawnSync("git", args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: Infinity,
  });
  if (status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${stderr.trim()}`);
  }
  return stdout.trim();
}

/** HEAD, or a commit that no branch has of the files as they are, for what git tracks. */
function commitAsIs(): string {
  const head = git(["rev-parse", "HEAD"]);
  const folder = mkdtempSync(join(tmpdir(), "ci-index-"));
  try {
    const index = { GIT_INDEX_FILE: join(folder, "index") };
    const ours = git(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    copyFileSync(ours, index.GIT_INDEX_FILE);
    // Git looks again into files that changed in the second its index was written, and that only by the index's own time.
    const { atime, mtime } = statSync(ours);
    utimesSync(index.GIT_INDEX_FILE, atime, mtime);
    git(["add", "--update", ":/"], index);
    const tree = git(["write-tree"], index);
    return tree === git(["rev-parse", "HEAD^{tree}"])
      ? head
      : git(["commit-tree", tree, "-p", head, "-m", `Uncommitted work on ${head.slice(0, 8)}`]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The suites that a release of what changed here since main would run, but for the live ones. */
function suitesOfChanges(remote: string, sha: string): Array<Suite> {
  git(["fetch", "--quiet", remote, "main"]);
  const changed = git(["diff", "--name-only", `${remote}/main...${sha}`])
    .split("\n")
    .filter(Boolean);
  const suites = suitesFor(changed).flatMap((script) => suiteOf(script) ?? []);
  const isChanged = (path: RegExp) => changed.some((one) => path.test(one));
  return [
    ...suites,
    ...(isChanged(/^(?:clients\/|src\/timeline\.ts$)/) ? (["clients"] as const) : []),
    ...(isChanged(/^specs\//) ? (["specs"] as const) : []),
  ];
}

type How = { times: number; at: string | undefined; waits: boolean };

async function start(names: ReadonlyArray<string>, { times, at, waits }: How): Promise<void> {
  const remote = "origin";
  const { suites: named, live } = readSuites(names);
  const repo = repositoryIn(git(["config", `remote.${remote}.url`]));
  if (repo === undefined) {
    throw new Error(`${remote} isn't on GitHub. Run the suites here, such as npm test.`);
  }
  // agent-rule (not a user rule): 2027-01-01 — what is pushed to a public repository can't be taken back, and these
  // files may be unfinished work.
  const leaks = spawnSync(process.execPath, ["scripts/check-public.ts"], { encoding: "utf8" });
  if (leaks.status !== 0) {
    throw new Error(`Nothing was pushed: ${leaks.stdout}${leaks.stderr}`);
  }
  if (times > 1 && live !== undefined) {
    throw new Error("The live tests have one deployment, so they can't run many times at once.");
  }
  const sha = at === undefined ? commitAsIs() : git(["rev-parse", "--verify", `${at}^{commit}`]);
  const suites = names.length === 0 ? suitesOfChanges(remote, sha) : named;
  const { id, url } =
    times > 1
      ? await startRepeats({ repo, remote, sha, suites, times })
      : await startRun({ repo, remote, sha, suites, live });
  mkdirSync(".wrangler/ci", { recursive: true });
  writeFileSync(LAST, String(id));
  const head = git(["rev-parse", "HEAD"]);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  say(`${[...suites, live].filter(Boolean).join(", ")} on ${sha.slice(0, 8)}: ${url}`);
  if (at === undefined && sha !== head) {
    say("It has your uncommitted changes, in a commit that is on no branch of yours.");
  }
  if (untracked.length > 0) {
    say(`Left out, as git doesn't track them (git add includes them): ${untracked.join(", ")}`);
  }
  if (!(await isPublic(repo))) {
    say(`${repo} isn't public, so GitHub charges these minutes to its owner.`);
  }
  if (waits) {
    await result(String(id), true);
    return;
  }
  if (times > 1) {
    say(`When it ended: npm run ci -- result ${id}`);
    return;
  }
  say(`Watch with github_watch: ${repo}@${sha}`);
  say("Then, if something failed: npm run ci -- result");
}

async function ended(repo: string, id: number): Promise<RunState> {
  let answered = Date.now();
  for (;;) {
    try {
      const state = await stateOf(repo, id);
      if (state.isOver) {
        return state;
      }
      answered = Date.now();
    } catch (error) {
      if (Date.now() - answered > AWAY_MS) {
        throw error;
      }
    }
    await sleep(LOOK_MS);
  }
}

/** Puts receipts and traces where a run here leaves them, so that `failing` and `--reproduce` find them. */
function keep(folder: string, checks: string): string {
  let receipts = "";
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const from = join(folder, entry.name);
    if (entry.isDirectory()) {
      cpSync(from, join(checks, entry.name), { recursive: true });
    } else if (entry.name.endsWith(".log")) {
      const text = readIfThere(from);
      receipts += text;
      appendFileSync(join(checks, entry.name), text);
    }
  }
  return receipts;
}

/** How often each job failed of the times it ran. */
function sayRates({ jobs }: RunState): void {
  const byJob = Map.groupBy(jobs, ({ name }) => name.replace(/ · \d+$/, ""));
  for (const [name, times] of byJob) {
    const done = times.filter(({ passed }) => passed !== undefined);
    const failed = done.filter(({ passed }) => passed === false).length;
    say(`${failed === 0 ? "✓" : "✗"} ${name}: ${failed} of ${done.length} failed`);
  }
}

async function result(given: string | undefined, waits: boolean): Promise<void> {
  const id = Number(given ?? readIfThere(LAST));
  const repo = repositoryIn(git(["config", "remote.origin.url"]));
  if (!id || repo === undefined) {
    throw new Error("Name the run, by the number at the end of its address.");
  }
  const state = waits ? await ended(repo, id) : await stateOf(repo, id);
  const failed = state.jobs.filter(({ passed }) => passed === false);
  const open = state.jobs.filter(({ passed }) => passed === undefined);
  say(
    `${state.url} on ${state.sha.slice(0, 8)}: ${
      state.isOver
        ? `${state.passed ? "passed" : "didn't pass"} in ${state.minutes} min`
        : `${open.length} of ${state.jobs.length} still run`
    }`,
  );
  for (const { name, passed, seconds } of state.isRepeated ? [] : state.jobs) {
    say(
      `${passed === undefined ? "…" : passed ? "✓" : "✗"} ${name}${seconds ? ` ${seconds} s` : ""}`,
    );
  }
  if (state.isRepeated) {
    sayRates(state);
  }
  if (failed.length > 0) {
    const checks = process.env["CHECK_DIR"] ?? ".wrangler/checks";
    mkdirSync(checks, { recursive: true });
    const folders = await fetchEvidence(repo, id, resolve(".wrangler/ci", String(id)));
    const receipts = folders.map((folder) => keep(folder, checks)).join("");
    const failures = folders.map(savedFailures);
    say(`\n${shown(state.isRepeated ? tally(failures) : failures.flat())}`);
    const red = receipts.split("\n").filter((line) => / failed \(\d+\)/.test(line));
    const known = await lookUp([...new Set(red.flatMap(casesIn))], red[0] ?? "");
    say(`\n${known.map((one) => `${one}\n`).join("")}Receipts and traces: ${checks}`);
    say(`A whole log: gh run view ${id} --log-failed`);
  }
  process.exitCode = state.passed ? 0 : state.isOver || failed.length > 0 ? 1 : 3;
}

/** One line for GitHub's workflow commands: https://docs.github.com/actions/reference/workflow-commands-for-github-actions */
const escaped = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapedProperty = (text: string) =>
  escaped(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

/** Runs a job of `jobsFor` on the machine that GitHub gave it. */
async function runJob(name: string): Promise<void> {
  const job = parseJob(name);
  if (job === undefined) {
    throw new Error(`Unknown job: ${name}`);
  }
  const checks = process.env["CHECK_DIR"] ?? ".wrangler/checks";
  mkdirSync(checks, { recursive: true });
  const child = spawn("npm", ["run", job.script], {
    env: { ...process.env, ...(job.shard !== undefined && { SHARD: job.shard }) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const [from, to] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ] as const) {
    from.setEncoding("utf8").on("data", (text: string) => {
      log += text;
      to.write(text);
    });
  }
  const status = await new Promise<number>((done, fail) => {
    child.once("error", fail);
    child.once("close", (code) => done(code ?? 1));
  });
  process.exitCode = status;
  if (status === 0) {
    return;
  }
  const found = failuresIn(log);
  const failures =
    found.length > 0 ? found : [{ title: `npm run ${job.script}`, text: endOf(log) }];
  saveFailures(checks, failures);
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary !== undefined) {
    appendFileSync(summary, shown(failures));
  }
  for (const one of failures) {
    say(`::error title=${escapedProperty(`${name}: ${one.title}`)}::${escaped(one.text)}`);
  }
}

if (import.meta.main) {
  const job = process.env["CI_JOB"];
  try {
    if (job !== undefined) {
      await runJob(job);
    } else {
      const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
          wait: { type: "boolean", default: false },
          times: { type: "string", default: "1" },
          at: { type: "string" },
        },
      });
      if (positionals[0] === "result") {
        await result(positionals[1], values.wait);
      } else {
        const times = Number(values.times);
        if (!Number.isSafeInteger(times) || times < 1) {
          throw new Error(`--times is ${values.times}; it has to be a number such as 20.`);
        }
        await start(positionals, { times, at: values.at, waits: values.wait });
      }
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
