import { setTimeout } from "node:timers/promises";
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
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vite-plus/test";
import { isSummaryRequest } from "../src/brief-summaries.ts";
import { takenOutText, unusedToolsExtension } from "../src/loaded-tools.ts";

const WINDOW = 40_000;
const page = "word ".repeat(12_000);

const tool = (name: string, deferred: boolean) =>
  defineTool({
    name,
    description: `Looks at ${name}`,
    parameters: obj({}),
    ...(deferred && { deferred: true }),
    execute: async () => ({ output: [{ type: "text", text: name === "read" ? page : name }] }),
  });

/** A conversation with the deferred tools pine and oak, whose requests are kept as the tools and system text they had. */
async function open(options: { provider?: string; backgroundTokens?: number } = {}) {
  const faux = fauxProvider({
    provider: options.provider ?? "faux",
    models: [{ id: "faux", contextWindow: WINDOW }],
  });
  const requests: Array<{ isSummary: boolean; tools: Array<string>; system: string }> = [];
  const models = createModels();
  models.setProvider({
    ...faux.provider,
    streamSimple: (model, context, given) => {
      requests.push({
        isSummary: isSummaryRequest(given),
        tools: getCurrentTools(context.messages).map(({ name }) => name),
        system: JSON.stringify(context.messages.filter(({ role }) => role === "system")),
      });
      return faux.provider.streamSimple(model, context, given);
    },
  });
  const registry = createRegistry();
  const takenOut = new Map<number, ReadonlyArray<string>>();
  registry.install(createToolSearchExtension());
  registry.install(
    defineExtension({
      name: "test",
      tools: [tool("read", false), tool("wood__pine", true), tool("wood__oak", true)],
    }),
  );
  const pi = await Harness.open(
    new MemoryStorage(),
    {
      models,
      registry,
      settings: {
        compaction: {
          reserveTokens: 10_000,
          keepRecentTokens: 1000,
          backgroundTokens: options.backgroundTokens ?? 0,
        },
      },
    },
    ctx,
  );
  registry.install(
    unusedToolsExtension({
      pi: async () => pi,
      keepsAll: (provider) => provider === "antigravity",
      takenOut: {
        get: (id) => takenOut.get(id) ?? [],
        put: (id, names) => takenOut.set(id, names),
      },
    }),
  );
  const { provider, id } = faux.getModel();
  const root = await pi.root(ctx, { agent: { model: { provider, modelId: id } } });
  return {
    requests,
    pi,
    root,
    run: async (content: string, steps: Array<FauxResponseStep>) => {
      faux.setResponses(steps);
      const submission = await root.submit({ type: "input", content }, ctx);
      await submission.wait(ctx);
      await root.waitForIdle(ctx);
    },
    results: async () =>
      (await root.context(ctx)).messages.flatMap((message) =>
        message.role === "toolResult" ? [`${message.toolName}: ${message.isError}`] : [],
      ),
  };
}

const call = (name: string, args = {}) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const search = call("tool_search", { query: "wood pine oak" });

it("takes out what isn't called any more as it waits for a summary, and finds it again", async () => {
  const { requests, run, results } = await open();
  await run("Look", [search, call("wood__pine"), fauxAssistantMessage("Seen")]);
  expect(requests.at(-1)?.tools).toEqual(["tool_search", "read", "wood__pine", "wood__oak"]);
  await run("Read", [call("read"), call("read"), fauxAssistantMessage("Read twice")]);
  await run("Read", [
    call("read"),
    fauxAssistantMessage("The summary"),
    fauxAssistantMessage("On"),
  ]);
  expect(requests.filter(({ isSummary }) => isSummary)).toHaveLength(1);
  expect(requests.at(-1)?.tools).toEqual(["tool_search", "read", "wood__pine"]);
  expect(requests.at(-1)?.system).toContain("1 of wood");

  await run("Again", [search, call("wood__oak"), fauxAssistantMessage("Seen")]);
  expect(await results()).toContain("wood__oak: false");
});

it("keeps the tool of a call under way as a summary written meanwhile is placed", async () => {
  const { requests, run, root, results } = await open({ backgroundTokens: 10_000 });
  const summarized = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  await run("Look", [search, fauxAssistantMessage("Found")]);
  const answer = async () => {
    await summarized.promise;
    return call("wood__oak");
  };
  const steps: Array<FauxResponseStep> = [
    call("read"),
    call("read"),
    ...Array.from({ length: 2 }, (): FauxResponseStep => async (context, options) => {
      if (isSummaryRequest(options)) {
        summarized.resolve();
        return fauxAssistantMessage("The summary");
      }
      const said = await answer();
      // The summary is admitted while this request is under way.
      await setTimeout(50);
      answered.resolve();
      return said;
    }),
    fauxAssistantMessage("Done"),
  ];
  await run("Read", steps);
  await answered.promise;
  expect((await root.context(ctx)).head?.kind).toBe("pi.compaction");
  expect(await results()).toContain("wood__oak: false");
  const last = requests.at(-1);
  expect(last?.tools).toEqual(["tool_search", "read", "wood__oak"]);
  // Taken out as the summary came in, not in a request of its own before or after.
  expect(new Set(requests.map(({ tools }) => tools.join())).size).toBe(4);
});

it("leaves the tools of a model that remembers them elsewhere", async () => {
  const { requests, run, root, pi } = await open({ provider: "antigravity" });
  await run("Look", [search, fauxAssistantMessage(page)]);
  await run("On", [fauxAssistantMessage("Yes")]);
  await pi.waitForTask(await root.compact(undefined, ctx), ctx);
  await run("On", [fauxAssistantMessage("Yes")]);
  expect(requests.at(-1)?.tools).toContain("wood__pine");
});

it("names what was taken out by its connection", () => {
  expect(takenOutText([])).toBeUndefined();
  expect(takenOutText(["linear__a", "linear__b", "claude_artifact"])).toContain(
    "Taken out so far: 2 of linear, claude_artifact.",
  );
});
