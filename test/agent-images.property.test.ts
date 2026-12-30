import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  DEFAULT_COMPACTION_POLICY,
  createRegistry,
  Harness,
  MemoryStorage,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import { providerWithBriefSummaries, BRIEF_SUMMARY } from "../src/brief-summaries";
import { createModels } from "@earendil-works/pi-ai";
import type { ImageContent, Message } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxToolCall,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { carriedBy, fitImages, providerWithImages, storedBlock, uncompressed } from "../src/images";
import type { ImageStore } from "../src/images";
import { compactionSettings, modelProviders } from "../src/models";
import { chatGptSignIn } from "./chatgpt";
import { fc } from "./property";

it("leaves each model Pi's reserve or more, compacting by 500k except for CLI-managed context", async () => {
  const reserve = DEFAULT_COMPACTION_POLICY.reserveTokens;
  const edge = 500_000 + reserve;
  const window = fc.oneof(
    fc.integer({ min: reserve + 1, max: 2_000_000 }),
    fc.constantFrom(edge - 1, edge, edge + 1),
  );
  await fc.assert(
    fc.property(fc.array(fc.tuple(window, window), { minLength: 1 }), (pairs) => {
      const models = pairs.flatMap(([a, b], i) => [
        { provider: "fern", id: `plum/${i}`, contextWindow: a },
        { provider: "moss", id: `plum/${i}`, contextWindow: b },
        { provider: "antigravity", id: `plum/${i}`, contextWindow: a },
      ]);
      const { modelOverrides } = compactionSettings(models);
      for (const { provider, id, contextWindow } of models) {
        const override = modelOverrides?.[`${provider}/${id}`];
        if (provider === "antigravity") {
          expect(override).toBeUndefined();
        } else {
          expect(contextWindow - (override?.reserveTokens ?? reserve)).toBe(
            Math.min(500_000, contextWindow - reserve),
          );
        }
      }
    }),
  );
});

it("keeps the cache prefix until overflow and remembers exactly which images were shown", async () => {
  await fc.assert(
    fc.property(
      fc.record({ count: fc.integer({ min: 1, max: 20 }), size: fc.integer({ min: 1, max: 100 }) }),
      fc.array(fc.array(fc.integer({ min: 1, max: 100 })), { minLength: 1 }),
      (limits, batches) => {
        const seen = new Set<number>();
        const steps: Array<Array<number>> = [];
        const sizes: Array<number> = [];
        let old = 0;
        for (const batch of batches) {
          const start = sizes.length;
          const added = batch.map((n) => Math.min(limits.size, n));
          steps.push(added);
          sizes.push(...added);
          const fits = (from: number) =>
            sizes.length - from <= limits.count &&
            sizes.slice(from).reduce((a, b) => a + b, 0) <= limits.size;
          const window = fitImages(steps, limits);
          expect(window.seen).toEqual(seen);
          expect(fits(window.leftOut)).toBe(true);
          expect(window.leftOut).toBeGreaterThanOrEqual(old);
          if (fits(old)) {
            expect(window.leftOut).toBe(old);
          }
          if (sizes.length) {
            expect(window.leftOut).toBeLessThan(sizes.length);
          }
          old = window.leftOut;
          for (let i = Math.max(start, old); i < sizes.length; i++) {
            seen.add(i);
          }
        }
      },
    ),
  );
});

const codex = modelProviders().find((p) => p.id === "openai-codex");
const astra = codex?.getModels().find((m) => m.id === "gpt-6.3-astra");
if (!codex || !astra) {
  throw new Error("Missing Codex audio model");
}

it("shares the request budget between clips and pictures and keeps the latest attachment", async () => {
  const clip = fc.record({
    mimeType: fc.constant("audio/mp4"),
    size: fc.integer({ min: 1, max: 69 }),
  });
  const image = fc.record({
    mimeType: fc.constant("image/jpeg"),
    size: fc.integer({ min: 1, max: 4 }),
  });
  await fc.assert(
    fc.property(
      fc.array(fc.oneof({ weight: 1, arbitrary: clip }, { weight: 5, arbitrary: image }), {
        minLength: 1,
        maxLength: 100,
        size: "max",
      }),
      (parts) => {
        const sizes = new Map<string, number>();
        const content = parts.map(({ size, mimeType }, i): ImageContent => {
          const id = i.toString(16).padStart(16, "0");
          sizes.set(id, size);
          return { type: "image", mimeType, data: `stored:${id}:${size * 1_000_000}` };
        });
        const messages: Array<Message> = [{ role: "user", timestamp: 0, content }];
        const ids = carriedBy(astra, messages);
        expect(ids.at(-1)).toBe([...sizes.keys()].at(-1));
        expect(ids.reduce((n, id) => n + (sizes.get(id) ?? Infinity), 0)).toBeLessThanOrEqual(90);
        const pictures = content.filter((b) => b.mimeType === "image/jpeg");
        const silent = { ...astra, id: "other" };
        expect(carriedBy(silent, messages)).toEqual(
          carriedBy(silent, [{ role: "user", timestamp: 0, content: pictures }]),
        );
        const sentAudio = parts.filter(
          (part, i) =>
            part.mimeType === "audio/mp4" && ids.includes(i.toString(16).padStart(16, "0")),
        );
        expect(sentAudio.reduce((n, part) => n + part.size, 0)).toBeLessThanOrEqual(70);
      },
    ),
  );
});

