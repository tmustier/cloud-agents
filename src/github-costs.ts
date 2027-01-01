import type { JsonObject } from "@earendil-works/pi-durable";
import { splitBy } from "./cloudflare-costs";
import type { BuildMinutes } from "./cloudflare-costs";
import { formatError, isJsonObject, parseJsonObject } from "./parse";
import type { AskGitHub } from "./project";
import type { Push } from "./pushes";
import type { Sql } from "./sql";

/** What GitHub charged for one of its products on a day (UTC). */
export type GitHubRow = {
  day: string;
  /** As GitHub names it, such as `Actions`. */
  product: string;
  /** The owner's agent whose push started it. */
  agentId?: string;
  /** Whose it was, `owner/name`, as far as GitHub says. */
  repo?: string;
  /** After what the plan includes. */
  cost: number;
  /** Of Actions, included ones too. */
  minutes?: number;
  /** What those minutes come to at list price, which the plan's allowance is counted in. */
  worth?: number;
};

/** What GitHub charges for a calendar month. */
export type GitHubBill = {
  readAt?: number;
  problem?: string;
  /** The dollars of Actions the plan includes each month, when GitHub says which plan it is. */
  included?: number;
  rows: Array<GitHubRow>;
};

const ACTIONS = "actions";
/** From GitHub's page "About billing for GitHub Actions" on 28 December 2026. */
const INCLUDED = new Map([
  ["free", 12],
  ["pro", 18],
]);

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// agent-default (not a user rule): 2026-12-28 — a check may be stamped this long before the push that started it was noted.
const SLACK_MS = MINUTE_MS;
// agent-default (not a user rule): 2026-12-28 — after this a finished commit, or one that none began on, gets no more checks, and an unfinished one is left.
const FINISHED_MS = 30 * MINUTE_MS;
const LEFT_MS = DAY_MS;
// agent-default (not a user rule): 2026-12-28 — days GitHub is asked for again, as it still adds to them.
const REREAD_DAYS = 3;
// agent-default (not a user rule): 2026-12-28 — questions put to GitHub at once.
const AT_ONCE = 6;

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** GitHub's answer; undefined when it has no such thing, or none that the token may see. */
async function answerTo(ask: AskGitHub, path: string): Promise<JsonObject | undefined> {
  const response = await ask(path);
  if (response.status === 404 || response.status === 422) {
    await response.body?.cancel();
    return undefined;
  }
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}: ${body.slice(0, 200)}`);
  }
  return parseJsonObject(body);
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const objects = (value: unknown): Array<JsonObject> =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];

type Check = { id: number; kind: "build" | "action"; run: string; start: number; end?: number };

/** Those of a commit's check runs that cost something: Cloudflare's builds, and the jobs of GitHub Actions. */
function checksIn(answer: JsonObject | undefined): Array<Check> {
  return objects(answer?.["check_runs"]).flatMap((run): Array<Check> => {
    const app = isJsonObject(run["app"]) ? run["app"]["slug"] : undefined;
    const kind =
      app === "github-actions"
        ? "action"
        : app === "cloudflare-workers-and-pages" && text(run["name"]).startsWith("Workers Builds")
          ? "build"
          : undefined;
    const start = Date.parse(text(run["started_at"]));
    const end = Date.parse(text(run["completed_at"]));
    if (kind === undefined || Number.isNaN(start)) {
      return [];
    }
    return [
      {
        id: number(run["id"]),
        kind,
        run: /\/actions\/runs\/(\d+)/.exec(text(run["details_url"]))?.[1] ?? "",
        start,
        ...(!Number.isNaN(end) && { end }),
      },
    ];
  });
}

type ReadRow = {
  read_at: number | null;
  good_at: number | null;
  problem: string | null;
  plan: string | null;
};

const NOT_READ: ReadRow = { read_at: null, good_at: null, problem: null, plan: null };

/** Control's record of what agents pushed to GitHub, the checks that ran on it, and what GitHub charged. */
export class GitHubLedger {
  readonly #sql: Sql;
  #version = 0;
  #spent: { version: number; map: Map<string, { cost: number; minutes: number }> } | undefined;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS github_pushes (
      repo TEXT NOT NULL, sha TEXT NOT NULL, at INTEGER NOT NULL, agent_id TEXT NOT NULL, settled INTEGER NOT NULL,
      PRIMARY KEY (repo, sha, at, agent_id)) WITHOUT ROWID`);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS github_pushes_open ON github_pushes (at) WHERE settled = 0",
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS github_checks (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, repo TEXT NOT NULL, day TEXT NOT NULL, agent_id TEXT NOT NULL,
      minutes REAL NOT NULL)`);
    sql.exec("CREATE INDEX IF NOT EXISTS github_checks_kind_day ON github_checks (kind, day)");
    sql.exec(`CREATE TABLE IF NOT EXISTS github_usage (
      day TEXT NOT NULL, product TEXT NOT NULL, sku TEXT NOT NULL, repo TEXT NOT NULL, unit TEXT NOT NULL,
      quantity REAL NOT NULL, worth REAL NOT NULL, cost REAL NOT NULL, PRIMARY KEY (day, product, sku, repo, unit)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS github_reads (
      part TEXT PRIMARY KEY, read_at INTEGER, good_at INTEGER, problem TEXT, plan TEXT)`);
  }

  /** Monotonic counter bumped whenever checks or usage change, for memoizing derived totals. */
  get version(): number {
    return this.#version;
  }

  #bump(): void {
    this.#version += 1;
    this.#spent = undefined;
  }

  notePushes(agentId: string, pushes: ReadonlyArray<Push>, now: number): void {
    for (const { repo, sha } of pushes) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO github_pushes (repo, sha, at, agent_id, settled) VALUES (?, ?, ?, ?, 0)",
        repo,
        sha,
        now,
        agentId,
      );
    }
  }

  /** When the first push was noted. */
  pushesSince(): number | undefined {
    return (
      this.#sql
        .exec<{ first: number | null }>("SELECT MIN(at) AS first FROM github_pushes")
        .toArray()[0]?.first ?? undefined
    );
  }

  /** When `part` was last read, whether or not it worked. */
  readAt(part: "checks" | "usage"): number | undefined {
    return this.#read(part)?.read_at ?? undefined;
  }

  /** Why `part` could not be read the last time. */
  problemOf(part: "checks" | "usage"): string | undefined {
    return this.#read(part)?.problem ?? undefined;
  }

  /** Has GitHub's charges read again, from the start, as after a new key. */
  invalidate(): void {
    this.#sql.exec("DELETE FROM github_reads WHERE part = 'usage'");
    this.#bump();
  }

  /** Reads the checks that ran on what agents pushed, until each commit's are finished. */
  readChecks(ask: AskGitHub, now: number): Promise<void> {
    return this.#noting("checks", now, async () => {
      const open = this.#sql
        .exec<{ repo: string; sha: string; last: number }>(
          "SELECT repo, sha, MAX(at) AS last FROM github_pushes WHERE settled = 0 GROUP BY repo, sha",
        )
        .toArray();
      await inTurns(open, async ({ repo, sha, last }) => {
        const checks = checksIn(
          await answerTo(ask, `/repos/${repo}/commits/${sha}/check-runs?filter=all&per_page=100`),
        );
        const scheduled = checks.some(({ kind }) => kind === "action")
          ? scheduledIn(
              await answerTo(ask, `/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`),
            )
          : new Set<string>();
        for (const check of checks) {
          if (check.kind === "action" && scheduled.has(check.run)) {
            this.#sql.exec(
              `INSERT OR REPLACE INTO github_checks (id, kind, repo, day, agent_id, minutes)
               VALUES (?, 'schedule', ?, ?, '', 0)`,
              check.id,
              repo,
              utcDay(check.start),
            );
            this.#bump();
          } else {
            this.#keepCheck(repo, sha, check);
          }
        }
        const isDone = checks.every(({ end }) => end !== undefined);
        if (now - last > (isDone ? FINISHED_MS : LEFT_MS)) {
          this.#sql.exec(
            "UPDATE github_pushes SET settled = 1 WHERE repo = ? AND sha = ? AND at <= ?",
            repo,
            sha,
            last,
          );
        }
      });
      return undefined;
    });
  }

  /** Reads what GitHub charged since it was last read well, or since the start of last month. */
  readUsage(ask: AskGitHub, now: number): Promise<void> {
    return this.#noting("usage", now, async () => {
      const user = await answerTo(ask, "/user");
      const login = text(user?.["login"]);
      if (login === "") {
        throw new Error("GitHub didn't say whose key it is");
      }
      const good = this.#read("usage")?.good_at ?? undefined;
      const today = new Date(now);
      const from =
        good === undefined
          ? Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)
          : Date.parse(utcDay(good - REREAD_DAYS * DAY_MS));
      const days: Array<string> = [];
      for (let at = from; at <= now; at += DAY_MS) {
        days.push(utcDay(at));
      }
      await inTurns(days, async (day) => {
        const [year = "", month = "", date = ""] = day.split("-");
        const asked = `year=${Number(year)}&month=${Number(month)}&day=${Number(date)}`;
        const answer = await answerTo(ask, `/users/${login}/settings/billing/usage?${asked}`);
        if (answer === undefined) {
          throw new Error("GitHub has no billing report for this key: it needs to read Plan");
        }
        this.#keepUsage(day, objects(answer["usageItems"]));
        this.#bump();
      });
      const plan = user?.["plan"];
      return isJsonObject(plan) ? text(plan["name"]).toLowerCase() : undefined;
    });
  }

  /** What `month` (`YYYY-MM`) costs, its Actions given to the agents whose pushes started them. */
  bill(owner: string, month: string): GitHubBill {
    const mine = this.#agentsOf(owner);
    const { read_at: readAt, problem, plan } = this.#read("usage") ?? NOT_READ;
    const included = INCLUDED.get(plan ?? "");
    return {
      rows: this.#shares(month).map(({ agentId, ...row }) =>
        agentId !== undefined && mine.has(agentId) ? { ...row, agentId } : row,
      ),
      ...(readAt !== null && { readAt }),
      ...(problem !== null && { problem }),
      ...(included !== undefined && { included }),
    };
  }

  /** What each agent's pushes have cost at GitHub, by its id. */
  spentByAgent(): Map<string, { cost: number; minutes: number }> {
    if (this.#spent?.version === this.#version) {
      return new Map(this.#spent.map);
    }
    const months = this.#sql
      .exec<{ month: string }>(
        `WITH RECURSIVE m(day) AS (
           SELECT MIN(day) FROM github_usage
           UNION ALL
           SELECT (SELECT MIN(day) FROM github_usage WHERE day > substr(m.day, 1, 7) || '-31')
           FROM m WHERE m.day IS NOT NULL
         )
         SELECT substr(day, 1, 7) AS month FROM m WHERE day IS NOT NULL`,
      )
      .toArray();
    const spent = new Map<string, { cost: number; minutes: number }>();
    for (const { agentId, cost, minutes = 0 } of months.flatMap(({ month }) =>
      this.#shares(month),
    )) {
      if (agentId !== undefined) {
        const sum = spent.get(agentId) ?? { cost: 0, minutes: 0 };
        spent.set(agentId, { cost: sum.cost + cost, minutes: sum.minutes + minutes });
      }
    }
    this.#spent = { version: this.#version, map: spent };
    return new Map(spent);
  }

  /** The minutes Cloudflare built what agents pushed, in `month`. */
  builds(month: string): BuildMinutes {
    return new Map(
      Array.from(
        Map.groupBy(this.#checks("build", month), ({ day }) => day),
        ([day, ofDay]) => [day, minutesByAgent(ofDay)],
      ),
    );
  }

  #shares(month: string): Array<GitHubRow> {
    const jobs = Map.groupBy(this.#checks("action", month), ({ day, repo }) => `${day} ${repo}`);
    const used = this.#sql
      .exec<{
        day: string;
        product: string;
        repo: string;
        unit: string;
        quantity: number;
        worth: number;
        cost: number;
      }>(
        `SELECT day, product, repo, unit, SUM(quantity) AS quantity, SUM(worth) AS worth, SUM(cost) AS cost
         FROM github_usage
         WHERE day >= ? AND day <= ? GROUP BY day, product, repo, unit ORDER BY day`,
        `${month}-01`,
        `${month}-31`,
      )
      .toArray();
    return used.flatMap(({ day, product, repo, unit, quantity, worth, cost }): Array<GitHubRow> => {
      const ofRepo = repo === "" ? {} : { repo };
      if (product.toLowerCase() !== ACTIONS || !unit.toLowerCase().startsWith("minute")) {
        return [{ day, product, ...ofRepo, cost }];
      }
      if (quantity <= 0) {
        return [{ day, product, ...ofRepo, cost, worth, minutes: quantity }];
      }
      const { parts, rest } = splitBy(quantity, minutesByAgent(jobs.get(`${day} ${repo}`) ?? []));
      const rowOf = (minutes: number) => {
        const share = minutes / quantity;
        return { day, product, ...ofRepo, cost: cost * share, worth: worth * share, minutes };
      };
      return [
        ...parts.map((part) => ({ ...rowOf(part.quantity), agentId: part.agentId })),
        ...(rest > 0 ? [rowOf(rest)] : []),
      ];
    });
  }

  #checks(kind: Check["kind"], month: string) {
    return this.#sql
      .exec<{ day: string; repo: string; agent_id: string; minutes: number }>(
        "SELECT day, repo, agent_id, minutes FROM github_checks WHERE kind = ? AND day >= ? AND day <= ?",
        kind,
        `${month}-01`,
        `${month}-31`,
      )
      .toArray();
  }

  /** A check is for the last push of its commit before it began. */
  #keepCheck(repo: string, sha: string, { id, kind, start, end }: Check): void {
    if (end === undefined) {
      return;
    }
    const pushes = this.#sql
      .exec<{ at: number; agent_id: string }>(
        "SELECT at, agent_id FROM github_pushes WHERE repo = ? AND sha = ? ORDER BY at",
        repo,
        sha,
      )
      .toArray();
    const by = pushes.findLast(({ at }) => at <= start + SLACK_MS);
    if (by === undefined) {
      return;
    }
    const minutes = Math.max(0, end - start) / MINUTE_MS;
    this.#sql.exec(
      `INSERT OR REPLACE INTO github_checks (id, kind, repo, day, agent_id, minutes)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (
         SELECT 1 FROM github_checks WHERE id = ?1 AND kind = 'schedule'
       )`,
      id,
      kind,
      repo,
      utcDay(start),
      by.agent_id,
      // GitHub bills each job by the minute begun.
      kind === "action" ? Math.max(1, Math.ceil(minutes)) : minutes,
    );
    this.#bump();
  }

  #keepUsage(day: string, items: ReadonlyArray<JsonObject>): void {
    this.#sql.exec("DELETE FROM github_usage WHERE day = ?", day);
    for (const item of items) {
      this.#sql.exec(
        `INSERT INTO github_usage (day, product, sku, repo, unit, quantity, worth, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (day, product, sku, repo, unit) DO UPDATE SET
           quantity = quantity + excluded.quantity, worth = worth + excluded.worth, cost = cost + excluded.cost`,
        day,
        text(item["product"]),
        text(item["sku"]),
        text(item["repositoryName"]).toLowerCase(),
        text(item["unitType"]),
        number(item["quantity"]),
        number(item["grossAmount"]),
        number(item["netAmount"]),
      );
    }
  }

  #agentsOf(owner: string): Set<string> {
    return new Set(
      this.#sql
        .exec<{ id: string }>("SELECT id FROM agents WHERE owner = ?", owner)
        .toArray()
        .map(({ id }) => id),
    );
  }

  #read(part: string) {
    return this.#sql
      .exec<ReadRow>(
        "SELECT read_at, good_at, problem, plan FROM github_reads WHERE part = ?",
        part,
      )
      .toArray()[0];
  }

  async #noting(part: string, now: number, read: () => Promise<string | undefined>): Promise<void> {
    let problem: string | undefined;
    let plan: string | undefined;
    try {
      plan = await read();
    } catch (error) {
      problem = formatError(error).slice(0, 300);
    }
    this.#sql.exec(
      `INSERT INTO github_reads (part, read_at, good_at, problem, plan) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (part) DO UPDATE SET read_at = excluded.read_at, good_at = COALESCE(excluded.good_at, good_at),
         problem = excluded.problem, plan = COALESCE(excluded.plan, plan)`,
      part,
      now,
      problem === undefined ? now : null,
      problem ?? null,
      plan ?? null,
    );
  }
}

/** The ids of the workflow runs a timetable started, for which no push is answerable. */
function scheduledIn(answer: JsonObject | undefined): Set<string> {
  return new Set(
    objects(answer?.["workflow_runs"]).flatMap((run) =>
      run["event"] === "schedule" ? [String(run["id"])] : [],
    ),
  );
}

function minutesByAgent(
  checks: ReadonlyArray<{ agent_id: string; minutes: number }>,
): Map<string, number> {
  const minutes = new Map<string, number>();
  for (const check of checks) {
    minutes.set(check.agent_id, (minutes.get(check.agent_id) ?? 0) + check.minutes);
  }
  return minutes;
}

async function inTurns<T>(all: ReadonlyArray<T>, work: (one: T) => Promise<void>): Promise<void> {
  const left = all.values();
  let failed = false;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (const one of left) {
        if (failed) {
          return;
        }
        try {
          await work(one);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
}
