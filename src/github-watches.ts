import type { JsonObject } from "@earendil-works/pi-durable";
import { generateBearerToken } from "./auth";
import { WEBHOOK_EVENTS, checksResult, targetUrl } from "./github-watch";
import type { CheckRun, WatchTarget } from "./github-watch";
import { isJsonObject } from "./parse";

// agent-default (not a user rule): 2026-12-23 — GitGuardian took 6 s longer than Actions; a delivery has 30 s in all.
const SETTLE_MS = 15_000;

export type Watch = {
  agentId: string;
  repo: string;
  /** Of an issue or pull request; a commit has `sha`. */
  number?: number;
  sha?: string;
  url: string;
};

type WatchRow = {
  agent_id: string;
  repo: string;
  number: number | null;
  sha: string | null;
  url: string;
};

/** Control's part of watching GitHub: who watches what, and the webhook of each watched repository. */
export class GitHubWatches {
  readonly #sql: SqlStorage;
  readonly #token: () => string | undefined;
  /** Where GitHub sends deliveries. */
  readonly #address: () => string;
  /** One change of a repository's webhook at a time. */
  readonly #turns = new Map<string, Promise<void>>();

  constructor(sql: SqlStorage, token: () => string | undefined, address: () => string) {
    this.#sql = sql;
    this.#token = token;
    this.#address = address;
    sql.exec(`CREATE TABLE IF NOT EXISTS github_hooks (
      repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL, secret TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS github_watches (
      agent_id TEXT NOT NULL, url TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER, sha TEXT,
      created_at INTEGER NOT NULL, PRIMARY KEY (agent_id, url))`);
  }

  /** Starts a watch and says how things stand now. */
  async add(agentId: string, target: WatchTarget): Promise<string> {
    if ("ref" in target) {
      const commit = await this.#get(
        `/repos/${target.repo}/commits/${encodeURIComponent(target.ref)}`,
      );
      const sha = String(commit["sha"]);
      const url = targetUrl(target.repo, { sha });
      await this.#insert({ agentId, repo: target.repo, sha, url });
      const done = await this.finishedChecks(target.repo, sha);
      if (done === undefined) {
        return `Watching the checks of ${url}. You will be woken once all of them have finished.`;
      }
      await this.remove(agentId, url);
      return `Not watching ${url}, as its checks have already finished. ${done.text}.`;
    }
    const { repo, number } = target;
    const issue = await this.#get(`/repos/${repo}/issues/${number}`);
    const isPull = isJsonObject(issue["pull_request"]);
    const url = targetUrl(repo, { number, isPull });
    if (issue["state"] !== "open") {
      return `Not watching ${url}, as it is already closed.`;
    }
    await this.#insert({ agentId, repo, number, url });
    if (!isPull) {
      return `Watching ${url}. You will be woken by comments and when it is closed.`;
    }
    const head = (await this.#get(`/repos/${repo}/pulls/${number}`))["head"];
    const { runs, silent } = isJsonObject(head)
      ? await this.#checks(repo, String(head["sha"]))
      : { runs: [], silent: [] };
    const now =
      checksResult(runs, silent)?.text ??
      (runs.length === 0 ? "No checks yet" : "Checks are running");
    return `Watching ${url}. You will be woken when its checks finish, by reviews and comments, and when it is merged or closed. ${now}.`;
  }

  list(agentId: string): Array<Watch> {
    return this.#sql
      .exec<WatchRow>(
        "SELECT * FROM github_watches WHERE agent_id = ? ORDER BY created_at",
        agentId,
      )
      .toArray()
      .map(watchOf);
  }

