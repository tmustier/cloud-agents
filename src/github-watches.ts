import { watchFilter } from "./sql";
import type { Sql } from "./sql";
import { deliverToAll } from "./watch-delivery";
import type { JsonObject } from "@earendil-works/pi-durable";
import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import { generateBearerToken } from "./auth";
import {
  NO_CHECKS_MS,
  WEBHOOK_EVENTS,
  checksNews,
  noChecksNews,
  readGitHubDelivery,
  silentApps,
  watchMessage,
  watchSubjectUrl,
} from "./github-watch";
import type {
  Check,
  ChecksNews,
  GitHubNews,
  PullClosure,
  Suite,
  WatchSubject,
  WatchTarget,
} from "./github-watch";
import { formatError, isJsonObject } from "./parse";

// agent-default (not a user rule): 2026-12-23 — GitGuardian took 6 s longer than Actions; a delivery has 30 s in all.
const SETTLE_MS = 15_000;
// agent-default (not a user rule): 2026-12-23 — about 7 requests per watch each time, of GitHub's 5000 an hour.
const LOOK_MS = 10 * 60_000;
const LOOK = "look";
const NONE_YET = `No checks yet; if none starts within about ${NO_CHECKS_MS / 60_000} minutes, you will be told and the watch ends`;

type WatchBase = {
  readonly agentId: string;
  readonly url: string;
  readonly createdAt: number;
};

export type Watch = WatchBase & WatchSubject;

type Registration = Watch & { current: () => boolean };

function keyOf({ agentId, url }: Watch) {
  return JSON.stringify([agentId, url]);
}

type News = { text: string; key: string; final: boolean };

type WatchRow = {
  agent_id: string;
  repo: string;
  kind: string | null;
  number: number | null;
  sha: string | null;
  url: string;
  created_at: number;
};

/**
 * Control's part of watching GitHub: who watches what, and the webhook of each watched repository. GitHub doesn't
 * repeat a delivery that failed, so it also looks for itself from time to time.
 */
// agent-default (not a user rule): 2027-01-01 — concurrent GitHub watch polls while staying within rate limits.
async function runWatchPool<T>(
  items: ReadonlyArray<T>,
  run: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        await run(item);
      }
    }),
  );
}

export class GitHubWatches extends LifecycleCapability {
  readonly #changed: ((id: string) => void) | undefined;
  readonly #sql: Sql;
  readonly #token: (repo?: string) => string | undefined;
  /** Where GitHub sends deliveries. */
  readonly #address: () => string;
  readonly #closed: (repo: string, number: number, closure: PullClosure) => Promise<void>;
  readonly #hear: (agentId: string, id: string, text: string) => Promise<void>;
  readonly #active = new Map<string, symbol>();
  readonly #turns = new Map<string, Promise<void>>();

  constructor(
    sql: Sql,
    token: (repo?: string) => string | undefined,
    address: () => string,
    closed: (repo: string, number: number, closure: PullClosure) => Promise<void>,
    hear: (agentId: string, id: string, text: string) => Promise<void>,
    changed?: (id: string) => void,
  ) {
    super("github-watches");
    this.#changed = changed;
    this.#sql = sql;
    this.#token = token;
    this.#address = address;
    this.#closed = closed;
    this.#hear = hear;
    sql.exec(`CREATE TABLE IF NOT EXISTS github_hooks (
      repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL, secret TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS github_watches (
      agent_id TEXT NOT NULL, url TEXT NOT NULL, repo TEXT NOT NULL, kind TEXT, number INTEGER, sha TEXT,
      created_at INTEGER NOT NULL, PRIMARY KEY (agent_id, url))`);
    const columns = sql
      .exec<{ name: string }>("PRAGMA table_info(github_watches)")
      .toArray()
      .map(({ name }) => name);
    if (!columns.includes("kind")) {
      sql.exec("ALTER TABLE github_watches ADD COLUMN kind TEXT");
    }
    sql.exec(`CREATE TABLE IF NOT EXISTS github_heard (
      agent_id TEXT NOT NULL, url TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (agent_id, url, key))`);
  }

