import { FIX_COSTS, REPORT_COSTS } from "./agent-rules";
import { sumOfMisses } from "./cache-misses";
import type { MissCause, MissRow } from "./cache-misses";

const CAUSES: Record<MissCause, string> = {
  expired: "the cache had run out after a pause",
  compaction: "the chat was compacted",
  pictures: "older pictures were left out to fit the request",
  instructions: "the agent's instructions changed",
  tools: "its tools changed",
  model: "the model or its thinking level changed",
  other: "none of the known causes",
};

// agent-default (not a user rule): 2027-01-01 — how many agents the task names.
const MOST = 5;

const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const money = (cost: number): string => `$${cost.toFixed(2)}`;

/** `rows` added up by what `keyOf` says of each, the dearest first. */
const dearest = (rows: ReadonlyArray<MissRow>, keyOf: (row: MissRow) => string) =>
  [...Map.groupBy(rows, keyOf)]
    .map(([key, own]) => ({ key, ...sumOfMisses(own) }))
    .toSorted((a, b) => b.cost - a.cost);

export function missText(provider: string, day: string, rows: ReadonlyArray<MissRow>): string {
  const { tokens, cost, times } = sumOfMisses(rows);
  return `Cache misses at ${provider} came to ${money(cost)} at API prices on ${day} so far: ${count.format(tokens)} tokens read again in ${times} ${times === 1 ? "request" : "requests"}.`;
}

/** The task of the agent that looks into a provider's cache misses. */
export function missTask(of: {
  provider: string;
  text: string;
  rows: ReadonlyArray<MissRow>;
  names: ReadonlyMap<string, string>;
  page: string;
  mayFix: boolean;
}): string {
  const causes = dearest(of.rows, ({ cause }) => CAUSES[cause]).map(
    ({ key, cost, times }) =>
      `- ${key}: ${money(cost)}, ${times} ${times === 1 ? "time" : "times"}`,
  );
  const agents = dearest(of.rows, ({ agentId }) => agentId)
    .slice(0, MOST)
    .map(({ key, cost }) => `- ${of.names.get(key) ?? key}: ${money(cost)}`);
  return `Your owner's agents crossed the line they set for cache misses, and they asked for an agent to find out why. ${of.text}

By cause:
${causes.join("\n")}

The agents with most of it:
${agents.join("\n")}

A miss is what a request sent again that the provider's cache no longer had, so that it was read at the full price. A subscription doesn't charge the amounts above, but its limits run out sooner. The Models page (${of.page}) has the misses by cause and provider, for each day, project and model.

In sessions_sql, messages has every request with its time, model, input_tokens, cache_read_tokens and cache_write_tokens. Compare each with the one before it in the same agent: what of that one's whole prompt the next didn't read from the cache was missed. Look at whether the prompt shrank, how long the pause was, what came between, and since which hour and release it happens. src/miss-counter.ts in cloud-agents says how a cause is told, src/models.ts how long a cache is asked to last, src/images.ts when pictures are left out. Pauses and compactions are part of ordinary work, so say whether this is a fault or just a busy day.

${of.mayFix ? FIX_COSTS : REPORT_COSTS}

Report what caused it, what it costs a day${of.mayFix ? ", what you changed and released," : ""} and what is left for your owner.`;
}
