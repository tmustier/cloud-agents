import type { Context } from "@earendil-works/chord/context";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import type {
  Extension,
  HookApi,
  RegistrySnapshot,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { lineOf } from "./tool-matches.ts";

type Tool = Pick<ToolRegistration, "name" | "description" | "parameters" | "deferred">;

/** The platform's own tools that `tool_search` loads: deferred ones that belong to no connection. */
export function rareTools(registry: RegistrySnapshot): Array<Tool> {
  const seen = new Set<string>();
  return registry.tools().flatMap(({ tool }) => {
    if (tool.deferred !== true || tool.name.includes("__") || seen.has(tool.name)) {
      return [];
    }
    seen.add(tool.name);
    return [tool];
  });
}

/** What `tool_search`'s description says of them, so that an agent knows they are there without their schemas. */
export function rareToolsText(tools: ReadonlyArray<Pick<Tool, "name" | "description">>): string {
  return tools.length === 0
    ? ""
    : `\n\nThe platform's own tools that aren't loaded upfront, as few agents use them. Load one by its name, or call it, which loads it for the next call:\n${tools.map(lineOf).join("\n")}`;
}

export const NOT_LOADED = "wasn't loaded, so this call didn't run";

/** What a call to a deferred tool gets instead of "not available". */
export const loadedText = (name: string): string =>
  `${name} ${NOT_LOADED} and nothing happened. It is loaded now: make this call again, with the arguments its schema asks for, before going on.`;

const isUnavailable = (result: ToolExecutionResult): boolean =>
  result.isError === true &&
  (result.diagnostics ?? []).some(({ code }) => code === "tool_unavailable");

/**
 * Loads a deferred tool that the model called by its name, as it knows the tool from its instructions, instead of
 * failing the call with "not available". The call didn't run, so the model makes it again with the tool's schema.
 */
export function loadOnCall(): Extension {
  return defineExtension({
    name: "load-on-call",
    hooks: [
      hook(ToolTask, {
        afterTool: async (call, result, api: HookApi, context: Context) => {
          if (call.parent !== undefined || !isUnavailable(result)) {
            return undefined;
          }
          const tool = (await api.agent(context)).deferred.find(({ name }) => name === call.name);
          if (tool === undefined) {
            return undefined;
          }
          return {
            output: [{ type: "text", text: loadedText(tool.name) }],
            isError: true,
            details: { loaded: [tool.name] },
            control: { addTools: [tool.name] },
          };
        },
      }),
    ],
  });
}