  override async onStart(): Promise<void> {
    await this.#planLook();
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    const watches = this.#all().map((watch) => this.#capture(watch));
    await runWatchPool([...new Set(watches.map((watch) => watch.repo))], (repo) =>
      this.#attempt(repo, () =>
        this.#inTurn(repo, async () => {
          if (this.#all().some((watch) => watch.repo === repo)) {
            await this.#ensureHook(repo);
          }
        }),
      ),
    );
    await runWatchPool(watches, (watch) => this.#attempt(watch.url, () => this.#look(watch)));
    await runWatchPool(this.#unusedHookRepos(), (repo) =>
      this.#attempt(repo, () => this.#inTurn(repo, () => this.#dropUnusedHook(repo))),
    );
    return this.#hasWork() ? { rescheduleAt: Date.now() + LOOK_MS } : undefined;
  }

  /** Starts a watch and says how things stand now. */
  async add(agentId: string, target: WatchTarget): Promise<string> {
    if ("ref" in target) {
      const commit = await this.#get(
        `/repos/${target.repo}/commits/${encodeURIComponent(target.ref)}`,
      );
      const sha = String(commit["sha"]);
      const subject: WatchSubject = { kind: "commit", repo: target.repo, sha };
      const url = watchSubjectUrl(subject);
      const watch = await this.#insert({
        ...subject,
        agentId,
        url,
        createdAt: Date.now(),
      });
      const now = await this.#checks(target.repo, sha);
      const news = await this.#settled(target.repo, sha, now);
      if (news?.isOver === true) {
        await this.#end(watch);
        return `Not watching ${url}, as its checks have already finished. ${news.text}.`;
      }
      this.#keep(watch, news);
      const standing =
        news?.text ??
        (now.count === 0
          ? `${now.skipped ? `${now.skipped} skipped. ` : ""}${NONE_YET}`
          : undefined);
      return `Watching the checks of ${url}. You will be woken if one fails and once all of them have finished.${standing === undefined ? "" : ` ${standing}.`}`;
    }
    const { repo, number } = target;
    const issue = await this.#get(`/repos/${repo}/issues/${number}`);
    const isPull = isJsonObject(issue["pull_request"]);
    const subject: WatchSubject = isPull
      ? { kind: "pull", repo, number }
      : { kind: "issue", repo, number };
    const url = watchSubjectUrl(subject);
    if (issue["state"] !== "open") {
      return `Not watching ${url}, as it is already closed.`;
    }
    const watch = await this.#insert({ ...subject, agentId, url, createdAt: Date.now() });
    if (!isPull) {
      return `Watching ${url}. You will be woken by comments and when it is closed.`;
    }
    const { news, count } = await this.#checks(repo, headOf(await this.#pull(repo, number)));
    this.#keep(watch, news);
    const now = news?.text ?? (count === 0 ? "No checks yet" : "Checks are running");
    return `Watching ${url}. You will be woken when a check fails and when all have finished, by reviews and comments, and when it is merged or closed. ${now}.`;
  }

  /** The addresses each agent watches. */
  addresses(agents?: ReadonlyArray<string>): Map<string, Array<string>> {
    const found = new Map<string, Array<string>>();
    for (const { agentId, url } of this.#all(agents)) {
      found.set(agentId, [...(found.get(agentId) ?? []), url]);
    }
    return found;
  }

  list(agentId: string): Array<Watch> {
    return this.#all(agentId);
  }

  /** Ends the agent's watch of `url`, or all of them. */
  async remove(agentId: string, url?: string): Promise<Array<Watch>> {
    const ended = this.list(agentId).filter((watch) => url === undefined || watch.url === url);
    for (const watch of ended) {
      this.#active.delete(keyOf(watch));
      for (const table of ["github_watches", "github_heard"]) {
        this.#sql.exec(`DELETE FROM ${table} WHERE agent_id = ? AND url = ?`, agentId, watch.url);
      }
    }
    if (ended.length > 0) {
      this.#changed?.(agentId);
    }
    for (const repo of new Set(ended.map((watch) => watch.repo))) {
      await this.#attempt(repo, () => this.#inTurn(repo, () => this.#dropUnusedHook(repo)));
    }
    if (this.#unusedHookRepos().length > 0) {
      await this.#planLook();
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

  /** Tells the agents a delivery is news for. */
  async tell(repo: string, news: GitHubNews): Promise<void> {
    const watches = this.#all().flatMap((watch) =>
      watch.repo === repo ? [this.#capture(watch)] : [],
    );
    if (news.kind === "checks") {
      await this.#tellChecks(repo, news.sha, await this.#watchingCommit(watches, news.sha));
      return;
    }
    if (news.closure !== undefined) {
      await this.#closed(repo, news.number, news.closure);
    }
    await deliverToAll(
      watches.filter((watch) => watch.kind !== "commit" && watch.number === news.number),
      (watch) => this.#tell(watch, news),
    );
  }

  /** A pull request is concerned by the checks of its newest commit. Deliveries name none from forks. */
  async #watchingCommit(
    watches: ReadonlyArray<Registration>,
    sha: string,
  ): Promise<Array<Registration>> {
    const uniquePulls = new Map<number, string>();
    for (const watch of watches) {
      if (watch.kind === "pull" && !uniquePulls.has(watch.number)) {
        uniquePulls.set(watch.number, watch.repo);
      }
    }
    const heads = new Map(
      await Promise.all(
        [...uniquePulls.entries()].map(async ([number, repo]): Promise<[number, string]> => [
          number,
          headOf(await this.#pull(repo, number)),
        ]),
      ),
    );
    return watches.filter(
      (watch) =>
        (watch.kind === "commit" && watch.sha === sha) ||
        (watch.kind === "pull" && heads.get(watch.number) === sha),
    );
  }

  /** Tells an agent what its deliveries should have, had they all arrived. */
  async #look(watch: Registration): Promise<void> {
    if (watch.kind === "commit") {
      await this.#tellChecks(watch.repo, watch.sha, [watch]);
      return;
    }
    const { repo, number } = watch;
    const isPull = watch.kind === "pull";
    // GitHub's times are in whole seconds.
    const from = Math.floor(watch.createdAt / 1000) * 1000;
    const since = `since=${new Date(from).toISOString()}`;
    const [thread, issueComments, reviews, reviewComments] = await Promise.all([
      isPull ? this.#pull(repo, number) : this.#get(`/repos/${repo}/issues/${number}`),
      this.#list(`/repos/${repo}/issues/${number}/comments?${since}`),
      isPull ? this.#list(`/repos/${repo}/pulls/${number}/reviews?`) : Promise.resolve([]),
      isPull ? this.#list(`/repos/${repo}/pulls/${number}/comments?${since}`) : Promise.resolve([]),
    ]);
    const found = issueComments
      .filter((comment) => isSince(comment["created_at"], from))
      .map((comment) =>
        readGitHubDelivery("issue_comment", { action: "created", issue: thread, comment }),
      );
    if (isPull) {
      found.push(
        ...reviews
          .filter((review) => isSince(review["submitted_at"], from))
          .map((review) =>
            readGitHubDelivery("pull_request_review", {
              action: "submitted",
              pull_request: thread,
              review: { ...review, state: String(review["state"]).toLowerCase() },
            }),
          ),
        ...reviewComments
          .filter((comment) => isSince(comment["created_at"], from))
          .map((comment) =>
            readGitHubDelivery("pull_request_review_comment", {
              action: "created",
              pull_request: thread,
              comment,
            }),
          ),
      );
    }
    if (thread["state"] === "closed") {
      found.push(
        isPull
          ? readGitHubDelivery("pull_request", { action: "closed", pull_request: thread })
          : readGitHubDelivery("issues", { action: "closed", issue: thread }),
      );
    }
    for (const news of found) {
      if (news?.kind === "message") {
        if (news.closure !== undefined) {
          await this.#closed(repo, news.number, news.closure);
        }
        await this.#tell(watch, news);
      }
    }
    if (isPull && thread["state"] === "open") {
      await this.#tellChecks(repo, headOf(thread), [watch]);
    }
  }

  async #tellChecks(
    repo: string,
    sha: string,
    watches: ReadonlyArray<Registration>,
  ): Promise<void> {
    if (watches.length === 0) {
      return;
    }
    const now = await this.#checks(repo, sha);
    if (now.count === 0) {
      await this.#tellNone(sha, now.suites, watches, now.skipped);
      return;
    }
    const { news } = now;
    if (news === undefined || watches.every((watch) => this.#hasHeard(watch, news.key))) {
      return;
    }
    const settled = await this.#settled(repo, sha, now);
    if (settled === undefined) {
      return;
    }
    await deliverToAll(watches, (watch) =>
      this.#tell(watch, { ...settled, final: settled.isOver && watch.kind === "commit" }),
    );
  }

  /** Ends the watches of a commit that nothing checks. */
  async #tellNone(
    sha: string,
    suites: ReadonlyArray<Suite>,
    watches: ReadonlyArray<Registration>,
    skipped: number,
  ): Promise<void> {
    await deliverToAll(
      watches.filter((one) => one.kind === "commit"),
      async (watch) => {
        const news = noChecksNews(sha, suites, Date.now() - watch.createdAt, skipped);
        if (news !== undefined) {
          await this.#tell(watch, { ...news, final: true });
        }
      },
    );
  }

  async #tell(watch: Registration, { text, key, final }: News): Promise<void> {
    const { agentId, url } = watch;
    if (!watch.current() || this.#hasHeard(watch, key)) {
      return;
    }
    await this.#hear(agentId, `github:${url}:${key}`, watchMessage(url, text, final));
    if (final) {
      await this.#end(watch);
    } else {
      this.#keep(watch, { key });
    }
  }

  async #end(watch: Registration): Promise<void> {
    if (watch.current()) {
      await this.remove(watch.agentId, watch.url);
    }
  }

  #hasHeard({ agentId, url }: Watch, key: string): boolean {
    return (
      this.#sql
        .exec(
          "SELECT 1 FROM github_heard WHERE agent_id = ? AND url = ? AND key = ?",
          agentId,
          url,
          key,
        )
        .toArray().length > 0
    );
  }

  /** Remembers that the agent knows this. */
  #keep({ agentId, url, current }: Registration, news: { key: string } | undefined): void {
    if (news !== undefined && current()) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO github_heard (agent_id, url, key) VALUES (?, ?, ?)",
        agentId,
        url,
        news.key,
      );
    }
  }

  #all(agents?: string | ReadonlyArray<string>): Array<Watch> {
    const { where, values } = watchFilter(agents);
    return this.#sql
      .exec<WatchRow>(`SELECT * FROM github_watches ${where} ORDER BY created_at`, ...values)
      .toArray()
      .map(watchOf);
  }

  /** Plans the next look, unless there is one or nothing to look at. */
  async #planLook(): Promise<void> {
    const jobs = this.lifecycleServices?.jobs;
    if (jobs !== undefined && jobs.get(LOOK) === undefined && this.#hasWork()) {
      await jobs.push({
        id: LOOK,
        fn: LOOK,
        time: Date.now() + LOOK_MS,
        singleflight: true,
        hungTimeoutSeconds: LOOK_MS / 1000,
      });
    }
  }

  #hasWork(): boolean {
    return this.#all().length > 0 || this.#unusedHookRepos().length > 0;
  }

  #unusedHookRepos(): Array<string> {
    return this.#sql
      .exec<{ repo: string }>(
        `SELECT h.repo FROM github_hooks h
         WHERE NOT EXISTS (SELECT 1 FROM github_watches w WHERE w.repo = h.repo)`,
      )
      .toArray()
      .map(({ repo }) => repo);
  }

  /** One failure doesn't keep the rest from being looked at; the next look tries again. */
  async #attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "github_look_failed", what, error: formatError(error) }));
    }
  }

  /** One app can finish before another has reported that it started. */
  async #settled(
    repo: string,
    sha: string,
    now: { news: ChecksNews | undefined; isSilent: boolean },
  ): Promise<ChecksNews | undefined> {
    if (now.news?.isOver !== true || !now.isSilent) {
      return now.news;
    }
    await scheduler.wait(SETTLE_MS);
    return (await this.#checks(repo, sha)).news;
  }

  async #checks(
    repo: string,
    sha: string,
  ): Promise<{
    news: ChecksNews | undefined;
    count: number;
    skipped: number;
    isSilent: boolean;
    suites: Array<Suite>;
  }> {
    const commit = `/repos/${repo}/commits/${sha}`;
    const suites = (await this.#list(`${commit}/check-suites?`, "check_suites")).map(suiteOf);
    // Of both, the newest of every name.
    const runs = await this.#list(`${commit}/check-runs?`, "check_runs");
    const statuses = await this.#list(`${commit}/status?`, "statuses");
    const checks = [
      ...runs.map(({ id, name, status, conclusion }) =>
        checkOf(id, name, status === "completed" ? conclusion : undefined),
      ),
      ...statuses.map(({ id, context, state }) =>
        checkOf(id, context, state === "pending" ? undefined : state),
      ),
    ];
    const silent = silentApps(suites);
    const skipped = checks.filter(({ conclusion }) => conclusion === "skipped").length;
    return {
      news: checksNews(sha, checks, silent),
      count: checks.length - skipped,
      skipped,
      isSilent: silent.length > 0,
      suites,
    };
  }

  #pull(repo: string, number: number): Promise<JsonObject> {
    return this.#get(`/repos/${repo}/pulls/${number}`);
  }

  /** Every page of a list, which some answers have under a key. */
  async #list(path: string, key?: string): Promise<Array<JsonObject>> {
    const all: Array<JsonObject> = [];
    for (let page = 1; ; page++) {
      const response = await this.#read(`${path}&per_page=100&page=${page}`);
      const answer: unknown = await response.json();
      const items = key !== undefined && isJsonObject(answer) ? answer[key] : answer;
      const found = Array.isArray(items) ? items.filter(isJsonObject) : [];
      all.push(...found);
      if (found.length < 100) {
        return all;
      }
    }
  }

  #capture(watch: Watch): Registration {
    const key = keyOf(watch);
    const token = this.#active.get(key) ?? Symbol();
    this.#active.set(key, token);
    return { ...watch, current: () => this.#active.get(key) === token };
  }

  async #insert(watch: Watch): Promise<Registration> {
    const registered = await this.#inTurn(watch.repo, async () => {
      await this.#ensureHook(watch.repo);
      this.#sql.exec(
        "INSERT OR IGNORE INTO github_watches (agent_id, url, repo, kind, number, sha, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        watch.agentId,
        watch.url,
        watch.repo,
        watch.kind,
        watch.kind === "commit" ? null : watch.number,
        watch.kind === "commit" ? watch.sha : null,
        watch.createdAt,
      );
      this.#changed?.(watch.agentId);
      return this.#capture(watch);
    });
    await this.#planLook();
    return registered;
  }

  async #ensureHook(repo: string): Promise<void> {
    const known = this.#hookOf(repo);
    if (known !== undefined) {
      const found = await this.#send("GET", `/repos/${repo}/hooks/${known}`);
      if (found.ok) {
        await this.#updateHook(repo, known, await found.json());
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

  /** An older version of this may have asked for fewer events. */
  async #updateHook(repo: string, id: number, hook: unknown): Promise<void> {
    const events = isJsonObject(hook) && Array.isArray(hook["events"]) ? hook["events"] : [];
    if (WEBHOOK_EVENTS.every((event) => events.includes(event))) {
      return;
    }
    const changed = await this.#send("PATCH", `/repos/${repo}/hooks/${id}`, {
      events: WEBHOOK_EVENTS,
    });
    if (!changed.ok) {
      throw new Error(`GitHub answered ${changed.status} to changing the webhook of ${repo}`);
    }
  }

  async #dropUnusedHook(repo: string): Promise<void> {
    const hookId = this.#hookOf(repo);
    const watches = this.#sql
      .exec("SELECT 1 FROM github_watches WHERE repo = ? LIMIT 1", repo)
      .toArray();
    if (hookId === undefined || watches.length > 0) {
      return;
    }
    const gone = await this.#send("DELETE", `/repos/${repo}/hooks/${hookId}`);
    // Otherwise it stays known, and the periodic look retries dropping it.
    if (gone.ok || gone.status === 404) {
      this.#sql.exec("DELETE FROM github_hooks WHERE repo = ? AND hook_id = ?", repo, hookId);
    }
  }

  #hookOf(repo: string): number | undefined {
    return this.#sql
      .exec<{ hook_id: number }>("SELECT hook_id FROM github_hooks WHERE repo = ?", repo)
      .toArray()[0]?.hook_id;
  }

  #inTurn<T>(repo: string, change: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(repo) ?? Promise.resolve()).then(change);
    this.#turns.set(
      repo,
      turn.then(
        () => {},
        () => {},
      ),
    );
    return turn;
  }

  async #get(path: string): Promise<JsonObject> {
    const body: unknown = await (await this.#read(path)).json();
    if (!isJsonObject(body)) {
      throw new Error("GitHub gave an unexpected answer");
    }
    return body;
  }

  async #read(path: string): Promise<Response> {
    const response = await this.#send("GET", path);
    if (!response.ok) {
      throw new Error(
        response.status === 404 || response.status === 422
          ? `GitHub has no ${path.replace(/^\/repos\//, "")} that your owner can see`
          : `GitHub answered ${response.status}`,
      );
    }
    return response;
  }

  async #send(method: string, path: string, body?: JsonObject): Promise<Response> {
    const repo = /^\/repos\/([^/]+\/[^/]+)(?:\/|$)/.exec(path)?.[1];
    const token = this.#token(repo);
    if (token === undefined) {
      throw new Error("Your owner hasn't connected GitHub.");
    }
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "cloud-agents",
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    if (
      (response.status === 403 || response.status === 429) &&
      response.headers.get("x-ratelimit-remaining") === "0"
    ) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      const when =
        reset > 0 && Number.isFinite(new Date(reset).getTime())
          ? ` It resets at ${new Date(reset).toISOString()}.`
          : "";
      const meter = response.headers.get("x-ratelimit-resource") ?? "API";
      throw new Error(
        `GitHub answered ${response.status}: the shared ${meter} request allowance is used up.${when}`,
      );
    }
    return response;
  }
}

