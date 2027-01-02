import type { ToolRegistration } from "@earendil-works/pi-durable";

type Tool = Pick<ToolRegistration, "name" | "description" | "parameters">;

// agent-default (not a user rule): 2026-12-31 — how much of a request one search may add to every one after it; the best match loads whatever its size.
const LOAD_TOKENS = 8000;
// agent-default (not a user rule): 2026-12-31 — matches beyond what is loaded that are named with a line each.
const MAX_NAMED = 12;
const CHARS_PER_TOKEN = 4;

const FILLERS = new Set(
  "a an and any are as at be by do for from how i in is it its me my of on or our that the their this to tool tools use user via what which with your".split(
    " ",
  ),
);
/** Words that tools of every kind have, so they tell apart the tools of one connection, but not what a tool is for. */
const VERBS = new Set(
  "add call change create delete edit fetch find get list look make manage new open query read remove run search send set show update write".split(
    " ",
  ),
);

function wordsOf(text: string): Set<string> {
  const words = text
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "" && !FILLERS.has(word))
    .map((word) =>
      word.length > 4 && word.endsWith("ies")
        ? `${word.slice(0, -3)}y`
        : word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
          ? word.slice(0, -1)
          : word,
    );
  return new Set(words);
}

export const connectionOf = (tool: string): string => tool.split("__")[0] ?? tool;

export const tokensOf = ({ name, description, parameters }: Tool): number =>
  Math.ceil(JSON.stringify([name, description, parameters]).length / CHARS_PER_TOKEN);

const count = (words: ReadonlyArray<string>, within: Set<string>): number =>
  words.filter((word) => within.has(word)).length;

const BETWEEN_NAMES = /[\s,;"'`()]+/;

/** Whether `query` names a tool in full. */
const namesIn = (query: string): ((tool: Pick<Tool, "name">) => boolean) => {
  const asked = new Set(query.toLowerCase().split(BETWEEN_NAMES));
  return ({ name }) => asked.has(name.toLowerCase());
};

export type NamedAlready<T> = { named: ReadonlyArray<T>; rest: string };

/** The tools of `had` that `query` names in full, and the query without them. */
export function namedAlready<T extends Pick<Tool, "name">>(
  query: string,
  had: ReadonlyArray<T>,
): NamedAlready<T> {
  const named = had.filter(namesIn(query));
  const names = new Set(named.map(({ name }) => name.toLowerCase()));
  const rest = query.split(BETWEEN_NAMES).filter((word) => !names.has(word.toLowerCase()));
  return { named, rest: rest.join(" ").trim() };
}

export type Matches<T extends Tool> = {
  /** Tools the query names in full, or that match it best. */
  best: ReadonlyArray<T>;
  /** Tools that only mention what is looked for. */
  mentions: ReadonlyArray<T>;
};

/**
 * The tools of `tools` that `query` looks for, best first. Those it names in full are all of them. A query that names
 * connections looks among theirs alone; any other needs a tool that is named for something it asks for and has most of
 * it, or all of its name asked for, as a word in common says little about tools of a hundred kinds.
 */
export function matchTools<T extends Tool>(
  query: string,
  tools: ReadonlyArray<T>,
  connections: ReadonlySet<string>,
): Matches<T> {
  const exact = tools.filter(namesIn(query));
  if (exact.length > 0) {
    return { best: exact, mentions: [] };
  }
  const isNamed = connections.size > 0;
  const among = isNamed ? tools.filter(({ name }) => connections.has(connectionOf(name))) : tools;
  const ofConnections = wordsOf([...connections].join(" "));
  const all = [...wordsOf(query)].filter((word) => !ofConnections.has(word));
  if (isNamed && all.length === 0) {
    return { best: among, mentions: [] };
  }
  const words = new Set(all);
  const telling = all.filter((word) => !VERBS.has(word));
  const verbs = all.filter((word) => VERBS.has(word));
  const scored = among
    .map((tool) => {
      const name = wordsOf(tool.name);
      const text = wordsOf(`${tool.name} ${tool.description}`);
      return {
        tool,
        score: 3 * count(telling, name) + count(telling, text) + count(verbs, name),
        isAbout: telling.length === 0 || count(telling, text) > 0,
        isFor: isNamed || count(telling, name) > 0,
        hasMost:
          isNamed ||
          2 * count(telling, text) > telling.length ||
          [...name].every((word) => words.has(word)),
        spare: name.size,
      };
    })
    .filter(({ score, isAbout, hasMost }) => score > 0 && isAbout && hasMost)
    .toSorted((a, b) => b.score - a.score || a.spare - b.spare);
  const best = scored.filter(({ isFor }) => isFor);
  const enough = (best[0]?.score ?? 0) / 2;
  return {
    best: best.flatMap(({ tool, score }) => (score >= enough ? [tool] : [])),
    mentions: scored.flatMap(({ tool, score, isFor }) => (isFor && score >= enough ? [] : [tool])),
  };
}

/** Which of `best` to load, so that every request after this one doesn't carry more than it needs to. */
export function withinBudget<T extends Tool>(
  { best }: Pick<Matches<T>, "best">,
  limit: number,
): Array<T> {
  const chosen: Array<T> = [];
  let tokens = 0;
  for (const tool of best) {
    const more = tokensOf(tool);
    if (chosen.length === 0 || (chosen.length < limit && tokens + more <= LOAD_TOKENS)) {
      chosen.push(tool);
      tokens += more;
    }
  }
  return chosen;
}

/**
 * Which of `best` to load so that the answer that shows them takes `bytes` at most, each `sizeOf`; the best match loads
 * whatever its size.
 */
export function withinBytes<T extends Tool>(
  best: ReadonlyArray<T>,
  limit: number,
  bytes: number,
  sizeOf: (tool: T) => number,
): Array<T> {
  const chosen: Array<T> = [];
  let used = 0;
  for (const tool of best) {
    const more = sizeOf(tool);
    if (chosen.length === 0 || (chosen.length < limit && used + more <= bytes)) {
      chosen.push(tool);
      used += more;
    }
  }
  return chosen;
}

export const lineOf = ({ name, description }: Pick<Tool, "name" | "description">): string => {
  const [first = ""] = description
    .trim()
    .replace(/\]\s+/, "] ")
    .split(/\r?\n|(?<=\.)\s/);
  return `- ${name}: ${first.length > 160 ? `${first.slice(0, 159)}…` : first}`;
};

/** Names tools that were not loaded: a line each, then the names of the rest. */
export function namesOf(tools: ReadonlyArray<Tool>): string {
  const rest = tools.slice(MAX_NAMED).map(({ name }) => name);
  return [
    ...tools.slice(0, MAX_NAMED).map(lineOf),
    ...(rest.length === 0 ? [] : [`And ${rest.join(", ")}.`]),
  ].join("\n");
}
