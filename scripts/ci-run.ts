/** Runs suites of a commit on GitHub Actions, and reads what came of them. */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { jobsFor, parseJob } from "./ci-plan.ts";
import type { Job, Live, Suite } from "./ci-plan.ts";

const WORKFLOW = "agent-ci.yml";
const REPEATS = "repeats.yml";
const PASSING = new Set(["success", "skipped", "neutral"]);
const run = promisify(execFile);

async function command(name: string, ...args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await run(name, args, { maxBuffer: Infinity });
  return stdout.trim();
}

const github = (path: string, ...args: ReadonlyArray<string>) =>
  command("gh", "api", path, ...args);

const objects = (value: unknown): Array<JsonObject> =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];

/** `owner/name` of a remote on GitHub. */
export function repositoryIn(url: string): string | undefined {
  return /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1];
}

/** Whether GitHub runs its standard machines for free there, which it does for public repositories. */
export async function isPublic(repo: string): Promise<boolean> {
  return (await github(`repos/${repo}`, "--jq", ".visibility")) === "public";
}

export type Started = { id: number; url: string };

/** Gives GitHub `sha`, which needn't be on a branch, only while `start` needs it there: machines ask for the commit. */
async function withBranch(
  remote: string,
  sha: string,
  start: (branch: string) => Promise<Started>,
): Promise<Started> {
  const branch = `agent-ci/${sha}`;
  await command("git", "push", "--quiet", "--force", remote, `${sha}:refs/heads/${branch}`);
  try {
    return await start(branch);
  } finally {
    await command("git", "push", "--quiet", remote, "--delete", branch);
  }
}

async function dispatch(
  repo: string,
  workflow: string,
  ref: string,
  inputs: Record<string, string>,
): Promise<Started> {
  const answer = await github(
    `repos/${repo}/actions/workflows/${workflow}/dispatches`,
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    "-f",
    `ref=${ref}`,
    ...Object.entries(inputs).flatMap(([name, value]) => ["-f", `inputs[${name}]=${value}`]),
  );
  const { workflow_run_id: id, html_url: url } = parseJsonObject(answer);
  return { id: Number(id), url: String(url) };
}

/** Starts the suites on `sha`, which `repo` needn't have on a branch yet. */
export const startRun = (of: {
  repo: string;
  remote: string;
  sha: string;
  suites: ReadonlyArray<Suite>;
  live?: Live | undefined;
}): Promise<Started> =>
  withBranch(of.remote, of.sha, (branch) =>
    dispatch(of.repo, WORKFLOW, branch, {
      suites: of.suites.join(" ") || "none",
      jobs: JSON.stringify(jobsFor(of.suites)),
      live: of.live ?? "none",
    }),
  );

/**
 * Runs the suites on `sha` so many times over, with the workflow of main, so that commits older than it can be asked.
 * GitHub adds what comes of a run to the checks of the commit that it was started from, where agents that watch that
 * commit would take it for news of theirs. So that is a commit of its own, with the files of main.
 */
export async function startRepeats(of: {
  repo: string;
  remote: string;
  sha: string;
  suites: ReadonlyArray<Suite>;
  times: number;
}): Promise<Started> {
  const name = `${of.suites.join(" ")} · ${of.times} times on ${of.sha.slice(0, 8)}`;
  await command("git", "fetch", "--quiet", of.remote, "main");
  const main = await command("git", "rev-parse", "FETCH_HEAD");
  const from = await command("git", "commit-tree", `${main}^{tree}`, "-p", main, "-m", name);
  return await withBranch(of.remote, of.sha, () =>
    withBranch(of.remote, from, (branch) =>
      dispatch(of.repo, REPEATS, branch, {
        name,
        sha: of.sha,
        jobs: JSON.stringify(jobsFor(of.suites)),
        times: JSON.stringify(Array.from({ length: of.times }, (_, at) => at + 1)),
      }),
    ),
  );
}

/** The latest run on each commit that was asked for these suites, whether it has ended or not. */
export async function runsOf(repo: string, sha: string): Promise<Array<Started>> {
  const { workflow_runs: runs } = parseJsonObject(
    await github(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=30`),
  );
  return objects(runs).map((one) => ({ id: Number(one["id"]), url: String(one["html_url"]) }));
}

export type JobState = {
  name: string;
  /** Undefined for a job without a suite, such as the live tests. */
  job: Job | undefined;
  /** Undefined while it runs or waits for a machine. */
  passed: boolean | undefined;
  seconds: number;
};

export type RunState = {
  sha: string;
  url: string;
  /** Whether it is of `startRepeats`. */
  isRepeated: boolean;
  isOver: boolean;
  passed: boolean;
  minutes: number;
  jobs: Array<JobState>;
};

const secondsBetween = (from: unknown, to: unknown) =>
  typeof from === "string" && typeof to === "string"
    ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
    : 0;

const PAGE = 100;

async function jobsIn(repo: string, id: number): Promise<Array<JsonObject>> {
  const found: Array<JsonObject> = [];
  for (let page = 1; ; page++) {
    const path = `repos/${repo}/actions/runs/${id}/jobs?per_page=${PAGE}&page=${page}`;
    const jobs = objects(parseJsonObject(await github(path))["jobs"]);
    found.push(...jobs);
    if (jobs.length < PAGE) {
      return found;
    }
  }
}

export async function stateOf(repo: string, id: number): Promise<RunState> {
  const [of, jobs] = await Promise.all([
    github(`repos/${repo}/actions/runs/${id}`).then(parseJsonObject),
    jobsIn(repo, id),
  ]);
  const isOver = of["status"] === "completed";
  return {
    // The workflow of main runs the repeats, and only their name has the commit that they test.
    sha: / times on (\w+)$/.exec(String(of["display_title"]))?.[1] ?? String(of["head_sha"]),
    url: String(of["html_url"]),
    isRepeated: String(of["path"]).includes(REPEATS),
    isOver,
    passed: isOver && of["conclusion"] === "success",
    minutes: Math.round(secondsBetween(of["run_started_at"], of["updated_at"]) / 6) / 10,
    jobs: jobs
      .filter((one) => one["conclusion"] !== "skipped")
      .map((one) => ({
        name: String(one["name"]).replace("tests / ", ""),
        job: parseJob(String(one["name"])),
        passed: one["status"] === "completed" ? PASSING.has(String(one["conclusion"])) : undefined,
        seconds: secondsBetween(one["started_at"], one["completed_at"]),
      })),
  };
}

/** How a suite did over all its machines; undefined while nothing failed and some still run or haven't begun. */
export function verdictOn(suite: Suite, { jobs, isOver }: RunState): boolean | undefined {
  const mine = jobs.filter(({ job }) => job?.suite === suite);
  if (mine.some(({ passed }) => passed === false)) {
    return false;
  }
  const expected = jobsFor([suite]).length;
  const done = mine.filter(({ passed }) => passed === true).length;
  return done >= expected ? true : isOver ? false : undefined;
}

/** What each job of a run left: its receipts, its failures in `failures.md`, and its traces. */
export async function fetchEvidence(
  repo: string,
  id: number,
  into: string,
): Promise<Array<string>> {
  rmSync(into, { recursive: true, force: true });
  await command("gh", "run", "download", String(id), "--repo", repo, "--dir", into);
  return existsSync(into) ? readdirSync(into).map((name) => join(into, name)) : [];
}

export function readIfThere(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
