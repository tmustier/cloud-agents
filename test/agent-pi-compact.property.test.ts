import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { Harness, createRegistry, CompactionEntry } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it } from "vite-plus/test";
import { fc } from "./property.ts";

it("a delayed summary preserves later writes but cannot undo a reset", async () => {
  const action = fc.constantFrom("reset", "write", "note");
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 2, max: 5 }),
      fc.array(action, { maxLength: 5 }),
      async (count, during) => {
        const faux = fauxProvider({ models: [{ id: "pine" }] });
        const models = createModels();
        models.setProvider(faux.provider);
        const storage = await SqliteStorage.open(
          new NodeSqliteDatabase(new DatabaseSync(":memory:")),
        );
        const harness = await Harness.open(
          storage,
          { models, registry: createRegistry(), settings: { compaction: { keepRecentTokens: 0 } } },
          ctx,
        );
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        try {
          const root = await harness.root(ctx, {
            agent: { model: { provider: faux.getModel().provider, modelId: "pine" } },
          });
          const write = async (content: string, note = false) => {
            const entry = note
              ? { kind: "note", data: content }
              : { kind: "seed", model: [{ role: "user" as const, content, timestamp: 1 }] };
            await root.submit({ type: "write", entry }, ctx);
          };
          for (let index = 0; index < count; index++) {
            await write(`before ${index}`);
          }
          const original = await root.context(ctx);
          faux.setResponses([
            async () => {
              started.resolve();
              await release.promise;
              return fauxAssistantMessage("a pine");
            },
          ]);
          const task = await root.compact(undefined, ctx);
          const done = harness.waitForTask(task, ctx);
          await Promise.race([
            started.promise,
            done.then(() => {
              throw new Error("No summary requested");
            }),
          ]);
          for (const [index, action] of during.entries()) {
            if (action === "reset") {
              await root.reset(`new ${index}`, ctx);
            } else {
              await write(`later ${index}`, action === "note");
            }
          }
          const before = await root.context(ctx);
          release.resolve();
          expect((await done).state.outcome.status).toBe("completed");
          const after = await root.context(ctx);
          if (during.includes("reset")) {
            expect(after).toEqual(before);
          } else {
            expect(after.head).toMatchObject({
              kind: CompactionEntry.kind,
              head: original.entries.at(-1)?.id,
            });
            expect(after.entries.slice(1)).toEqual(before.entries.slice(count - 1));
            expect(after.messages.slice(1)).toEqual(before.messages.slice(count - 1));
          }
        } finally {
          release.resolve();
          await harness.close(ctx);
        }
      },
    ),
  );
});
