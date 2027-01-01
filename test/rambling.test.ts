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
import { REPEATED_ITSELF, providerWithoutRambling } from "../src/rambling.ts";

const faux = () =>
  fauxProvider({
    provider: "faux",
    models: [{ id: "big", contextWindow: 1_000_000, maxTokens: 128_000 }],
  });

async function reply(message: AssistantMessage, asked = "Go on", sourceOfRun?: () => string) {
  const { provider, getModel, setResponses } = faux();
  setResponses([message]);
  let signal: AbortSignal | undefined;
  const guarded = providerWithoutRambling(
    {
      ...provider,
      streamSimple: (model, context, options) => {
        signal = options?.signal;
        return provider.streamSimple(model, context, options);
      },
    },
    sourceOfRun,
  );
  const models = createModels();
  models.setProvider(guarded);
  const said = await models.completeSimple(getModel(), {
    messages: [{ role: "user", content: asked, timestamp: 0 }],
  });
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
    models.setProvider(providerWithoutRambling(provider));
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

describe("a model that was woken and has nothing to say", () => {
  const WOKEN = "[source=agent author=Tests requester=1]\n\nAll green.";

  it.each([
    "NO_REPLY\n  mammoth?",
    "NO_REPLY localctx<|endoftext|>",
    "NO_REPLY\u2063",
    "  NO_REPLYrestore\nNO_REPLY",
    "  NO_REPLY生命 thought Oops, stray character",
    "  NO_REPLY   NO_REPLY ",
    LOOPS["a mark after NO_REPLY"],
  ])("keeps no stray word after it", async (text) => {
    const { said } = await reply(
      fauxAssistantMessage([fauxThinking("Noted."), { type: "text", text }]),
      WOKEN,
    );
    expect(said).toMatchObject({
      stopReason: "stop",
      content: [{ thinking: "Noted." }, { text: "NO_REPLY" }],
    });
  });

  it("keeps the rest when its owner asked, when it says something else, and when it calls a tool", async () => {
    const means = "NO_REPLY means that an agent has nothing to say.";
    expect((await reply(fauxAssistantMessage(means), "What is it?")).said.content).toMatchObject([
      { text: means },
    ]);
    const other = "NO_REPLYING is no word.";
    expect((await reply(fauxAssistantMessage(other), WOKEN)).said.content).toMatchObject([
      { text: other },
    ]);
    const calls = fauxAssistantMessage(
      [{ type: "text", text: "NO_REPLY yet" }, fauxToolCall("bash", {})],
      { stopReason: "toolUse" },
    );
    expect((await reply(calls, WOKEN)).said).toMatchObject({
      stopReason: "toolUse",
      content: [{ text: "NO_REPLY yet" }, { name: "bash" }],
    });
  });
});

const user = (content: string) => ({ role: "user" as const, content, timestamp: 0 });
const from = (source: string) => `[source=${source} author=Bash requester=bash]\n\nIt ended.`;
const textAfter = async (text: string, asked: string, sourceOfRun?: () => string) =>
  (await reply(fauxAssistantMessage(text), asked, sourceOfRun)).said.content;

describe("a model that says something before NO_REPLY", () => {
  const COMPACTED =
    "The conversation history before this point was compacted into the following summary:\n\n<summary>\nAll of it\n</summary>";
  const STATUS = "The pictures hold up. Waiting for the release to finish.";
  const REPORT = "It is **live**.\n\n**Checked:**\n- All suites";

  it.each(["schedule", "webhook", "watchdog", "child_result"])(
    "has nothing to say when that is a line of status after news from a %s",
    async (source) => {
      expect(await textAfter(`${STATUS}\n\nNO_REPLY`, from(source))).toMatchObject([
        { text: "NO_REPLY" },
      ]);
    },
  );

  it("knows what woke it also once the conversation was compacted", async () => {
    const status = `${STATUS}\n\nNO_REPLY`;
    expect(await textAfter(status, COMPACTED, () => "schedule")).toMatchObject([
      { text: "NO_REPLY" },
    ]);
    expect(await textAfter(status, COMPACTED, () => "user")).toMatchObject([{ text: STATUS }]);
  });

  it.each([
    ["its owner asked", STATUS, "Is it done?"],
    ["another agent asked", STATUS, from("agent")],
    ["it is a report", REPORT, from("webhook")],
    ["it asks something", "It passed. Shall I merge it?", from("webhook")],
  ])("keeps the words alone when %s", async (_, said, asked) => {
    for (const end of [
      "\n\nNO_REPLY",
      "\nNO_REPLY\n",
      ...(/[.?]$/.test(said) ? ["NO_REPLY"] : []),
    ]) {
      expect(await textAfter(said + end, asked)).toMatchObject([{ text: said }]);
    }
  });

  it("keeps an answer to its owner that news joined while it was at work", async () => {
    const { provider, getModel, setResponses } = faux();
    const models = createModels();
    models.setProvider(providerWithoutRambling(provider));
    const replyTo = async (
      ...messages: ReadonlyArray<ReturnType<typeof user> | AssistantMessage>
    ) => {
      setResponses([fauxAssistantMessage(`${STATUS}\n\nNO_REPLY`)]);
      return (await models.completeSimple(getModel(), { messages: [...messages] })).content;
    };
    const question = user("Do the pictures hold up?");
    const news = user(from("child_result"));
    const step = fauxAssistantMessage([fauxToolCall("look", {})], { stopReason: "toolUse" });
    expect(await replyTo(question, step, news)).toMatchObject([{ text: STATUS }]);
    expect(await replyTo(question, fauxAssistantMessage("Yes"), news)).toMatchObject([
      { text: "NO_REPLY" },
    ]);
  });

  it("leaves a sentence about it alone", async () => {
    for (const text of ["It answered with NO_REPLY", "It answered `NO_REPLY`", "I say NO_REPLY."]) {
      expect(await textAfter(text, from("schedule"))).toMatchObject([{ text }]);
    }
  });

  it("keeps the thoughts between what it says", async () => {
    const { said } = await reply(
      fauxAssistantMessage([
        { type: "text", text: STATUS },
        fauxThinking("Nothing for them."),
        { type: "text", text: "NO_REPLY" },
      ]),
      from("schedule"),
    );
    expect(said.content).toMatchObject([{ text: "NO_REPLY" }, { thinking: "Nothing for them." }]);
  });
});