function watchOf(row: WatchRow): Watch {
  const base: WatchBase = {
    agentId: row.agent_id,
    url: row.url,
    createdAt: row.created_at,
  };
  if (row.kind === "commit" || (row.kind === null && row.sha !== null)) {
    return { ...base, kind: "commit", repo: row.repo, sha: row.sha ?? "" };
  }
  const kind =
    row.kind === "pull" || (row.kind === null && legacyIsPullUrl(row.url)) ? "pull" : "issue";
  return { ...base, kind, repo: row.repo, number: row.number ?? 0 };
}

function checkOf(id: unknown, name: unknown, conclusion: unknown): Check {
  const check: Check = { id: Number(id), name: String(name) };
  if (conclusion !== undefined) {
    check.conclusion = String(conclusion);
  }
  return check;
}

function headOf(pull: JsonObject): string {
  return isJsonObject(pull["head"]) ? String(pull["head"]["sha"]) : "";
}

/** Used only to lazily migrate legacy rows written before the explicit `kind` column existed. */
function legacyIsPullUrl(url: string): boolean {
  return /\/pull\/\d+$/.test(url);
}

/** False for a review that has no time yet: one still being written. */
function isSince(time: unknown, from: number): boolean {
  return typeof time === "string" && Date.parse(time) >= from;
}

function suiteOf({ app, status, latest_check_runs_count: runs }: JsonObject): Suite {
  const { name, slug } = isJsonObject(app) ? app : {};
  return {
    app: typeof name === "string" ? name : "an unnamed app",
    slug: String(slug),
    isOver: status === "completed",
    runs: Number(runs),
  };
}
