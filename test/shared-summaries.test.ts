import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  Harness,
  MemoryStorage,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import {
  ASKED_IN_CHAT,
  BRIEF_SUMMARY,
  contentText,
  providerWithBriefSummaries,
} from "../src/brief-summaries.ts";
import { costOf, rowsOf } from "../src/sessions.ts";
import type { RequestCost } from "../src/sessions.ts";
import {
  chatBeingSummarized,
  isWorthSharing,
  providerWithSharedSummaries,
  providerWithSummaryCache,
  summaryKey,
  summaryKeyOf,
} from "../src/shared-summaries.ts";

type Request = { messages: Array<Message>; cacheRetention: string | undefined };

/** What a compaction asks for after two turns, and what became of it. */
async function compact(answers: Array<FauxResponseStep>) {
  const faux = fauxProvider({ models: [{ id: "faux", contextWindow: 1_000_000 }] });
  const models = createModels();
  const requests: Array<Request> = [];
  const costs = new Map<string, RequestCost>();
  models.setProvider(
    providerWithSharedSummaries(
      providerWithBriefSummaries(
        providerWithSummaryCache({
          ...faux.provider,
          streamSimple: (model, context, options) => {
            requests.push({
              messages: [...context.messages],
              cacheRetention: options?.cacheRetention,
            });
            return faux.provider.streamSimple(model, context, options);
          },
        }),
      ),
      {
        chatOf: async () => chatBeingSummarized(pi, ROOT_CONVERSATION_ID, ctx),
        wrote: async (summary, message) => {
          costs.set(await summaryKey(summary), costOf(message));
        },
      },
    ),
  );
  const pi = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
  const { provider, id } = faux.getModel();
  const root = await pi.root(ctx, { agent: { model: { provider, modelId: id } } });
  faux.setResponses([
    fauxAssistantMessage("one"),
    fauxAssistantMessage("two"),
    ...answers,
    fauxAssistantMessage("three"),
  ]);
  for (const content of ["First", "x".repeat(100_000)]) {
    await root.submit({ type: "input", content }, ctx);
    await root.waitForIdle(ctx);
  }
  const chat = (await root.context(ctx)).messages;
  await pi.waitForTask(await root.compact("Mind the tone", ctx), ctx);
  const { items } = await root.entries({ order: "ascending" }, 100, undefined, ctx);
  const found = new Map<number, RequestCost>();
  for (const entry of items) {
    const cost = costs.get((await summaryKeyOf(entry)) ?? "");
    if (cost !== undefined) {
      found.set(Number(entry.id), cost);
    }
  }
  return {
    chat,
    asked: requests.slice(2),
    row: rowsOf(items, found).messages.find(({ kind }) => kind === "pi.compaction"),
  };
}

it("asks for a summary at the end of the chat, from its cache, and says what that cost", async () => {
  const { chat, asked, row } = await compact([fauxAssistantMessage("All of it")]);
  expect(asked).toHaveLength(1);
  const [request] = asked;
  expect(request?.cacheRetention).toBeUndefined();
  expect(request?.messages.slice(0, -1)).toEqual(chat);
  const words = request?.messages.slice(-1).map(contentText).join("") ?? "";
  expect(words.startsWith(ASKED_IN_CHAT)).toBe(true);
  expect(words).toContain("Mind the tone");
  expect(words.split(BRIEF_SUMMARY)).toHaveLength(2);
  expect(row?.text).toContain("All of it");
  expect(row?.model).toBe("faux/faux");
  expect(row?.cacheReadTokens).toBeGreaterThan(20_000);
});

it("asks about the transcript when the chat went on instead", async () => {
  const { asked, row } = await compact([
    fauxAssistantMessage([fauxToolCall("read", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage("From the transcript"),
  ]);
  expect(asked.map(({ cacheRetention }) => cacheRetention)).toEqual([undefined, "none"]);
  expect(asked[1]?.messages.map(contentText).at(-1)).toBe(BRIEF_SUMMARY);
  expect(row?.text).toContain("From the transcript");
  // Both requests count.
  expect(row?.cacheReadTokens).toBeGreaterThan(20_000);
  expect(row?.inputTokens).toBeGreaterThan(500);
});

const transcript = (length: number): Array<Message> => [
  { role: "user", content: "x".repeat(length), timestamp: 0 },
];

it("reads the chat again only where it is cached and leaves room", () => {
  const model = {
    provider: "faux",
    id: "faux",
    contextWindow: 272_000,
    cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  };
  const long = transcript(200_000);
  const usage = {
    input: 10,
    output: 10,
    cacheRead: 200_000,
    cacheWrite: 0,
    totalTokens: 200_020,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const said = (changes: Partial<AssistantMessage>): Array<Message> => [
    {
      ...fauxAssistantMessage("Hi"),
      provider: "faux",
      model: "faux",
      timestamp: 1000,
      usage,
      ...changes,
    },
  ];
  expect(isWorthSharing(model, said({}), long, 2000)).toBe(true);
  expect(isWorthSharing(model, said({}), transcript(4000), 2000)).toBe(false);
  expect(isWorthSharing(model, said({ model: "other" }), long, 2000)).toBe(false);
  expect(isWorthSharing(model, said({}), long, 2 * 60 * 60_000)).toBe(false);
  expect(isWorthSharing(model, said({ usage: { ...usage, cacheRead: 0 } }), long, 2000)).toBe(
    false,
  );
  expect(
    isWorthSharing(model, said({ usage: { ...usage, totalTokens: 250_000 } }), long, 2000),
  ).toBe(false);
});
