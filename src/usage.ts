import type { EntryRecord, UsageState } from "@earendil-works/pi-durable";
import type { Usage } from "@earendil-works/pi-ai";
import type { Billed, CostProject } from "./bills";
import type { MissReport } from "./cache-misses";
import type { Sql } from "./sql";

export type ModelUsage = {
  /** Tokens sent that no cache held. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** In dollars, at the prices of the provider's API, which a subscription doesn't charge. */
  cost: number;
};

export type UsageByModel = { [model: string]: ModelUsage };

export type UsageRow = ModelUsage & { day: string; model: string; agentId: string };

/** `GET /usage-report?days=`: what the agents used, per day, model and agent. Days are the owner's, `YYYY-MM-DD`. */
export type UsageReport = {
  /** When recording began; what came before is in no row. */
  since: number;
  /** Every day asked for, oldest first, with today last. */
  days: Array<string>;
  rows: Array<UsageRow>;
  /** The providers that charge for it, as the owner signed in with a key and not to a subscription. */
  byKey: Array<string>;
  /** Missing from what a device kept of the release before. */
  misses?: MissReport;
  projects: Array<CostProject>;
};

/** `GET /agents/:id/usage`: all an agent has used. */
export type AgentUsage = {
  billed?: Billed;
  models: Array<ModelUsage & { model: string; requests: number }>;
  tools: Array<{
    name: string;
    calls: number;
    /** Characters it answered with, which the model then read. */
    characters: number;
  }>;
};

export const NO_USAGE: ModelUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

const COUNTERS = ["input", "output", "cacheRead", "cacheWrite", "cost"] as const;

export function sumOf(usages: Iterable<ModelUsage>): ModelUsage {
  const sum = { ...NO_USAGE };
  for (const usage of usages) {
    for (const counter of COUNTERS) {
      sum[counter] += usage[counter];
    }
  }
  return sum;
}

/** What each agent used on each day, whatever the model. */
export function costByDay(rows: ReadonlyArray<UsageRow>) {
  return [...Map.groupBy(rows, ({ day, agentId }) => `${day} ${agentId}`).values()].flatMap((own) =>
    own.slice(0, 1).map(({ day, agentId }) => ({ day, agentId, cost: sumOf(own).cost })),
  );
}

export function usageByModel(models: UsageState["models"]): UsageByModel {
  return Object.fromEntries(
    Object.entries(models).map(([model, { input, output, cacheRead, cacheWrite, cost }]) => [
      model,
      { input, output, cacheRead, cacheWrite, cost: cost.total },
    ]),
  );
}

type UsedRow = {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
};

const USED = `input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL, cost REAL NOT NULL`;

/** Control's record of what agents use, by day, agent and model. */
export class UsageLedger {
  readonly #sql: Sql;
  readonly #since: number;
  readonly #date: Intl.DateTimeFormat;

  constructor(sql: Sql, since: number, timeZone: string) {
    this.#sql = sql;
    this.#since = since;
    this.#date = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" });
    sql.exec(`CREATE TABLE IF NOT EXISTS usage_totals (
      agent_id TEXT NOT NULL, model TEXT NOT NULL, ${USED}, PRIMARY KEY (agent_id, model)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS usage_days (
      day TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT NOT NULL, ${USED},
      PRIMARY KEY (day, agent_id, model)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS usage_split_days (
      day TEXT NOT NULL, utc_day TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT NOT NULL, ${USED},
      PRIMARY KEY (day, utc_day, agent_id, model)) WITHOUT ROWID`);
    sql.exec("CREATE INDEX IF NOT EXISTS usage_by_utc_day ON usage_split_days (utc_day)");
  }

  /** Books what `totals`, all the agent has used so far, adds to its last report; nothing when the report has none. */
  record(
    agent: { id: string; createdAt: number },
    totals: UsageByModel | undefined,
    now: number,
  ): void {
    if (totals === undefined) {
      return;
    }
    const last = new Map(
      this.#sql
        .exec<UsedRow & { model: string }>(
          "SELECT * FROM usage_totals WHERE agent_id = ?",
          agent.id,
        )
        .toArray()
        .map((row) => [row.model, usageOf(row)]),
    );
    const isFromBefore = last.size === 0 && agent.createdAt < this.#since;
    if (isFromBefore) {
      this.#keepTotal(agent.id, "", NO_USAGE);
    }
    for (const [model, total] of Object.entries(totals)) {
      const before = last.get(model) ?? NO_USAGE;
      if (COUNTERS.some((counter) => total[counter] > before[counter])) {
        this.#keepTotal(agent.id, model, total);
        if (!isFromBefore) {
          const added = { ...total };
          for (const counter of COUNTERS) {
            added[counter] = Math.max(0, total[counter] - before[counter]);
          }
          this.#book(now, agent.id, model, added);
        }
      }
    }
  }

  /** The owner's day at `now`. */
  dayOf(now: number): string {
    return this.#date.format(now);
  }

