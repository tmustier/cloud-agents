import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { Harness, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { BRIEF_SUMMARY, providerWithBriefSummaries } from "../src/brief-summaries.ts";

const textOf = ({ content }: Message) =>
  typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "")).join("");

const isSummary = (messages: Array<string>) =>
  messages.some((text) => text.includes("<conversation>"));

it("asks for a short summary at every compaction, and says nothing of it in the conversation", async () => {
  const faux = fauxProvider({
    provider: "faux",
    models: [{ id: "big", contextWindow: 1_000_000, maxTokens: 1000 }],
  });
  const asked: Array<Array<string>> = [];
  const models = createModels();
  models.setProvider(
    providerWithBriefSummaries({
      ...faux.provider,
      streamSimple: (model, context, options) => {
        asked.push(context.messages.map(textOf));
        return faux.provider.streamSimple(model, context, options);
      },
    }),
  );
  const pi = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  const model = faux.getModel();
  const conversation = await pi.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  const answers = ["hello", "ok", "First summary", "ok", "Second summary", "ok"];
  faux.setResponses(answers.map((text) => fauxAssistantMessage(text)));
  const say = async (content: string) => {
    await conversation.submit({ type: "input", content }, BACKGROUND_CONTEXT);
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
  };
  const compact = async () => {
    const task = await conversation.compact(undefined, BACKGROUND_CONTEXT);
    await pi.waitForTask(task, BACKGROUND_CONTEXT);
  };
  const long = "x".repeat(100_000);
  await say("zero");
  await say(`one ${long}`);
  await compact();
  await say(`two ${long}`);
  await compact();
  await say("three");
  await pi.close(BACKGROUND_CONTEXT);

  const summaries = asked.filter(isSummary);
  expect(summaries.map((messages) => messages.at(-1))).toEqual([BRIEF_SUMMARY, BRIEF_SUMMARY]);
  expect(summaries[1]?.join("\n")).toContain("First summary");
  const turns = asked.filter((messages) => !isSummary(messages));
  expect(turns).toHaveLength(4);
  expect(turns.flat().join("\n")).not.toContain(BRIEF_SUMMARY);
});
