import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";
import { parseRepo } from "./project.ts";
import type { AskGitHub } from "./project.ts";
import type { Sql } from "./sql.ts";

/** A branch that ends in a commit an agent made, as its sandbox last had it. */
export type BranchHead = {
  /** `owner/name` on GitHub. */
  repo: string;
  branch: string;
  head: string;
  /** Whether the sandbox knows of a branch on GitHub with that commit. A clone of one branch doesn't, for the others it pushed. */
  pushed: boolean;
};

/**
 * How far a branch got. `pushed` is on GitHub but not on the default branch, `merged` is on the default branch, and
 * `released` is on the branch a repository releases from.
 */
export type Stage = "unpushed" | "pushed" | "open" | "closed" | "merged" | "released";

/** How far a branch an agent committed to has got, as GitHub last said. */
export type Landing = {
  repo: string;
  branch: string;
  stage: Stage;
  /** Its pull request, if it has one. */
  pull?: number;
  /** Nothing more is expected: it is as far as its repository takes work, or its pull request was closed. */
  over: boolean;
};

type Found = Pick<Landing, "stage" | "pull" | "over">;

/** Where a repository's work ends up. */
export type FinishLine = { main: string; release?: string };

// agent-default (not a user rule): 2026-12-26 — a repository with a branch of this name releases from it.
const RELEASE_BRANCH = "release";
// agent-default (not a user rule): 2026-12-26 — how many branches one agent is followed on, and how long a name may be.
const MAX_BRANCHES = 30;
const MAX_NAME = 255;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Reads the output of `src/branches.py`, which a sandbox could have tampered with. */
export function parseBranchHeads(text: string): Array<BranchHead> {
  const value: unknown = JSON.parse(text);
  const heads: Array<BranchHead> = [];
  for (const one of Array.isArray(value) ? value : []) {
    if (!isJsonObject(one)) {
      continue;
    }
    const { repo, branch, head, pushed } = one;
    const named = typeof repo === "string" ? parseRepo(repo) : undefined;
    if (
      named !== undefined &&
      named.branch === undefined &&
      named.repo === repo &&
      typeof branch === "string" &&
      branch !== "" &&
      branch.length <= MAX_NAME &&
      typeof head === "string" &&
      OID.test(head) &&
      heads.length < MAX_BRANCHES
    ) {
      heads.push({ repo, branch, head, pushed: pushed === true });
    }
  }
  return heads;
}

async function listFrom(response: Response, about: string): Promise<Array<JsonObject>> {
  const found: unknown = response.ok ? await response.json() : undefined;
  if (!Array.isArray(found)) {
    throw new Error(`GitHub answered ${response.status} about ${about}`);
  }
  return found.filter(isJsonObject);
}

async function objectFrom(response: Response, about: string): Promise<JsonObject> {
  const found: unknown = response.ok ? await response.json() : undefined;
  if (!isJsonObject(found)) {
    throw new Error(`GitHub answered ${response.status} about ${about}`);
  }
  return found;
}

export async function finishLineOf(repo: string, ask: AskGitHub): Promise<FinishLine> {
  const [about, release] = await Promise.all([
    ask(`/repos/${repo}`),
    ask(`/repos/${repo}/branches/${RELEASE_BRANCH}`),
  ]);
  const main = (await objectFrom(about, repo))["default_branch"];
  if (typeof main !== "string") {
    throw new Error(`GitHub named no default branch for ${repo}`);
  }
  if (!release.ok && release.status !== 404) {
    throw new Error(`GitHub answered ${release.status} about the branches of ${repo}`);
  }
  return release.ok && main !== RELEASE_BRANCH ? { main, release: RELEASE_BRANCH } : { main };
}

/** Whether `branch` has the commit `sha`; undefined when GitHub knows no such commit. */
async function holds(
  repo: string,
  branch: string,
  sha: string,
  ask: AskGitHub,
): Promise<boolean | undefined> {
  const response = await ask(
    `/repos/${repo}/compare/${encodeURIComponent(branch)}...${sha}?per_page=1`,
  );
  if (response.status === 404) {
    // GitHub answers 404 also for a commit it has, when that shares no history with the branch.
    return (await response.text()).includes("No common ancestor") ? false : undefined;
  }
  const { status } = await objectFrom(response, `${sha} in ${repo}`);
  return status === "identical" || status === "behind";
}

const GITHUB_PAGE = 100;

/** A cherry-pick or a rebase keeps who wrote a commit, when, and the message. */
type Authored = { sha: string; date: string; key: string };

