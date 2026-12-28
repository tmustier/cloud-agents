import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  InboxDoc,
  LiveDoc,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vite-plus/test";
import { noteFromWatchdog } from "../src/watchdog.ts";

it("admits a watchdog note before Stop, but not during cancellation or into the next run", async () => {
  const started = Promise.withResolvers<void>();
  const stopping = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const finishNext = Promise.withResolvers<void>();
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "test",
      tools: [
        defineTool({
          name: "block",
          description: "Wait",
          parameters: obj({}),
          execute: async (_args, _api, context) => {
            context.abortSignal?.addEventListener("abort", () => stopping.resolve());
            started.resolve();
            await finish.promise;
            return { output: [] };
          },
        }),
      ],
    }),
  );
  const ctx = BACKGROUND_CONTEXT;
  const pi = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  try {
    const root = await pi.root(ctx, { agent: { model: { provider: "faux", modelId: "faux" } } });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("block", {})], { stopReason: "toolUse" }),
      async () => {
        await finishNext.promise;
        return fauxAssistantMessage("Done.");
      },
    ]);
    await root.submit({ type: "input", content: "Wait here" }, ctx);
    await started.promise;
    const first = Number((await pi.snapshot(LiveDoc, root.id, ctx))?.run?.first);
    const note = (text: string) => noteFromWatchdog(root, first, "owner", text);
    expect(await note("Before")).toBe(true);
    const stopped = root.abort(ctx);
    await stopping.promise;
    const during = await pi.snapshot(LiveDoc, root.id, ctx);
    const admitted = await note("During");
    finish.resolve();
    expect((await stopped).withdrawn).toHaveLength(1);
    expect(during?.run?.first).toBe(first);
    expect(admitted).toBe(false);
    expect(await note("After")).toBe(false);
    expect((await pi.snapshot(InboxDoc, root.id, ctx))?.items).toEqual([]);
    const next = await root.submit({ type: "input", content: "Start again" }, ctx);
    expect(await note("Stale")).toBe(false);
    finishNext.resolve();
    expect((await next.wait(ctx)).status).toBe("done");
  } finally {
    finish.resolve();
    finishNext.resolve();
    await pi.close(ctx);
  }
});
