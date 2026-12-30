import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { ConversationWindow } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { applyTimelineEvent } from "../src/timeline";
import { readTimelineCursor, TimelineFeed, watchTimeline } from "../src/timeline-view";

const cursor = (after: number | string, revision = "release") =>
  readTimelineCursor(new URLSearchParams({ after: String(after), revision }));

it("treats a malformed cursor as a full read", () => {
  for (const after of ["", 0, -1, 1.5, " 15", "12xyz", "1e5", Number.MAX_SAFE_INTEGER]) {
    expect(cursor(after)).toBeUndefined();
  }
  expect(cursor(4, "")).toBeUndefined();
  expect(cursor(4)).toEqual({ from: 5, revision: "release" });
});

it("reconnects at the exact Pi window boundary or opens a complete new window", async () => {
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const pi = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
  try {
    const model = faux.getModel();
    const root = await pi.root(ctx, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });
    await root.commit(async (tx) => {
      for (let i = 0; i < 160; i++) {
        await tx.appendEntry(AssistantEntry, root.id, {
          model: [fauxAssistantMessage(`Step ${i}`)],
        });
      }
    }, ctx);
    const session = { watch: (window?: ConversationWindow) => root.watch(ctx, window) };
    const read = async (resume?: ReturnType<typeof cursor>) => {
      const { watch, after } = await watchTimeline(session, "release", 50, resume);
      try {
        return { ...new TimelineFeed().snapshot(watch.value, after), revision: "release" };
      } finally {
        await watch.stop();
      }
    };
    const fresh = await read();
    const history = (await root.entries({}, 200, undefined, ctx)).items.toReversed();
    expect(fresh.entries).toHaveLength(50);
    for (const missing of [0, 1, 49, 50, 51, 99, 100, 101]) {
      const end = history.length - missing;
      const anchor = history[end - 1];
      const earlier = history[end - 51];
      if (!anchor || !earlier) {
        throw new Error("Expected a previous page");
      }
      const old = new TimelineFeed().snapshot({
        entries: history.slice(end - 50, end),
        before: earlier.id,
        docs: {},
      });
      const kept = applyTimelineEvent(undefined, { ...old, revision: "release" });
      const next = await read(cursor(anchor.id));
      expect(next.after).toBe(missing <= 50 ? anchor.id : undefined);
      expect(next.entries).toHaveLength(Math.min(50, missing));
      expect(applyTimelineEvent(kept, next)).toEqual(applyTimelineEvent(kept, fresh));
    }
    const newest = history.at(-1)?.id ?? 0;
    expect(await read(cursor(newest + 1))).toEqual(fresh);
    expect(await read(cursor(newest, "yesterday"))).toEqual(fresh);
  } finally {
    await pi.close(ctx);
  }
});