  /** Ends the agent's watch of `url`, or all of them. */
  async remove(agentId: string, url?: string): Promise<Array<Watch>> {
    const ended = this.list(agentId).filter((watch) => url === undefined || watch.url === url);
    for (const watch of ended) {
      this.#sql.exec(
        "DELETE FROM github_watches WHERE agent_id = ? AND url = ?",
        agentId,
        watch.url,
      );
    }
    for (const repo of new Set(ended.map((watch) => watch.repo))) {
      await this.#inTurn(repo, () => this.#dropUnusedHook(repo));
    }
    return ended;
  }

  hook(hookId: number): { repo: string; secret: string } | undefined {
    return this.#sql
      .exec<{ repo: string; secret: string }>(
        "SELECT repo, secret FROM github_hooks WHERE hook_id = ?",
        hookId,
      )
      .toArray()[0];
  }

  watching(repo: string, what: { numbers: ReadonlyArray<number>; sha?: string }): Array<Watch> {
    return this.#sql
      .exec<WatchRow>("SELECT * FROM github_watches WHERE repo = ?", repo)
      .toArray()
      .map(watchOf)
      .filter(
        ({ number, sha }) =>
          (number !== undefined && what.numbers.includes(number)) ||
          (sha !== undefined && sha === what.sha),
      );
  }

  /** How a commit's checks ended, once they have. */
  async finishedChecks(repo: string, sha: string) {
    const first = await this.#checks(repo, sha);
    const done = checksResult(first.runs, first.silent);
    if (done === undefined || first.silent.length === 0) {
      return done;
    }
    // One app can finish before another has reported that it started.
    await scheduler.wait(SETTLE_MS);
    const { runs, silent } = await this.#checks(repo, sha);
    return checksResult(runs, silent);
  }

  async #checks(
    repo: string,
    sha: string,
  ): Promise<{ runs: Array<CheckRun>; silent: Array<string> }> {
    const commit = `/repos/${repo}/commits/${sha}`;
    const suites = await this.#all(`${commit}/check-suites`, "check_suites");
    // The newest run of every check.
    const runs = await this.#all(`${commit}/check-runs`, "check_runs");
    return {
      runs: runs.map(({ id, name, status, conclusion }) => ({
        id: Number(id),
        name: String(name),
        status: String(status),
        conclusion: typeof conclusion === "string" ? conclusion : null,
      })),
      silent: suites
        .filter(
          (suite) => suite["status"] !== "completed" && suite["latest_check_runs_count"] === 0,
        )
        .map(({ app }) => (isJsonObject(app) ? String(app["name"]) : "an unnamed app")),
    };
  }

  async #all(path: string, key: string): Promise<Array<JsonObject>> {
    const all: Array<JsonObject> = [];
    for (let page = 1; ; page++) {
      const answer = await this.#get(`${path}?per_page=100&page=${page}`);
      const found = Array.isArray(answer[key]) ? answer[key].filter(isJsonObject) : [];
      all.push(...found);
      if (found.length < 100) {
        return all;
      }
    }
  }

  async #insert(watch: Watch): Promise<void> {
    await this.#inTurn(watch.repo, async () => {
      await this.#ensureHook(watch.repo);
      this.#sql.exec(
        "INSERT OR IGNORE INTO github_watches (agent_id, url, repo, number, sha, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        watch.agentId,
        watch.url,
        watch.repo,
        watch.number ?? null,
        watch.sha ?? null,
        Date.now(),
      );
    });
  }

  async #ensureHook(repo: string): Promise<void> {
    const known = this.#hookOf(repo);
    if (known !== undefined) {
      const found = await this.#send("GET", `/repos/${repo}/hooks/${known}`);
      if (found.ok) {
        return;
      }
      if (found.status !== 404) {
        throw new Error(`GitHub answered ${found.status} about the webhook of ${repo}`);
      }
    }
    const secret = generateBearerToken("gh");
    const made = await this.#send("POST", `/repos/${repo}/hooks`, {
      name: "web",
      active: true,
      events: WEBHOOK_EVENTS,
      config: { url: this.#address(), content_type: "json", secret },
    });
    if (made.status === 403 || made.status === 404) {
      throw new Error(`Your owner has to be an admin of ${repo} for you to watch it.`);
    }
    if (!made.ok) {
      throw new Error(`GitHub answered ${made.status} to adding a webhook to ${repo}`);
    }
    const hook: unknown = await made.json();
    if (!isJsonObject(hook) || typeof hook["id"] !== "number") {
      throw new Error(`GitHub gave no id for the webhook of ${repo}`);
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO github_hooks (repo, hook_id, secret) VALUES (?, ?, ?)",
      repo,
      hook["id"],
      secret,
    );
  }

  async #dropUnusedHook(repo: string): Promise<void> {
    const hookId = this.#hookOf(repo);
    const { watches } = this.#sql
      .exec<{ watches: number }>(
        "SELECT COUNT(*) AS watches FROM github_watches WHERE repo = ?",
        repo,
      )
      .one();
    if (hookId === undefined || watches > 0) {
      return;
    }
    const gone = await this.#send("DELETE", `/repos/${repo}/hooks/${hookId}`);
    // Otherwise it stays known, and goes with the next watch that ends.
    if (gone.ok || gone.status === 404) {
      this.#sql.exec("DELETE FROM github_hooks WHERE repo = ?", repo);
    }
  }

  #hookOf(repo: string): number | undefined {
    return this.#sql
      .exec<{ hook_id: number }>("SELECT hook_id FROM github_hooks WHERE repo = ?", repo)
      .toArray()[0]?.hook_id;
  }

  async #inTurn(repo: string, change: () => Promise<void>): Promise<void> {
    const turn = (this.#turns.get(repo) ?? Promise.resolve()).then(change);
    const settled = turn.catch(() => {});
    this.#turns.set(repo, settled);
    await turn;
  }

  async #get(path: string): Promise<JsonObject> {
    const response = await this.#send("GET", path);
    if (!response.ok) {
      throw new Error(
        response.status === 404 || response.status === 422
          ? `GitHub has no ${path.replace(/^\/repos\//, "")} that your owner can see`
          : `GitHub answered ${response.status}`,
      );
    }
    const body: unknown = await response.json();
    if (!isJsonObject(body)) {
      throw new Error("GitHub gave an unexpected answer");
    }
    return body;
  }

  #send(method: string, path: string, body?: JsonObject): Promise<Response> {
    const token = this.#token();
    if (token === undefined) {
      throw new Error("Your owner hasn't connected GitHub.");
    }
    return fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "cloud-agents",
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
  }
}

function watchOf(row: WatchRow): Watch {
  const watch: Watch = { agentId: row.agent_id, repo: row.repo, url: row.url };
  if (row.number !== null) {
    watch.number = row.number;
  }
  if (row.sha !== null) {
    watch.sha = row.sha;
  }
  return watch;
}
