import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { planSearch } from "./connection-problems.ts";
import type { ConnectionProblem } from "./connection-problems.ts";
import type { Connector } from "./connector-policy.ts";
import { isJsonObject } from "./parse.ts";
import {
  connectionOf,
  lineOf,
  matchTools,
  namedAlready,
  namesOf,
  withinBudget,
  withinBytes,
} from "./tool-matches.ts";
import { answerRoom } from "./answer-room.ts";
import { loadedBytes } from "./antigravity/conversation.ts";
import { ANTIGRAVITY } from "./antigravity/sign-in.ts";
import { rareToolsText } from "./rare-tools.ts";

/** The connections an agent has, which of them don't work, and what they offer. */
export type AgentConnections = {
  connectors: ReadonlyArray<Pick<Connector, "id" | "service">>;
  problems: ReadonlyArray<ConnectionProblem>;
  tools: ReadonlyArray<ToolRegistration>;
};

// agent-default (not a user rule): 2026-12-31 — as many tools as pi-durable's own tool search loads at most.
const DEFAULT_LIMIT = 8;
// agent-default (not a user rule): 2027-01-02 — what an answer on Antigravity keeps for all but the loaded tools: the tools named near, and notes.
const AGY_OTHER_BYTES = 2500;

/**
 * `tool_search`, which loads what matches and only names what else comes near, as every later request carries what is
 * loaded. It says so when a connection that is looked for doesn't work, instead of offering the tools of another
 * account. `again` reads the connections anew, as their owner may have signed in since.
 */
export function toolSearch(
  now: () => AgentConnections,
  again: () => Promise<AgentConnections>,
  rare: ReadonlyArray<Pick<ToolRegistration, "name" | "description">> = [],
): Extension {
  const search: ToolRegistration = {
    name: TOOL_SEARCH_TOOL_NAME,
    description: `Finds the tools of your owner's connections, and others that you weren't given upfront, and loads them for your next call. Name the connection and what you want to do ("linear create issue"), or tools by their full names ("gmail__get_thread gmail__reply"), which loads exactly those. What is loaded is sent with every request from then on, so it loads the best matches and only names the rest.${rareToolsText(rare)}`,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for." },
        limit: {
          type: "number",
          description: `The most tools to load. Defaults to ${DEFAULT_LIMIT}; fewer when they are large.`,
        },
      },
      required: ["query"],
    },
    callers: ["model"],
    replay: "safe",
    async execute(args, api, context) {
      const given = isJsonObject(args) ? args : {};
      const query = typeof given["query"] === "string" ? given["query"] : "";
      if (query.trim() === "") {
        throw new Error("query must not be empty");
      }
      const limit =
        typeof given["limit"] === "number" && given["limit"] >= 1
          ? Math.floor(given["limit"])
          : DEFAULT_LIMIT;
      let { connectors, problems, tools } = now();
      let plan = planSearch(query, connectors, problems);
      if (plan.broken.length > 0) {
        ({ connectors, problems, tools } = await again());
        plan = planSearch(query, connectors, problems);
      }
      const { note, hidden, isOver, named } = plan;
      if (note !== undefined && isOver) {
        return { output: [{ type: "text", text: note }] };
      }
      const agent = await api.agent(context);
      const had = new Set(agent.tools.map(({ name }) => name));
      const known = new Set([...had, ...agent.deferred.map(({ name }) => name)]);
      const all = [
        ...agent.tools,
        ...agent.deferred,
        ...tools.filter(({ name }) => !known.has(name)),
      ].filter(({ name }) => !hidden.has(connectionOf(name)));
      const asked = namedAlready(query, agent.tools);
      const inNamed = matchTools(asked.rest, all, asked.rest === "" ? new Set() : named);
      const found = inNamed.best.length === 0 ? matchTools(asked.rest, all, new Set()) : inNamed;
      const best = found.best.filter(({ name }) => !had.has(name));
      const chosen =
        agent.model?.provider === ANTIGRAVITY
          ? withinBytes(best, limit, answerRoom(ANTIGRAVITY).bytes - AGY_OTHER_BYTES, (tool) =>
              loadedBytes(tool, lineOf(tool)),
            )
          : withinBudget({ best }, limit);
      const loaded = chosen.map(({ name }) => name);
      const isLoaded = new Set(loaded);
      const already = new Set(
        [...asked.named, ...found.best].flatMap(({ name }) => (had.has(name) ? [name] : [])),
      );
      const near = [...found.best, ...found.mentions].filter(
        ({ name }) => !had.has(name) && !isLoaded.has(name),
      );
      const text = [
        ...(note === undefined ? [] : [note]),
        ...(chosen.length === 0
          ? []
          : [
              `Loaded ${chosen.length} tool${chosen.length === 1 ? "" : "s"}. They are available from your next call:\n${chosen.map(lineOf).join("\n")}`,
            ]),
        ...(already.size === 0 ? [] : [`You have already: ${[...already].join(", ")}.`]),
        ...(near.length === 0
          ? []
          : [`Not loaded, but near. Search for full names to load them:\n${namesOf(near)}`]),
        ...(chosen.length + already.size + near.length > 0
          ? []
          : [
              `No tool matches. Tools can be found of ${[...new Set(all.flatMap(({ name, deferred }) => (deferred === true && name.includes("__") ? [connectionOf(name)] : [])))].join(", ") || "no connection"}; a search that names one looks among its tools.`,
            ]),
      ].join("\n\n");
      return {
        output: [{ type: "text", text }],
        details: { loaded },
        ...(loaded.length > 0 && { control: { addTools: loaded } }),
      };
    },
  };
  return { name: "tool-search", tools: [search] };
}