async function compact(history: Array<Message>, keepRecentTokens: number) {
  const faux = fauxProvider();
  const models = createModels();
  const model = faux.getModel();
  let prompt = "";
  faux.setResponses([
    ({ messages }) => {
      prompt = JSON.stringify(messages.at(-1));
      return fauxAssistantMessage("Änne 猫");
    },
  ]);
  models.setProvider(providerWithBriefSummaries(faux.provider));
  const pi = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry(), settings: () => ({ compaction: { keepRecentTokens } }) },
    ctx,
  );
  try {
    const root = await pi.root(ctx, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });
    await root.commit(async (tx) => {
      for (const m of history) {
        if (m.role === "assistant") {
          await tx.appendEntry(AssistantEntry, root.id, { model: [m] });
        } else if (m.role === "toolResult") {
          await tx.appendEntry(ToolResultEntry, root.id, { model: [m], data: { diagnostics: [] } });
        } else {
          await tx.appendEntry(UserEntry, root.id, { model: [m] });
        }
      }
    }, ctx);
    const task = await root.compact(undefined, ctx);
    await pi.waitForTask(task, ctx);
    await root.waitForIdle(ctx);
    const { messages } = await root.context(ctx);
    if (keepRecentTokens === 1 || prompt) {
      expect(prompt).toContain(JSON.stringify(BRIEF_SUMMARY));
    }
    return [...messages];
  } finally {
    await pi.close(ctx);
  }
}

afterEach(() => vi.unstubAllGlobals());

it("pairs every call and result on the wire after a model switch or a summarized prefix", async () => {
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream {
      constructor() {
        super();
      }
    },
  );
  const bytes = new Map<string, string>();
  const store: ImageStore = {
    save: (id, data) => void bytes.set(id, data),
    async *read(id) {
      yield bytes.get(id) ?? "";
    },
    warm: async () => {},
    carried: () => {},
  };
  const models = createModels({ credentials: chatGptSignIn() });
  models.setProvider(providerWithImages(codex, store));
  const media = fc.record({
    mimeType: fc.constantFrom("audio/ogg", "image/png", "image/jpeg"),
    data: fc.uint8Array({ minLength: 5 }).map((value) => Buffer.from(value).toString("base64")),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.array(media, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 }),
      fc.oneof(fc.constant(1), fc.integer({ min: 2, max: 5000 })),
      fc.boolean(),
      async (rounds, keep, hears) => {
        bytes.clear();
        const history: Array<Message> = [
          { role: "user", content: "Inspect Änne 猫", timestamp: 0 },
        ];
        for (const [i, round] of rounds.entries()) {
          const calls = round.map((_, j) =>
            fauxToolCall("inspect", { i, j }, { id: `call_${i}_${j}` }),
          );
          history.push(fauxAssistantMessage(calls, { stopReason: "toolUse" }));
          for (const [j, part] of round.entries()) {
            history.push({
              role: "toolResult",
              toolName: "inspect",
              toolCallId: `call_${i}_${j}`,
              timestamp: 0,
              isError: false,
              content: [storedBlock({ type: "image", ...part }, store)],
            });
          }
        }
        const messages = await compact(history, keep);
        const kept = messages.filter((m) => m.role === "toolResult");
        expect(kept.length).toBeGreaterThan(0);
        expect(kept).toEqual(history.filter((m) => m.role === "toolResult").slice(-kept.length));
        const expected = rounds
          .flat()
          .slice(-kept.length)
          .filter((part) => hears || part.mimeType !== "audio/ogg")
          .map((part) => `data:${part.mimeType};base64,${part.data}`);
        let body = "";
        const model = hears ? astra : { ...astra, id: "gpt-6.2-astra" };
        const result = await models.completeSimple(
          model,
          { messages },
          {
            maxRetries: 0,
            fetch: async (_input, init) => {
              body = await new Response(uncompressed(init)?.body).text();
              return new Response("{}", { status: 400 });
            },
          },
        );
        expect(body, result.errorMessage).toContain("Änne 猫");
        expect(body).not.toContain("stored:");
        expect(body.match(/"type":"input_audio"/g)?.length ?? 0).toBe(
          expected.filter((url) => url.startsWith("data:audio/")).length,
        );
        expect(body.match(/data:[^" ]+/g) ?? []).toEqual(expected);
        const { input }: { input: Array<{ type: string; call_id: string }> } = JSON.parse(body);
        const ids = (kind: string) => input.filter((p) => p.type === kind).map((p) => p.call_id);
        const calls = ids("function_call");
        expect(ids("function_call_output")).toEqual(calls);
        expect(new Set(calls).size).toBe(kept.length);
      },
    ),
  );
});