function authoredOf(entry: JsonObject): Authored | undefined {
  const { sha, commit } = entry;
  const { author, message } = isJsonObject(commit) ? commit : {};
  if (typeof sha !== "string" || !isJsonObject(author) || typeof message !== "string") {
    return undefined;
  }
  // `cherry-pick -x` adds a line at the end.
  const [title] = message.split("\n", 1);
  const date = String(author["date"]);
  return { sha, date, key: JSON.stringify([author["email"], date, title]) };
}

/** What a commit changes, whatever the lines it is at. */
async function changeOf(repo: string, sha: string, ask: AskGitHub): Promise<string> {
  const commit = await objectFrom(await ask(`/repos/${repo}/commits/${sha}`), sha);
  const files = Array.isArray(commit["files"]) ? commit["files"].filter(isJsonObject) : [];
  return JSON.stringify([
    commit["stats"],
    files.map(({ filename, status, patch, sha: blob }) => [
      filename,
      status,
      // GitHub gives no patch for a binary or very large file.
      typeof patch === "string" ? patch.replaceAll(/^@@ .*$/gm, "@@") : blob,
    ]),
  ]);
}

/** The commits `branch` lacks up to `sha`; undefined when there are more than GitHub names at once. */
async function missingFrom(
  repo: string,
  branch: string,
  sha: string,
  ask: AskGitHub,
): Promise<Array<Authored> | undefined> {
  const response = await ask(
    `/repos/${repo}/compare/${encodeURIComponent(branch)}...${sha}?per_page=${GITHUB_PAGE}`,
  );
  if (response.status === 404) {
    return undefined;
  }
  const { commits, total_commits: total } = await objectFrom(response, `${sha} in ${repo}`);
  const found = Array.isArray(commits) ? commits.filter(isJsonObject).map(authoredOf) : [];
  const known = found.filter((one) => one !== undefined);
  return known.length === total ? known : undefined;
}

/**
 * The newest commit on `branch` that `sha` came in by, if every commit `branch` lacks up to `sha` is there as a copy
 * that changes the same.
 */
async function copyOn(
  repo: string,
  branch: string,
  sha: string,
  ask: AskGitHub,
): Promise<string | undefined> {
  const missing = await missingFrom(repo, branch, sha, ask);
  if (missing === undefined || missing.length === 0) {
    return undefined;
  }
  const since = missing.map(({ date }) => date).reduce((a, b) => (a < b ? a : b));
  const there: Array<Authored> = [];
  for (let page = 1; ; page++) {
    const query = `sha=${encodeURIComponent(branch)}&since=${since}&per_page=${GITHUB_PAGE}&page=${page}`;
    const entries = await listFrom(
      await ask(`/repos/${repo}/commits?${query}`),
      `the commits of ${repo}`,
    );
    there.push(...entries.map(authoredOf).filter((one) => one !== undefined));
    if (entries.length < GITHUB_PAGE) {
      break;
    }
  }
  const pairs = missing.map(({ sha: own, key }) => ({
    own,
    copy: there.findIndex((one) => one.key === key),
  }));
  if (pairs.some(({ copy }) => copy === -1)) {
    return undefined;
  }
  for (const { own, copy } of pairs) {
    const [mine, theirs] = await Promise.all([
      changeOf(repo, own, ask),
      changeOf(repo, String(there[copy]?.sha), ask),
    ]);
    if (mine !== theirs) {
      return undefined;
    }
  }
  return there[Math.min(...pairs.map(({ copy }) => copy))]?.sha;
}

type Pull = { number: number; isOpen: boolean; head: string; mergedAs?: string };

/** The pull requests from `branch`, newest first. */
async function pullsFrom(repo: string, branch: string, ask: AskGitHub): Promise<Array<Pull>> {
  const owner = repo.slice(0, repo.indexOf("/"));
  const head = encodeURIComponent(`${owner}:${branch}`);
  const response = await ask(`/repos/${repo}/pulls?state=all&head=${head}&per_page=10`);
  const found: unknown = response.ok ? await response.json() : undefined;
  if (!Array.isArray(found)) {
    throw new Error(`GitHub answered ${response.status} about the pull requests of ${repo}`);
  }
  const pulls: Array<Pull> = [];
  for (const one of found) {
    if (!isJsonObject(one) || typeof one["number"] !== "number" || !isJsonObject(one["head"])) {
      continue;
    }
    const merged = one["merged_at"] !== null && one["merged_at"] !== undefined;
    const mergedAs = one["merge_commit_sha"];
    pulls.push({
      number: one["number"],
      isOpen: one["state"] === "open",
      head: String(one["head"]["sha"]),
      ...(merged && typeof mergedAs === "string" && { mergedAs }),
    });
  }
  return pulls;
}

