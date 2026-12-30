import type { Extension, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { planSearch } from "./connection-problems.ts";
import type { ConnectionProblem } from "./connection-problems.ts";
import type { Connector } from "./connector-policy.ts";
import { isJsonObject } from "./parse.ts";

/** The connections an agent has, which of them don't work, and what they offer. */
export type AgentConnections = {
  connectors: ReadonlyArray<Pick<Connector, "id" | "service">>;
  problems: ReadonlyArray<ConnectionProblem>;
  tools: ReadonlyArray<ToolRegistration>;
};

const connectionOf = (tool: string): string => tool.split("__")[0] ?? tool;

/**
 * `tool_search`, which says so when a connection that is looked for doesn't work, instead of offering the tools of
 * another account. `again` reads the connections anew, as their owner may have signed in since.
 */
export function toolSearch(
  now: () => AgentConnections,
  again: () => Promise<AgentConnections>,
): Extension {
  const extension = createToolSearchExtension();
  return {
    ...extension,
    tools: extension.tools?.map((search): ToolRegistration => ({
      ...search,
      async execute(args, api, context) {
        const given = isJsonObject(args) ? args : {};
        const { limit } = given;
        const query = typeof given["query"] === "string" ? given["query"] : "";
        let { connectors, problems, tools } = now();
        let plan = planSearch(query, connectors, problems);
        if (plan.broken.length > 0) {
          ({ connectors, problems, tools } = await again());
          plan = planSearch(query, connectors, problems);
        }
        const { note, hidden, isOver } = plan;
        if (note !== undefined && isOver) {
          return { output: [{ type: "text", text: note }] };
        }
        const agent = await api.agent(context);
        const offered = new Set([...agent.tools, ...agent.deferred].map(({ name }) => name));
        const deferred = [
          ...agent.deferred,
          ...tools.filter(({ name }) => !offered.has(name)),
        ].filter(({ name }) => !hidden.has(connectionOf(name)));
        const narrowed: ToolExecutionApi = {
          ...api,
          agent: async () => ({ ...agent, deferred }),
        };
        const found = await search.execute(
          { query, ...(typeof limit === "number" && { limit }) },
          narrowed,
          context,
        );
        return note === undefined || "kind" in found
          ? found
          : { ...found, output: [{ type: "text", text: note }, ...(found.output ?? [])] };
      },
    })),
  };
}
