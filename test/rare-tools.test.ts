import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { expect, it } from "vite-plus/test";
import { toolSearch } from "../src/find-tools.ts";
import { loadOnCall, rareTools } from "../src/rare-tools.ts";

const ran: Array<string> = [];
const tool = (name: string, deferred: boolean) =>
  defineTool({
    name,
    description: `Stops ${name}. It says what it stopped.`,
    parameters: obj({ id: str() }),
    ...(deferred && { deferred: true }),
    execute: async ({ id }) => {
      ran.push(`${name} ${id}`);
      return { output: [{ type: "text", text: `Stopped ${id}` }] };
    },
  });

async function open() {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const requests: Array<Array<string>> = [];
  const models = createModels();
  models.setProvider({
    ...faux.provider,
    streamSimple: (model, context, given) => {
      requests.push(getCurrentTools(context.messages).map(({ name }) => name));
      return faux.provider.streamSimple(model, context, given);
    },
  });
  const registry = createRegistry();
  const none = { connectors: [], problems: [], tools: [] };
  const search = () =>
    toolSearch(
      () => none,
      async () => none,
      rareTools(registry.snapshot()),
    );
  registry.install(search());
  registry.install(loadOnCall());
  registry.install(
    defineExtension({
      name: "test",
      tools: [tool("bash", false), tool("agent_stop", true), tool("wood__oak", true)],
    }),
  );
  registry.install(search());
  const pi = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const { provider, id } = faux.getModel();
  const root = await pi.root(ctx, { agent: { model: { provider, modelId: id } } });
  return {
    registry,
    requests,
    run: async (steps: Array<FauxResponseStep>) => {
      faux.setResponses(steps);
      const submission = await root.submit({ type: "input", content: "Stop it" }, ctx);
      await submission.wait(ctx);
      await root.waitForIdle(ctx);
    },
    results: async () =>
      (await root.context(ctx)).messages.flatMap((message) =>
        message.role === "toolResult"
          ? [
              `${message.toolName} ${message.isError ? "failed" : "ran"}: ${message.content.map((part) => (part.type === "text" ? part.text : "")).join("")}`,
            ]
          : [],
      ),
  };
}

const call = (name: string, args = {}) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

it("loads a deferred tool that is called by its name, and runs it when it is called again", async () => {
  ran.length = 0;
  const { requests, run, results } = await open();
  await run([
    call("agent_stop", { id: "a1" }),
    call("agent_stop", { id: "a1" }),
    fauxAssistantMessage("Stopped"),
  ]);
  expect(requests[0]).toEqual(["tool_search", "bash"]);
  expect(requests[1]).toEqual(["tool_search", "bash", "agent_stop"]);
  expect(await results()).toEqual([
    "agent_stop failed: agent_stop wasn't loaded, so this call didn't run and nothing happened. It is loaded now: make this call again, with the arguments its schema asks for, before going on.",
    "agent_stop ran: Stopped a1",
  ]);
  expect(ran).toEqual(["agent_stop a1"]);
});

it("still fails a call to a tool that nothing has", async () => {
  const { run, results, requests } = await open();
  await run([call("agent_halt", { id: "a1" }), fauxAssistantMessage("No such tool")]);
  expect((await results())[0]).toContain("agent_halt failed");
  expect(requests.at(-1)).toEqual(["tool_search", "bash"]);
});

it("names the platform's deferred tools in tool_search, and not those of connections", async () => {
  const { registry } = await open();
  const description =
    registry
      .snapshot()
      .tools()
      .find(({ tool: { name } }) => name === "tool_search")?.tool.description ?? "";
  expect(description).toContain("- agent_stop: Stops agent_stop.");
  expect(description).not.toContain("wood__oak");
});