/** The pull request that carries `head`: the one that ends in it, or the newest if `head` is part of that. */
async function pullOf(
  { repo, branch, head }: BranchHead,
  ask: AskGitHub,
): Promise<Pull | undefined> {
  const pulls = await pullsFrom(repo, branch, ask);
  const exact = pulls.find((pull) => pull.head === head);
  const [newest] = pulls;
  if (exact !== undefined || newest === undefined) {
    return exact;
  }
  return (await holds(repo, newest.head, head, ask)) === true ? newest : undefined;
}

/** Asks GitHub how far a branch has got. Throws when GitHub can't say now. */
export async function findLanding(
  branch: BranchHead,
  line: FinishLine,
  ask: AskGitHub,
): Promise<Found> {
  const { repo } = branch;
  if (!branch.pushed && (await holds(repo, line.main, branch.head, ask)) === undefined) {
    return { stage: "unpushed", over: false };
  }
  const pull = await pullOf(branch, ask);
  const numbered = pull === undefined ? {} : { pull: pull.number };
  if (pull?.isOpen === true) {
    return { stage: "open", over: false, ...numbered };
  }
  const own = pull?.mergedAs ?? branch.head;
  const isOnMain = await holds(repo, line.main, own, ask);
  const copy = isOnMain === false ? await copyOn(repo, line.main, own, ask) : undefined;
  const sha = isOnMain === true ? own : copy;
  if (sha === undefined) {
    if (pull !== undefined && pull.mergedAs === undefined) {
      return { stage: "closed", over: true, ...numbered };
    }
    return isOnMain === undefined && pull === undefined
      ? { stage: "unpushed", over: false }
      : { stage: "pushed", over: false, ...numbered };
  }
  if (line.release === undefined) {
    return { stage: "merged", over: true, ...numbered };
  }
  return (await holds(repo, line.release, sha, ask)) === true
    ? { stage: "released", over: true, ...numbered }
    : { stage: "merged", over: false, ...numbered };
}

// agent-default (not a user rule): 2026-12-26 — a branch is asked about again after a twentieth of the time since its
// agent last reported it, but no sooner than two minutes and no later than an hour: about 3 requests each time, of
// GitHub's 5000 an hour.
const LOOK_AGAIN = { share: 1 / 20, soonest: 2 * 60_000, latest: 60 * 60_000 };

export function lookAgainAt(reportedAt: number, checkedAt: number): number {
  const wait = (checkedAt - reportedAt) * LOOK_AGAIN.share;
  return checkedAt + Math.min(Math.max(wait, LOOK_AGAIN.soonest), LOOK_AGAIN.latest);
}

type LandingRow = {
  agent_id: string;
  repo: string;
  branch: string;
  head: string;
  pushed: number;
  stage: string | null;
  pull: number | null;
  over: number;
  reported_at: number;
  checked_at: number | null;
};

const STAGES: ReadonlySet<string> = new Set([
  "unpushed",
  "pushed",
  "open",
  "closed",
  "merged",
  "released",
] satisfies Array<Stage>);

const isStage = (value: string | null): value is Stage => value !== null && STAGES.has(value);
const UNPUSHED: Stage = "unpushed";

/** The branches agents committed to, and how far GitHub last said each has got. */
export class LandingBook {
  readonly #sql: Sql;
  readonly #ask: () => AskGitHub | undefined;
  readonly #isArchived: (agentId: string) => boolean;

  /** `ask` gives nothing while the owner has no GitHub login. An archived agent's branches are left as they are. */
  constructor(
    sql: Sql,
    ask: () => AskGitHub | undefined,
    isArchived: (agentId: string) => boolean,
  ) {
    this.#sql = sql;
    this.#ask = ask;
    this.#isArchived = isArchived;
    sql.exec(`CREATE TABLE IF NOT EXISTS landings (
      agent_id TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL, head TEXT NOT NULL,
      pushed INTEGER NOT NULL, stage TEXT, pull INTEGER, over INTEGER NOT NULL DEFAULT 0,
      reported_at INTEGER NOT NULL, checked_at INTEGER,
      PRIMARY KEY (agent_id, repo, branch))`);
  }

