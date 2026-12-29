import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { Harness, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { REPEATED_ITSELF, providerWithoutRepeating } from "../src/repeating.ts";

const faux = () =>
  fauxProvider({
    provider: "faux",
    models: [{ id: "big", contextWindow: 1_000_000, maxTokens: 128_000 }],
  });

async function reply(message: AssistantMessage) {
  const { provider, getModel, setResponses } = faux();
  setResponses([message]);
  let signal: AbortSignal | undefined;
  const guarded = providerWithoutRepeating({
    ...provider,
    streamSimple: (model, context, options) => {
      signal = options?.signal;
      return provider.streamSimple(model, context, options);
    },
  });
  const models = createModels();
  models.setProvider(guarded);
  const said = await models.completeSimple(getModel(), { messages: [] });
  return { said, isStopped: signal?.aborted };
}

const LOOPS = {
  "a word": `Little working icon. ${"word ".repeat(20_000)}`,
  "a mark after NO_REPLY": `NO_REPLY\n mantissa? \n${"4.19? \n".repeat(5000)}`,
  "one character": "\u2063".repeat(20_000),
  "a sentence": "I will now look at the file and see what it says. ".repeat(2000),
};

describe("a model that only repeats itself", () => {
  it.each(Object.entries(LOOPS))("is stopped early at %s", async (_, text) => {
    const { said, isStopped } = await reply(fauxAssistantMessage(text));
    expect(said).toMatchObject({ stopReason: "error", errorMessage: REPEATED_ITSELF });
    expect(JSON.stringify(said.content).length).toBeLessThan(5000);
    expect(isStopped).toBe(true);
  });

  it("is stopped while it thinks", async () => {
    const { said } = await reply(fauxAssistantMessage([fauxThinking("hm, ".repeat(5000))]));
    expect(said).toMatchObject({ stopReason: "error", errorMessage: REPEATED_ITSELF });
  });

  it("leaves lists, tables, rules and what a tool is called with alone", async () => {
    const rows = Array.from({ length: 400 }, (_, row) => `| row ${row} | yes | yes | yes |`);
    const text = [...rows, "-".repeat(400), "word ".repeat(300), "Done."].join("\n");
    expect((await reply(fauxAssistantMessage(text))).said).toMatchObject({
      stopReason: "stop",
      content: [{ text }],
    });
    const call = fauxToolCall("write", { content: "word ".repeat(5000) });
    const { said, isStopped } = await reply(
      fauxAssistantMessage([call], { stopReason: "toolUse" }),
    );
    expect(said).toMatchObject({ stopReason: "toolUse", content: [{ name: "write" }] });
    expect(isStopped).toBe(false);
  });

  it("is asked again, without what it repeated", async () => {
    const { provider, getModel, setResponses } = faux();
    const models = createModels();
    models.setProvider(providerWithoutRepeating(provider));
    const pi = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry: createRegistry(),
        settings: () => ({ retry: { enabled: true, maxRetries: 5, baseDelayMs: 1 } }),
      },
      BACKGROUND_CONTEXT,
    );
    const { provider: id, id: modelId } = getModel();
    const conversation = await pi.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: id, modelId } },
    });
    setResponses([
      fauxAssistantMessage(LOOPS["a word"]),
      fauxAssistantMessage("It is out of Focus now."),
    ]);
    await conversation.submit({ type: "input", content: "next at 21:00?" }, BACKGROUND_CONTEXT);
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
    const { messages } = await conversation.context(BACKGROUND_CONTEXT);
    await pi.close(BACKGROUND_CONTEXT);
    expect(messages).toMatchObject([
      { role: "user" },
      { stopReason: "stop", content: [{ text: "It is out of Focus now." }] },
    ]);
  });
});
