import { FIX_COSTS, REPORT_COSTS } from "./agent-rules";
import { sumOfMisses } from "./cache-misses";
import type { MissCause, MissRow, Sent } from "./cache-misses";

const CAUSES: Record<MissCause, string> = {
  expired: "the cache had run out after a pause",
  compaction: "the chat was compacted",
  pictures: "older pictures were left out to fit the request",
  instructions: "the agent's instructions changed",
  tools: "its tools changed",
  model: "the model or its thinking level changed",
  restarted: "the Antigravity CLI was started anew and read the whole chat again",
  other: "none of the known causes",
};

// agent-default (not a user rule): 2027-01-01 — how many agents the task names.
const MOST = 5;

let counts: Intl.NumberFormat | undefined;
const count = (tokens: number) =>
  (counts ??= new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  })).format(tokens);

const most = (rows: ReadonlyArray<MissRow>, keyOf: (row: MissRow) => string) =>
  [...Map.groupBy(rows, keyOf)]
    .map(([key, own]) => ({ key, ...sumOfMisses(own) }))
    .toSorted((a, b) => b.tokens - a.tokens);

let percents: Intl.NumberFormat | undefined;
const percent = (share: number) =>
  (percents ??= new Intl.NumberFormat("en", {
    style: "percent",
    maximumFractionDigits: 1,
  })).format(share);

export function hitText(
  provider: string,
  day: string,
  { tokens, cached }: Sent,
  below: number,
): string {
  return `Cache hits at ${provider} are at ${percent(cached / tokens)} on ${day} so far, below the ${below}% you set: of ${count(tokens)} tokens sent, ${count(tokens - cached)} did not come from its cache.`;
}

const list = (lines: ReadonlyArray<string>): string => lines.map((line) => `- ${line}`).join("\n");

function missesText(rows: ReadonlyArray<MissRow>, names: ReadonlyMap<string, string>): string {
  if (rows.length === 0) {
    return "No cache misses are recorded for it that day, which means that what didn't come from the cache was new.";
  }
  const { tokens } = sumOfMisses(rows);
  const causes = most(rows, ({ cause }) => CAUSES[cause]).map(
    (one) => `${one.key}: ${count(one.tokens)}, ${one.times} ${one.times === 1 ? "time" : "times"}`,
  );
  const agents = most(rows, ({ agentId }) => agentId)
    .slice(0, MOST)
    .map((one) => `${names.get(one.key) ?? one.key}: ${count(one.tokens)}`);
  return `${count(tokens)} tokens of that were misses, which the request before had sent already. The rest was new, such as the first request of a chat, new messages and tool output. Misses by cause, in tokens:
${list(causes)}

The agents with most of them:
${list(agents)}`;
}

export function hitTask(of: {
  text: string;
  rows: ReadonlyArray<MissRow>;
  names: ReadonlyMap<string, string>;
  page: string;
  mayFix: boolean;
}): string {
  return `The cache hit rate of one of your owner's model providers fell below the line they set, and they asked for an agent to find out why. ${of.text}

${missesText(of.rows, of.names)}

What no cache holds is read at the full price. A subscription doesn't charge that, but its limits run out sooner. The Models page (${of.page}) has the hit rate by provider and model, and the misses by cause, for each day and project.

In sessions_sql, messages has every request with its time, model, input_tokens, cache_read_tokens and cache_write_tokens; the hit rate is cache_read_tokens over the three together. Compare it by hour, model and agent with the days before, and each request with the one before it in the same agent: what of that one's whole prompt the next didn't read from the cache was missed. Look at whether the prompt shrank, how long the pause was, what came between, and since which hour and release it happens. src/miss-counter.ts in cloud-agents says how a cause is told, src/models.ts how long a cache is asked to last, src/images.ts when pictures are left out. Many short new chats, pauses and compactions are part of ordinary work, so say whether this is a fault or just such a day.

${of.mayFix ? FIX_COSTS : REPORT_COSTS}

Report what caused it, how far it lowered the hit rate${of.mayFix ? ", what you changed and released," : ""} and what is left for your owner.`;
}
