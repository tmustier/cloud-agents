import type { CacheAlerts } from "./cost-settings";
import type { Sql } from "./sql";

/**
 * Why a provider read again, at the full price, what the request before had sent: its cache had run out (`expired`),
 * the start of the chat had changed (`compaction`, `pictures` left out to make room, `instructions`, `tools`), another
 * `model` or thinking level answered, or none of these (`other`).
 */
export const MISS_CAUSES = [
  "expired",
  "compaction",
  "pictures",
  "instructions",
  "tools",
  "model",
  "other",
] as const;

export type MissCause = (typeof MISS_CAUSES)[number];

export type Missed = {
  times: number;
  tokens: number;
  /** In dollars, what they cost beyond reading them from the cache, at the prices of the provider's API. */
  cost: number;
};

export type MissesByModel = { [model: string]: Partial<Record<MissCause, Missed>> };

export const NOTHING_MISSED: Missed = { times: 0, tokens: 0, cost: 0 };

export function sumOfMisses(rows: Iterable<Missed>): Missed {
  const sum = { ...NOTHING_MISSED };
  for (const { times, tokens, cost } of rows) {
    sum.times += times;
    sum.tokens += tokens;
    sum.cost += cost;
  }
  return sum;
}

export type MissRow = Missed & { day: string; agentId: string; model: string; cause: MissCause };

/** What `GET /usage-report` says of them. */
export type MissReport = {
  /** When recording began. */
  since: number;
  rows: Array<MissRow>;
  alerts: CacheAlerts;
};

const isCause = (value: string): value is MissCause => MISS_CAUSES.some((cause) => cause === value);

const MISSED = "times INTEGER NOT NULL, tokens INTEGER NOT NULL, cost REAL NOT NULL";

/** Control's record of them, by the owner's day, agent, model and cause. */
export class MissLedger {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS cache_miss_totals (
      agent_id TEXT NOT NULL, model TEXT NOT NULL, cause TEXT NOT NULL, ${MISSED},
      PRIMARY KEY (agent_id, model, cause)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS cache_miss_days (
      day TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT NOT NULL, cause TEXT NOT NULL, ${MISSED},
      PRIMARY KEY (day, agent_id, model, cause)) WITHOUT ROWID`);
  }

  /** Books on `day` what `totals`, all the agent has missed so far, adds to its last report; false when nothing. */
  record(agentId: string, totals: MissesByModel, day: string): boolean {
    const last = new Map(
      this.#sql
        .exec<Missed & { model: string; cause: string }>(
          "SELECT model, cause, times, tokens, cost FROM cache_miss_totals WHERE agent_id = ?",
          agentId,
        )
        .toArray()
        .map(({ model, cause, ...missed }) => [`${cause} ${model}`, missed]),
    );
    let isNew = false;
    for (const [model, byCause] of Object.entries(totals)) {
      for (const cause of MISS_CAUSES) {
        const total = byCause[cause];
        const before = last.get(`${cause} ${model}`) ?? NOTHING_MISSED;
        if (total === undefined || total.times <= before.times) {
          continue;
        }
        isNew = true;
        this.#sql.exec(
          "INSERT OR REPLACE INTO cache_miss_totals VALUES (?, ?, ?, ?, ?, ?)",
          agentId,
          model,
          cause,
          total.times,
          total.tokens,
          total.cost,
        );
        this.#sql.exec(
          `INSERT INTO cache_miss_days VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET
             times = times + excluded.times, tokens = tokens + excluded.tokens, cost = cost + excluded.cost`,
          day,
          agentId,
          model,
          cause,
          total.times - before.times,
          Math.max(0, total.tokens - before.tokens),
          Math.max(0, total.cost - before.cost),
        );
      }
    }
    return isNew;
  }

  /** What `owner`'s agents missed from `first` to `last`. */
  rows(owner: string, first: string, last: string): Array<MissRow> {
    return this.#sql
      .exec<Missed & { day: string; agent_id: string; model: string; cause: string }>(
        `SELECT day, agent_id, cache_miss_days.model, cause, times, tokens, cost
         FROM cache_miss_days JOIN agents ON agents.id = cache_miss_days.agent_id
         WHERE day >= ? AND day <= ? AND agents.owner = ? ORDER BY day`,
        first,
        last,
        owner,
      )
      .toArray()
      .flatMap(({ agent_id: agentId, cause, ...row }) =>
        isCause(cause) ? [{ ...row, agentId, cause }] : [],
      );
  }
}

/** What a provider was sent, and how much of it its cache held. */
export type Sent = { tokens: number; cached: number };

export function sentIn(
  usages: Iterable<{ input: number; cacheRead: number; cacheWrite: number }>,
): Sent {
  const sent = { tokens: 0, cached: 0 };
  for (const { input, cacheRead, cacheWrite } of usages) {
    sent.tokens += input + cacheRead + cacheWrite;
    sent.cached += cacheRead;
  }
  return sent;
}

/**
 * What a provider's `sent` of `today` so far calls for. One look is enough for as long as its hit rate stays low:
 * `told` is the day the owner last heard of it, until the rate has `recovered`.
 */
export function lookFor(
  { tokens, cached }: Sent,
  today: string,
  { then, below, least }: CacheAlerts,
  told: string | undefined,
): "look" | "recovered" | undefined {
  if (then === "nothing" || tokens === 0 || tokens < least * 1_000_000 || told === today) {
    return undefined;
  }
  const isLow = (cached / tokens) * 100 < below;
  if (told === undefined) {
    return isLow ? "look" : undefined;
  }
  return isLow ? undefined : "recovered";
}