  /** What `owner`'s agents used in the last `count` days. One Control may hold the agents of an earlier owner too. */
  report(
    owner: string,
    count: number,
    now: number,
  ): Omit<UsageReport, "byKey" | "misses" | "projects"> {
    const today = Date.parse(this.dayOf(now));
    const days = Array.from({ length: count }, (_, index) =>
      new Date(today - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10),
    );
    return { since: this.#since, days, rows: this.rowsOn(owner, days, "local") };
  }

  /** Local dates for Models, UTC for Cost. Rows from before we kept both have only their local day. */
  rowsOn(owner: string, days: ReadonlyArray<string>, calendar: "local" | "utc"): Array<UsageRow> {
    const day = calendar === "utc" ? "utc_day" : "day";
    return this.#sql
      .exec<UsedRow & { day: string; agent_id: string; model: string }>(
        `WITH usage AS (
           SELECT day, agent_id, model, input, output, cache_read, cache_write, cost FROM usage_days
           UNION ALL
           SELECT ${day}, agent_id, model, input, output, cache_read, cache_write, cost FROM usage_split_days
         )
         SELECT day, agent_id, usage.model, SUM(input) AS input, SUM(output) AS output,
                SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write, SUM(cost) AS cost
         FROM usage JOIN agents ON agents.id = usage.agent_id
         WHERE day >= ? AND day <= ? AND agents.owner = ?
         GROUP BY day, agent_id, usage.model ORDER BY day`,
        days[0] ?? "",
        days.at(-1) ?? "",
        owner,
      )
      .toArray()
      .map((row) => ({
        day: row.day,
        agentId: row.agent_id,
        model: row.model,
        ...usageOf(row),
      }));
  }

  #keepTotal(agentId: string, model: string, total: ModelUsage): void {
    this.#sql.exec(
      `INSERT OR REPLACE INTO usage_totals (agent_id, model, input, output, cache_read, cache_write, cost)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      agentId,
      model,
      ...valuesOf(total),
    );
  }

  #book(now: number, agentId: string, model: string, added: ModelUsage): void {
    const day = this.dayOf(now);
    const utc = new Date(now).toISOString().slice(0, 10);
    const table = day === utc ? "usage_days" : "usage_split_days";
    const dates = day === utc ? [day] : [day, utc];
    this.#sql.exec(
      `INSERT INTO ${table} VALUES (${dates.map(() => "?").join(", ")}, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET
         input = input + excluded.input, output = output + excluded.output,
         cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
         cost = cost + excluded.cost`,
      ...dates,
      agentId,
      model,
      ...valuesOf(added),
    );
  }
}

const valuesOf = ({ input, output, cacheRead, cacheWrite, cost }: ModelUsage) => [
  input,
  output,
  cacheRead,
  cacheWrite,
  cost,
];

function usageOf(row: UsedRow): ModelUsage {
  const { input, output, cache_read: cacheRead, cache_write: cacheWrite, cost } = row;
  return { input, output, cacheRead, cacheWrite, cost };
}

type ModelName = { provider: string; id: string };

/**
 * Books, once, what judging an agent's runs cost: the release of 26 December 2026 kept its sum apart, without the model,
 * for which `model` stands in. It joins the agent's totals before they are first reported, so no day gets it.
 */
export async function bookJudgeSpent(
  kv: Pick<SyncKvStorage, "get" | "delete">,
  model: ModelName,
  book: (model: ModelName, usage: Usage) => Promise<void>,
): Promise<void> {
  const spent = kv.get<{ input: number; output: number; cost: number }>("judgeSpent");
  if (spent === undefined) {
    return;
  }
  const { input, output, cost } = spent;
  await book(model, {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  });
  kv.delete("judgeSpent");
}

/** Adds to `requests` and `tools` what `entries` hold. */
export function countHistory(
  entries: ReadonlyArray<Pick<EntryRecord, "model">>,
  requests: Map<string, number>,
  tools: Map<string, AgentUsage["tools"][number]>,
): void {
  for (const message of entries.flatMap((entry) => entry.model ?? [])) {
    if (message.role === "assistant") {
      const model = `${message.provider}/${message.model}`;
      requests.set(model, (requests.get(model) ?? 0) + 1);
    } else if (message.role === "toolResult") {
      const { toolName: name, content } = message;
      const tool = tools.get(name) ?? { name, calls: 0, characters: 0 };
      tool.calls += 1;
      for (const part of content) {
        tool.characters += part.type === "text" ? part.text.length : 0;
      }
      tools.set(name, tool);
    }
  }
}

type Counts = {
  through: number;
  requests: Map<string, number>;
  tools: Map<string, AgentUsage["tools"][number]>;
};

/** Count the immutable root transcript on demand. A partial scan never advances the saved cursor. */
export async function historyCounts(
  kv: Pick<SyncKvStorage, "get" | "put">,
  history: (
    after: number,
  ) => AsyncIterable<ReadonlyArray<Pick<EntryRecord, "model"> & { id: number }>>,
): Promise<Counts> {
  const counts = kv.get<Counts>("historyCounts") ?? {
    through: -1,
    requests: new Map<string, number>(),
    tools: new Map<string, AgentUsage["tools"][number]>(),
  };
  const after = counts.through;
  for await (const entries of history(after)) {
    countHistory(entries, counts.requests, counts.tools);
    counts.through = entries.at(-1)?.id ?? counts.through;
  }
  if (counts.through > after && counts.through > (kv.get<Counts>("historyCounts")?.through ?? -1)) {
    kv.put("historyCounts", counts);
  }
  return counts;
}
