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

/** Starts the suites on `sha`, which `repo` needn't have on a branch yet. */
export async function startRun(of: {
  repo: string;
  remote: string;
  sha: string;
  suites: ReadonlyArray<Suite>;
  live?: Live | undefined;
}): Promise<Started> {
  const branch = `agent-ci/${of.sha}`;
  await command("git", "push", "--quiet", "--force", of.remote, `${of.sha}:refs/heads/${branch}`);
  const inputs = {
    suites: of.suites.join(" ") || "none",
    jobs: JSON.stringify(jobsFor(of.suites)),
    live: of.live ?? "none",
  };
  let answer: string;
  try {
    answer = await github(
      `repos/${of.repo}/actions/workflows/${WORKFLOW}/dispatches`,
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "-f",
      `ref=${branch}`,
      ...Object.entries(inputs).flatMap(([name, value]) => ["-f", `inputs[${name}]=${value}`]),
    );
  } finally {
    // GitHub needs it only to start the run, whose machines and restarts ask for the commit itself.
    await command("git", "push", "--quiet", of.remote, "--delete", branch);
  }
  const { workflow_run_id: id, html_url: url } = parseJsonObject(answer);
  return { id: Number(id), url: String(url) };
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
  isOver: boolean;
  passed: boolean;
  minutes: number;
  jobs: Array<JobState>;
};

const secondsBetween = (from: unknown, to: unknown) =>
  typeof from === "string" && typeof to === "string"
    ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
    : 0;

export async function stateOf(repo: string, id: number): Promise<RunState> {
  const [of, listed] = (
    await Promise.all([
      github(`repos/${repo}/actions/runs/${id}`),
      github(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`),
    ])
  ).map((text) => parseJsonObject(text));
  const isOver = of?.["status"] === "completed";
  return {
    sha: String(of?.["head_sha"]),
    url: String(of?.["html_url"]),
    isOver,
    passed: isOver && of["conclusion"] === "success",
    minutes: Math.round(secondsBetween(of?.["run_started_at"], of?.["updated_at"]) / 6) / 10,
    jobs: objects(listed?.["jobs"])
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
