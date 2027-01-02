import type { Sql } from "./sql";

// Anthropic's one-hour cache is renewed by a read, which costs a fraction of writing it again.
// agent-default (not a user rule): 2027-01-01 — renewed 5 minutes before the hour is over, as a request can wait.
export const RENEW_AFTER_MS = 55 * 60_000;
export const LASTS_MS = 60 * 60_000;

// agent-default (not a user rule): 2027-01-01 — the longest a cache is kept warm, in renewals: 22 hours.
const MOST_RENEWALS = 24;
// agent-default (not a user rule): 2027-01-01 — how many pauses of its own a kind needs to count as much as the wider kind it is part of. Learned on 22 to 29 December 2026 and tried on the days after, 5 to 40 did about as well.
const WEIGHT = 40;
const LEARNED_FROM_MS = 28 * 86_400_000;

export type RestKind = { project: string | null; isHelper: boolean; turns: 1 | 2 | 6 };

export const turnsKind = (turns: number): RestKind["turns"] => (turns < 2 ? 1 : turns < 6 ? 2 : 6);

export type Returns = Array<{ waiting: number; back: number }>;

export type Rests = Array<RestKind & { returns: Returns }>;

export function restsIn(sql: Sql, now: number): Rests {
  const rows = sql
    .exec<{
      project: string | null;
      is_helper: number;
      turns: number;
      step: number;
      waiting: number;
      back: number;
    }>(
      `WITH RECURSIVE steps (step) AS (VALUES (1) UNION ALL SELECT step + 1 FROM steps WHERE step < ?3),
       requests AS (
         SELECT m.agent_id, m.entry, m.at, LEAD(m.at) OVER (PARTITION BY m.agent_id ORDER BY m.entry, m.seq) AS next,
           a.project, a.parent_id IS NOT NULL AS is_helper, a.archived_at
         FROM messages m JOIN agents a ON a.agent_id = m.agent_id
         WHERE m.at > ?1 AND m.kind = 'pi.assistant' AND m.model LIKE 'anthropic/%'
           AND m.input_tokens + m.cache_read_tokens + m.cache_write_tokens > 0),
       pauses AS (
         SELECT project, is_helper, at, next, MIN(COALESCE(next, archived_at, ?2), ?2) AS until,
           (SELECT COUNT(*) FROM turns t WHERE t.agent_id = requests.agent_id AND t.first_entry <= requests.entry) AS turns
         FROM requests WHERE MIN(COALESCE(next, ?2), ?2) - at > ?4)
       SELECT project, is_helper, CASE WHEN turns < 2 THEN 1 WHEN turns < 6 THEN 2 ELSE 6 END AS turns, step,
         COUNT(*) AS waiting, SUM(next IS NOT NULL AND next - at <= (step + 1) * ?4) AS back
       FROM pauses JOIN steps ON until - at > step * ?4
       GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`,
      now - LEARNED_FROM_MS,
      now,
      MOST_RENEWALS,
      RENEW_AFTER_MS,
    )
    .toArray();
  const rests: Rests = [];
  for (const { project, is_helper, turns, waiting, back } of rows) {
    const kind: RestKind = { project, isHelper: is_helper === 1, turns: turnsKind(turns) };
    const last = rests.at(-1);
    if (last !== undefined && isSame(last, kind)) {
      last.returns.push({ waiting, back });
    } else {
      rests.push({ ...kind, returns: [{ waiting, back }] });
    }
  }
  return rests;
}

const isSame = (one: RestKind, other: RestKind): boolean =>
  one.project === other.project && one.isHelper === other.isHelper && one.turns === other.turns;

function chances(rests: Rests, kind: RestKind): Array<number> {
  const wider = [
    rests,
    rests.filter((one) => one.isHelper === kind.isHelper && one.turns === kind.turns),
    rests.filter((one) => isSame(one, kind)),
  ];
  return Array.from({ length: MOST_RENEWALS }, (_, step) => {
    let chance = 0;
    for (const [at, group] of wider.entries()) {
      let waiting = 0;
      let back = 0;
      for (const { returns } of group) {
        waiting += returns[step]?.waiting ?? 0;
        back += returns[step]?.back ?? 0;
      }
      const weight = at === 0 ? 0 : WEIGHT;
      if (waiting + weight > 0) {
        chance = (back + weight * chance) / (waiting + weight);
      }
    }
    return chance;
  });
}

export function renewalsThatPay(rests: Rests, kind: RestKind, share: number): number {
  let worth = 0;
  let pays = 0;
  for (const [step, chance] of [...chances(rests, kind).entries()].toReversed()) {
    const next = chance - share + (1 - chance) * worth;
    worth = Math.max(0, next);
    pays = next > 0 ? Math.max(pays, step + 1) : 0;
  }
  return pays;
}

export const shareOf = ({ input, cacheRead }: { input: number; cacheRead: number }): number =>
  input === 0 ? 1 : cacheRead / (2 * input - cacheRead);

export type WarmRule = RestKind & { pauses: number; back: number; hours: number };

export const warmRules = (rests: Rests, share: number): Array<WarmRule> =>
  rests
    .map(({ returns, ...kind }) => {
      const renewals = renewalsThatPay(rests, kind, share);
      const back = returns.slice(0, renewals).reduce((sum, one) => sum + one.back, 0);
      const hours = (renewals * RENEW_AFTER_MS + LASTS_MS) / LASTS_MS;
      return { ...kind, pauses: returns[0]?.waiting ?? 0, back, hours };
    })
    .toSorted((a, b) => b.pauses - a.pauses);
