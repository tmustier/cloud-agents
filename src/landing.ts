import type { JsonObject } from "@earendil-works/pi-durable";
import type { PullClosure } from "./github-watch";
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

type Found = Pick<Landing, "stage" | "pull" | "over"> & { updatedAt?: number };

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

/** `missing` are the commits the branch lacks up to a commit, unless there are more than GitHub names at once. */
type Comparison = { holds: boolean; missing?: Array<Authored> };

/** How `branch` stands to the commit `sha`; undefined when GitHub knows no such commit. */
async function compare(
  repo: string,
  branch: string,
  sha: string,
  ask: AskGitHub,
): Promise<Comparison | undefined> {
  const response = await ask(
    `/repos/${repo}/compare/${encodeURIComponent(branch)}...${sha}?per_page=${GITHUB_PAGE}`,
  );
  if (response.status === 404) {
    // GitHub answers 404 also for a commit it has, when that shares no history with the branch.
    return (await response.text()).includes("No common ancestor") ? { holds: false } : undefined;
  }
  const answer = await objectFrom(response, `${sha} in ${repo}`);
  const { status, commits, total_commits: total } = answer;
  const listed = Array.isArray(commits) ? commits.filter(isJsonObject).map(authoredOf) : [];
  const missing = listed.filter((one) => one !== undefined);
  return {
    holds: status === "identical" || status === "behind",
    ...(missing.length === total && { missing }),
  };
}

