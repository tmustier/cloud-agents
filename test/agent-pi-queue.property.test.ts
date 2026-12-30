import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { Harness, createRegistry } from "@earendil-works/pi-durable";
import type { SubmissionId } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it } from "vite-plus/test";
import { fc } from "./property.ts";

const mode = fc.constantFrom("one-at-a-time", "all");
const scenario = fc.record({
  stop: fc.boolean(),
  steeringMode: mode,
  followUpMode: mode,
  modelId: fc.constantFrom("lilac", "mint"),
  actions: fc.array(
    fc.record({
      requestId: fc.constantFrom("elm", "ash", "🌳", "__proto__", "é", "e\u0301"),
      whenBusy: fc.constantFrom("steer", "followUp"),
      onAbort: fc.constantFrom("keep", "withdraw"),
      cancel: fc.boolean(),
    }),
    { minLength: 1, maxLength: 7 },
  ),
});

it("recovers the live queue, withdrawn receipts and model after a crash or stop, even on redelivery", async () => {
  await fc.assert(
    fc.asyncProperty(scenario, async ({ stop, steeringMode, followUpMode, modelId, actions }) => {
      const faux = fauxProvider({ models: [{ id: "lilac" }, { id: "mint" }] });
      const models = createModels();
      models.setProvider(faux.provider);
      const provider = faux.getModel().provider;
      const open = async (db: DatabaseSync) =>
        Harness.open(
          await SqliteStorage.open(new NodeSqliteDatabase(db)),
          {
            models,
            registry: createRegistry(),
            settings: { retry: { baseDelayMs: 0 }, steeringMode, followUpMode },
          },
          ctx,
        );
      const db = new DatabaseSync(":memory:");
      const original = await open(db);
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      faux.setResponses([
        async (_, options) => {
          started.resolve();
          options?.signal?.addEventListener("abort", () => release.resolve(), { once: true });
          await release.promise;
          return fauxAssistantMessage("ok");
        },
      ]);
      const admitted = new Map<
        string,
        {
          id: SubmissionId;
          keep: boolean;
          cancelled: boolean;
          content: string;
          round: number;
          whenBusy: "steer" | "followUp";
        }
      >();
      let image: Uint8Array;
      let first: SubmissionId;
      try {
        const root = await original.root(ctx, { agent: { model: { provider, modelId: "lilac" } } });
        first = (await root.submit({ type: "input", content: "begin", requestId: "first" }, ctx))
          .id;
        await started.promise;
        for (const [index, { requestId, whenBusy, onAbort, cancel }] of actions.entries()) {
          const content = `${index}:${requestId}`;
          const handle = await root.submit(
            {
              type: "input",
              content,
              requestId,
              whenBusy,
              onAbort,
              entry: { kind: "leaf", data: content },
            },
            ctx,
          );
          const item = admitted.get(requestId) ?? {
            id: handle.id,
            keep: onAbort === "keep",
            cancelled: false,
            content,
            round: 0,
            whenBusy,
          };
          expect(handle.id).toBe(item.id);
          if (cancel) {
            expect(await handle.abort(ctx)).toBe(item.cancelled ? "settled" : "aborted");
            item.cancelled = true;
          }
          admitted.set(requestId, item);
        }
        await root.configure({ model: { provider, modelId } }, ctx);
        if (stop) {
          const result = await root.abort(ctx);
          expect(result.withdrawn.map((item) => item.id)).toEqual(
            [...admitted.values()].flatMap((item) =>
              item.cancelled || item.keep ? [] : [item.id],
            ),
          );
        }
        image = db.serialize();
      } finally {
        release.resolve();
        await original.close(ctx);
      }
      const copy = new DatabaseSync(":memory:");
      copy.deserialize(image);
      const restored = await open(copy);
      try {
        const root = await restored.root(ctx);
        expect((await root.agent(ctx)).model).toEqual({ provider, modelId });
        const seen: Array<string> = [];
        const respond: FauxResponseFactory = (_context, _options, _state, model) => {
          seen.push(model.id);
          return fauxAssistantMessage("ok");
        };
        faux.setResponses(Array.from({ length: actions.length + 2 }, () => respond));
        const live = [...admitted.values()].filter(
          (item) => !item.cancelled && (!stop || item.keep),
        );
        const work = await restored.inspect(ctx);
        expect(
          work.submissions.filter((item) => item.status === "queued").map((item) => item.id),
        ).toEqual(live.map((item) => item.id));
        if (!stop) {
          await root.waitForIdle(ctx);
        }
        await root.submit({ type: "input", content: "next" }, ctx);
        await root.waitForIdle(ctx);
        expect(seen.at(-1)).toBe(modelId);
        const before = seen.length;
        for (const [requestId, item] of admitted) {
          const handle = await root.submit({ type: "input", content: "duplicate", requestId }, ctx);
          expect(handle.id).toBe(item.id);
          expect(await handle.status(ctx)).toMatchObject(
            live.includes(item) ? { status: "done" } : { status: "unanswered", reason: "aborted" },
          );
        }
        await root.waitForIdle(ctx);
        expect(seen).toHaveLength(before);
        const transcript = await root.context(ctx);
        expect(await (await restored.submission(first, ctx))?.status(ctx)).toMatchObject({
          status: stop ? "unanswered" : "done",
        });
        const modes = { steer: steeringMode, followUp: followUpMode };
        const round = { steer: 0, followUp: 0 };
        for (const item of live) {
          if (modes[item.whenBusy] === "one-at-a-time") {
            item.round = round[item.whenBusy]++;
          }
        }
        const order = live.toSorted((a, b) => a.round - b.round).map((item) => item.content);
        expect(
          transcript.entries.filter((entry) => entry.kind === "leaf").map((entry) => entry.data),
        ).toEqual(order);
        expect((await restored.inspect(ctx)).submissions).toEqual([]);
      } finally {
        await restored.close(ctx);
      }
    }),
  );
});