  /**
   * Takes what an agent's sandbox says its branches are now. A branch it no longer names stays as it was if GitHub
   * had its commit, and is forgotten if the commit was only ever in the sandbox. A commit that was pushed stays
   * pushed: the sandbox forgets where GitHub had it when the branch is deleted there after a merge. One the
   * sandbox knows no copy of counts as not pushed until GitHub says it has it.
   */
  report(agentId: string, heads: ReadonlyArray<BranchHead>, now: number): void {
    const named = new Set(heads.map(({ repo, branch }) => `${repo} ${branch}`));
    for (const row of this.#rows(agentId)) {
      if (row.pushed === 0 && !named.has(`${row.repo} ${row.branch}`)) {
        this.#sql.exec(
          "DELETE FROM landings WHERE agent_id = ? AND repo = ? AND branch = ?",
          agentId,
          row.repo,
          row.branch,
        );
      }
    }
    for (const { repo, branch, head, pushed } of heads) {
      this.#sql.exec(
        `INSERT INTO landings (agent_id, repo, branch, head, pushed, stage, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent_id, repo, branch) DO UPDATE SET
           head = excluded.head, pushed = excluded.pushed, reported_at = excluded.reported_at,
           stage = excluded.stage, pull = NULL, over = 0, checked_at = NULL
         WHERE head <> excluded.head OR pushed < excluded.pushed`,
        agentId,
        repo,
        branch,
        head,
        pushed ? 1 : 0,
        pushed ? null : UNPUSHED,
        now,
      );
    }
  }

  /** What is known of each agent's branches, by agent. */
  all(): Map<string, Array<Landing>> {
    const found = new Map<string, Array<Landing>>();
    for (const row of this.#rows()) {
      if (isStage(row.stage)) {
        const landing: Landing = {
          repo: row.repo,
          branch: row.branch,
          stage: row.stage,
          over: row.over === 1,
          ...(row.pull !== null && { pull: row.pull }),
        };
        found.set(row.agent_id, [...(found.get(row.agent_id) ?? []), landing]);
      }
    }
    return found;
  }

  /** When the next branch is due to be asked about; undefined when none is, or there is no GitHub login to ask with. */
  nextLookAt(): number | undefined {
    const due = this.#ask() === undefined ? [] : this.#open().map(dueAt);
    return due.length === 0 ? undefined : Math.min(...due);
  }

  /** Asks GitHub about every branch that is due. One that GitHub can't speak of now is asked about again later. */
  async look(now: number): Promise<void> {
    const ask = this.#ask();
    if (ask === undefined) {
      return;
    }
    const lines = new Map<string, Promise<FinishLine>>();
    for (const row of this.#open().filter((one) => dueAt(one) <= now)) {
      const line = lines.get(row.repo) ?? finishLineOf(row.repo, ask);
      lines.set(row.repo, line);
      const head = { repo: row.repo, branch: row.branch, head: row.head, pushed: row.pushed === 1 };
      const at = [row.agent_id, row.repo, row.branch, row.head];
      try {
        const found = await findLanding(head, await line, ask);
        this.#sql.exec(
          `UPDATE landings SET checked_at = ?, stage = ?, pull = ?, over = ?, pushed = ?
           WHERE agent_id = ? AND repo = ? AND branch = ? AND head = ?`,
          now,
          found.stage,
          found.pull ?? null,
          found.over ? 1 : 0,
          row.pushed === 1 || found.stage !== UNPUSHED ? 1 : 0,
          ...at,
        );
      } catch {
        this.#sql.exec(
          "UPDATE landings SET checked_at = ? WHERE agent_id = ? AND repo = ? AND branch = ? AND head = ?",
          now,
          ...at,
        );
      }
    }
  }

  /** The branches GitHub may yet say something new about. */
  #open(): Array<LandingRow> {
    return this.#rows().filter((row) => row.over === 0 && !this.#isArchived(row.agent_id));
  }

  #rows(agentId?: string): Array<LandingRow> {
    return this.#sql
      .exec<LandingRow>(
        "SELECT * FROM landings WHERE (? IS NULL OR agent_id = ?) ORDER BY reported_at, repo, branch",
        agentId ?? null,
        agentId ?? null,
      )
      .toArray();
  }
}

function dueAt(row: LandingRow): number {
  return row.checked_at === null ? row.reported_at : lookAgainAt(row.reported_at, row.checked_at);
}

/**
 * The job that asks GitHub again. A Durable Object's capabilities share one set of job ids, so each id names its
 * capability.
 */
export const LOOK = "landings:look";
/** What the job was called in the release that brought it, which is the id of GitHub watches' own job. */
const FORMER_LOOK = "look";
// agent-default (not a user rule): 2026-12-26 — how long one round of questions to GitHub may take before it counts as hung.
const HUNG_S = 10 * 60;

type Jobs = {
  push(job: {
    id: string;
    fn: string;
    time: number;
    singleflight: boolean;
    hungTimeoutSeconds: number;
  }): Promise<object>;
  /** Only a job of the capability that asks is cancelled. */
  cancel(id: string): Promise<boolean>;
};

/** Plans the next look for `next`, in place of one planned before; none when nothing is due. */
export async function planLook(jobs: Jobs, next: number | undefined, now: number): Promise<void> {
  await jobs.cancel(FORMER_LOOK);
  if (next !== undefined) {
    await jobs.push({
      id: LOOK,
      fn: LOOK,
      time: Math.max(next, now),
      singleflight: true,
      hungTimeoutSeconds: HUNG_S,
    });
  }
}
