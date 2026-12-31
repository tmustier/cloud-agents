import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTask,
  GenerationTask,
  Harness,
  hook,
  hookTask,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { YieldDecision } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { retiredTasks } from "../src/retired-tasks.ts";

const ctx = BACKGROUND_CONTEXT;

/** Outlives the harness that used it, as an agent's storage does a release. */
class KeptStorage extends MemoryStorage {
  override async close() {}
}

/** As releases before 31 December 2026 had it, reading an answer for as long as they live. */
function secondReader(reading: () => void) {
  const Check = defineTask<null, { phase: "read" }, YieldDecision>({
    name: "cloud.answer-check",
    version: 1,
    initial: () => ({ phase: "read" }),
    phases: {
      read: async (_task, { signal }) => {
        reading();
        await new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("closed")));
        });
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
  return defineExtension({
    name: "answer-check",
    tasks: [Check],
    hooks: [
      hook(GenerationTask, {
        onYield: async () => ({ kind: "tasks", tasks: [hookTask(Check, null)] }),
      }),
    ],
  });
}

it("lets an answer stand that a second reader was at when a release took it out", async () => {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage("Done.")]);
  const agent = { model: { provider: "faux", modelId: "faux" } };
  const storage = new KeptStorage();
  const reading = Promise.withResolvers<void>();
  const before = createRegistry();
  before.install(secondReader(reading.resolve));
  const old = await Harness.open(storage, { models, registry: before }, ctx);
  await (await old.root(ctx, { agent })).submit({ type: "input", content: "Do it" }, ctx);
  await reading.promise;
  await old.close(ctx);

  const after = createRegistry();
  after.install(retiredTasks());
  const now = await Harness.open(storage, { models, registry: after }, ctx);
  try {
    const root = await now.root(ctx, { agent });
    await root.waitForIdle(ctx);
    faux.setResponses([fauxAssistantMessage("And that too.")]);
    const next = await root.submit({ type: "input", content: "And this" }, ctx);
    expect((await next.wait(ctx)).status).toBe("done");
    const entries = (await root.entries({ order: "ascending" }, 10, undefined, ctx)).items;
    expect(entries.map(({ kind }) => kind)).toEqual([
      "pi.user",
      "pi.assistant",
      "pi.user",
      "pi.assistant",
    ]);
  } finally {
    await now.close(ctx);
  }
});