/** The newest commit on `branch` that `missing` came in by, if each is there as a copy that changes the same. */
async function copyOn(
  repo: string,
  branch: string,
  missing: ReadonlyArray<Authored>,
  ask: AskGitHub,
): Promise<string | undefined> {
  if (missing.length === 0) {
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

type Pull = {
  updatedAt?: number;
  number: number;
  isOpen: boolean;
  head: string;
  mergedAs?: string;
};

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
    const updatedAt = Date.parse(String(one["updated_at"]));
    pulls.push({
      ...(Number.isFinite(updatedAt) && { updatedAt }),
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
  return (await compare(repo, newest.head, head, ask))?.holds === true ? newest : undefined;
}

/** Asks GitHub how far a branch has got. Throws when GitHub can't say now. */
export async function findLanding(
  branch: BranchHead,
  line: FinishLine,
  ask: AskGitHub,
): Promise<Found> {
  const { repo } = branch;
  const known = branch.pushed ? undefined : await compare(repo, line.main, branch.head, ask);
  if (!branch.pushed && known === undefined) {
    return { stage: "unpushed", over: false };
  }
  const pull = await pullOf(branch, ask);
  const numbered =
    pull === undefined
      ? {}
      : { pull: pull.number, ...(pull.updatedAt !== undefined && { updatedAt: pull.updatedAt }) };
  if (pull?.isOpen === true) {
    return { stage: "open", over: false, ...numbered };
  }
  const own = pull?.mergedAs ?? branch.head;
  const onMain =
    own === branch.head && known !== undefined ? known : await compare(repo, line.main, own, ask);
  const sha =
    onMain?.holds === true ? own : await copyOn(repo, line.main, onMain?.missing ?? [], ask);
  if (sha === undefined) {
    if (pull !== undefined && pull.mergedAs === undefined) {
      return { stage: "closed", over: true, ...numbered };
    }
    return onMain === undefined && pull === undefined
      ? { stage: "unpushed", over: false }
      : { stage: "pushed", over: false, ...numbered };
  }
  if (line.release === undefined) {
    return { stage: "merged", over: true, ...numbered };
  }
  return (await compare(repo, line.release, sha, ask))?.holds === true
    ? { stage: "released", over: true, ...numbered }
    : { stage: "merged", over: false, ...numbered };
}

// agent-default (not a user rule): 2026-12-26 — a branch is asked about again after a twentieth of the time since its
// agent last reported it, but no sooner than two minutes and no later than an hour: about 3 requests each time, of
// GitHub's 5000 an hour.
const LOOK_AGAIN = { share: 1 / 20, soonest: 2 * 60_000, latest: 60 * 60_000 };
// agent-default (not a user rule): 2026-12-27 — branches are asked about again at shared times, this far apart, so that
// many of them don't each wake Control at a time of their own.
const LOOK_EVERY_MS = 2 * 60_000;

export function lookAgainAt(reportedAt: number, checkedAt: number): number {
  const wait = (checkedAt - reportedAt) * LOOK_AGAIN.share;
  const due = checkedAt + Math.min(Math.max(wait, LOOK_AGAIN.soonest), LOOK_AGAIN.latest);
  return Math.ceil(due / LOOK_EVERY_MS) * LOOK_EVERY_MS;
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
  readonly #changed: ((id: string) => void) | undefined;
  readonly #sql: Sql;
  readonly #ask: () => AskGitHub | undefined;
  readonly #isArchived: (agentId: string) => boolean;

  /** `ask` gives nothing while the owner has no GitHub login. An archived agent's branches are left as they are. */
  constructor(
    sql: Sql,
    ask: () => AskGitHub | undefined,
    isArchived: (agentId: string) => boolean,
    changed?: (id: string) => void,
  ) {
    this.#changed = changed;
    this.#sql = sql;
    this.#ask = ask;
    this.#isArchived = isArchived;
    sql.exec(`CREATE TABLE IF NOT EXISTS landings (
      agent_id TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL, head TEXT NOT NULL,
      pushed INTEGER NOT NULL, stage TEXT, pull INTEGER, over INTEGER NOT NULL DEFAULT 0,
      reported_at INTEGER NOT NULL, checked_at INTEGER,
      PRIMARY KEY (agent_id, repo, branch))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS landing_pulls (
      repo TEXT COLLATE NOCASE NOT NULL, pull INTEGER NOT NULL, state TEXT NOT NULL,
      changed_at INTEGER NOT NULL, PRIMARY KEY (repo, pull))`);
  }

  /**
   * Takes what an agent's sandbox says its branches are now. A branch it no longer names stays as it was if GitHub
   * had its commit, and is forgotten if the commit was only ever in the sandbox. A commit that was pushed stays
   * pushed: the sandbox forgets where GitHub had it when the branch is deleted there after a merge. One the
   * sandbox knows no copy of counts as not pushed until GitHub says it has it, which is asked once for every report.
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
        this.#changed?.(agentId);
      }
    }
    for (const { repo, branch, head, pushed } of heads) {
      const written = this.#sql
        .exec(
          `INSERT INTO landings (agent_id, repo, branch, head, pushed, stage, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent_id, repo, branch) DO UPDATE SET
           head = excluded.head, pushed = excluded.pushed, reported_at = excluded.reported_at,
           stage = excluded.stage, pull = NULL, over = 0, checked_at = NULL
         WHERE head <> excluded.head OR pushed < excluded.pushed RETURNING agent_id`,
          agentId,
          repo,
          branch,
          head,
          pushed ? 1 : 0,
          pushed ? null : UNPUSHED,
          now,
        )
        .toArray();
      if (written.length > 0) {
        this.#changed?.(agentId);
      }
      this.#sql.exec(
        "UPDATE landings SET checked_at = NULL WHERE agent_id = ? AND repo = ? AND branch = ? AND pushed = 0",
        agentId,
        repo,
        branch,
      );
    }
  }

  /** What is known of each agent's branches, by agent. */
  all(agentId?: string): Map<string, Array<Landing>> {
    const found = new Map<string, Array<Landing>>();
    for (const row of this.#rows(agentId)) {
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

  /** A close invalidates an open label. Only the branch comparison can say whether it reached main or release. */
  closed(repo: string, pull: number, closure: PullClosure): boolean {
    const tracked = this.#sql
      .exec(
        "SELECT 1 FROM landings WHERE repo = ? COLLATE NOCASE AND (pull = ? OR pull IS NULL) LIMIT 1",
        repo,
        pull,
      )
      .toArray();
    if (
      tracked.length === 0 ||
      this.#recordPull(repo, pull, closure.merged ? "merged" : "closed", closure.at) !== "new"
    ) {
      return false;
    }
    const changed = this.#sql
      .exec<{ agent_id: string }>(
        `UPDATE landings SET stage = NULL, checked_at = NULL, over = 0
       WHERE repo = ? COLLATE NOCASE AND pull = ? AND stage IN ('open', 'pushed', 'closed') RETURNING agent_id`,
        repo,
        pull,
      )
      .toArray();
    for (const row of changed) {
      this.#changed?.(row.agent_id);
    }
    return changed.length > 0;
  }

  #recordPull(
    repo: string,
    pull: number,
    state: "open" | "closed" | "merged",
    at: number,
  ): "new" | "same" | "stale" {
    const previous = this.#sql
      .exec<{ state: string; changed_at: number }>(
        "SELECT state, changed_at FROM landing_pulls WHERE repo = ? AND pull = ?",
        repo,
        pull,
      )
      .toArray()[0];
    if (previous !== undefined) {
      if (previous.state === state && previous.changed_at >= at) {
        return "same";
      }
      if (
        previous.state === "merged" ||
        previous.changed_at > at ||
        (previous.changed_at === at && state === "open")
      ) {
        return "stale";
      }
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO landing_pulls (repo, pull, state, changed_at) VALUES (?, ?, ?, ?)",
      repo,
      pull,
      state,
      at,
    );
    return "new";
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
      const at = [row.agent_id, row.repo, row.branch, row.head, row.checked_at, row.stage];
      const unchanged =
        "agent_id = ? AND repo = ? AND branch = ? AND head = ? AND checked_at IS ? AND stage IS ?";
      try {
        const found = await findLanding(head, await line, ask);
        if (
          (found.stage === "open" || found.stage === "closed") &&
          found.pull !== undefined &&
          this.#recordPull(row.repo, found.pull, found.stage, found.updatedAt ?? 0) === "stale"
        ) {
          this.#sql.exec(`UPDATE landings SET checked_at = ? WHERE ${unchanged}`, now, ...at);
          continue;
        }
        this.#sql.exec(
          `UPDATE landings SET checked_at = ?, stage = ?, pull = ?, over = ?, pushed = ?
           WHERE ${unchanged}`,
          now,
          found.stage,
          found.pull ?? null,
          found.over ? 1 : 0,
          row.pushed === 1 || found.stage !== UNPUSHED ? 1 : 0,
          ...at,
        );
        if (
          row.stage !== found.stage ||
          row.pull !== (found.pull ?? null) ||
          Boolean(row.over) !== found.over
        ) {
          this.#changed?.(row.agent_id);
        }
      } catch {
        if (row.pushed === 0 && row.stage !== null) {
          this.#changed?.(row.agent_id);
        }
        this.#sql.exec(
          `UPDATE landings SET checked_at = ?, stage = CASE pushed WHEN 0 THEN NULL ELSE stage END WHERE ${unchanged}`,
          now,
          ...at,
        );
      }
    }
  }

  /** The branches GitHub may yet say something new about. One it said it lacks changes only when its agent works again. */
  #open(): Array<LandingRow> {
    return this.#sql
      .exec<LandingRow>(
        `SELECT * FROM landings WHERE over = 0 AND (pushed = 1 OR checked_at IS NULL OR stage IS NULL)
       ORDER BY reported_at, repo, branch`,
      )
      .toArray()
      .filter((row) => !this.#isArchived(row.agent_id));
  }

  #rows(agentId?: string): Array<LandingRow> {
    return this.#sql
      .exec<LandingRow>(
        `SELECT * FROM landings ${agentId === undefined ? "" : "WHERE agent_id = ?"} ORDER BY reported_at, repo, branch`,
        ...(agentId === undefined ? [] : [agentId]),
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
