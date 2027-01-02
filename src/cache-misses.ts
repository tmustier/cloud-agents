import type { CacheAlerts } from "./cost-settings";
import type { WarmRule } from "./keep-warm";
import type { Sql } from "./sql";

export const MISS_CAUSES = [
  "expired",
  "compaction",
  "pictures",
  "instructions",
  "tools",
  "model",
  "restarted",
  "other",
] as const;

export type MissCause = (typeof MISS_CAUSES)[number];

export type Missed = {
  times: number;
  tokens: number;
  cost: number;
};

export const WARMTH = ["renewed", "saved"] as const;

export type Warmth = (typeof WARMTH)[number];

export type MissesByModel = { [model: string]: Partial<Record<MissCause | Warmth, Missed>> };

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

type OfDay = Missed & { day: string; agentId: string; model: string };
export type MissRow = OfDay & { cause: MissCause };
export type WarmRow = OfDay & { kind: Warmth };
export type Booked = { missed: Array<MissRow>; warmth: Array<WarmRow> };

export type MissReport = {
  since: number;
  rows: Array<MissRow>;
  alerts: CacheAlerts;
  warm?: { isOn: boolean; rows: Array<WarmRow>; rules: Array<WarmRule> };
};

const isCause = (value: string): value is MissCause => MISS_CAUSES.some((cause) => cause === value);
const isWarmth = (value: string): value is Warmth => WARMTH.some((kind) => kind === value);

const MISSED = "times INTEGER NOT NULL, tokens INTEGER NOT NULL, cost REAL NOT NULL";

export const ANTIGRAVITY_COUNTED_FROM = "2027-01-03";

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
      for (const cause of [...MISS_CAUSES, ...WARMTH]) {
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

  between(owner: string, first: string, last: string): Booked {
    const missed: Array<MissRow> = [];
    const warmth: Array<WarmRow> = [];
    for (const { agent_id: agentId, cause, ...row } of this.#sql
      .exec<Missed & { day: string; agent_id: string; model: string; cause: string }>(
        `SELECT day, agent_id, cache_miss_days.model, cause, times, tokens, cost
         FROM cache_miss_days JOIN agents ON agents.id = cache_miss_days.agent_id
         WHERE day >= ? AND day <= ? AND agents.owner = ? ORDER BY day`,
        first,
        last,
        owner,
      )
      .toArray()) {
      if (row.model.startsWith("antigravity/") && row.day < ANTIGRAVITY_COUNTED_FROM) {
        continue;
      }
      if (isCause(cause)) {
        missed.push({ ...row, agentId, cause });
      } else if (isWarmth(cause)) {
        warmth.push({ ...row, agentId, kind: cause });
      }
    }
    return { missed, warmth };
  }
}

export type Sent = { tokens: number; cached: number };

export function sentIn(
  usages: Iterable<{ input: number; cacheRead: number; cacheWrite: number }>,
  renewed = 0,
): Sent {
  const sent = { tokens: -renewed, cached: -renewed };
  for (const { input, cacheRead, cacheWrite } of usages) {
    sent.tokens += input + cacheRead + cacheWrite;
    sent.cached += cacheRead;
  }
  return sent;
}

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
