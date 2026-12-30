import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
  answerCheck,
  checkerOf,
  isChecked,
  noteOf,
  parseGap,
  readingOf,
} from "../src/answer-check.ts";
import type { Checking } from "../src/answer-check.ts";
import { toTimelineEntries } from "../src/timeline-view.ts";

const ctx = BACKGROUND_CONTEXT;

async function conversation(checking: Partial<Checking>, answers: ReadonlyArray<string>) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    answerCheck({
      isDue: async () => true,
      read: async () => undefined,
      onError: () => {},
      ...checking,
    }),
  );
  const pi = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const root = await pi.root(ctx, { agent: { model: { provider: "faux", modelId: "faux" } } });
  faux.setResponses(answers.map((answer) => fauxAssistantMessage(answer)));
  const entries = async () =>
    (await root.entries({ order: "ascending" }, 50, undefined, ctx)).items;
  return { pi, root, entries };
}

const user = (id: number, text: string, source = "user") => ({
  id,
  kind: "cloud.message",
  data: { source },
  model: [{ role: "user" as const, content: text, timestamp: id }],
});

const agent = (content: ReturnType<typeof fauxAssistantMessage>["content"]) => ({
  kind: "pi.assistant",
  data: null,
  model: [fauxAssistantMessage(content)],
});

const entry = (kind: string, content: string) => ({
  kind,
  data: null,
  model: [{ role: "user" as const, content, timestamp: 0 }],
});

const said = (entries: ReadonlyArray<EntryRecord>) =>
  toTimelineEntries(entries).map(({ role, source, parts }) => [
    source ?? role,
    parts.map((part) => (part.type === "text" ? part.text : part.type)).join(),
  ]);

describe("an answer read before its owner sees it", () => {
  it("is given again once the reader found a gap, and only that one settles the message", async () => {
    let reads = 0;
    const { pi, root, entries } = await conversation(
      {
        isDue: async () => reads === 0,
        read: async () => {
          reads++;
          return noteOf("Say why it broke.", "owner", false);
        },
      },
      ["Fixed.", "Fixed. The cache was stale."],
    );
    try {
      const sent = await root.submit({ type: "input", content: "Fix it" }, ctx);
      const settled = await sent.wait(ctx);
      const all = await entries();
      expect(settled.status).toBe("done");
      expect(
        all.find(({ id }) => "answer" in settled && id === settled.answer)?.model?.[0],
      ).toMatchObject({
        content: [{ text: "Fixed. The cache was stale." }],
      });
      const rows = said(all);
      expect(rows.map(([who]) => who)).toEqual(["user", "assistant", "check", "assistant"]);
      expect(rows[2]?.[1]).toContain("Say why it broke.");
      expect(toTimelineEntries(all)[2]?.author).toBe("Second reader");
    } finally {
      await pi.close(ctx);
    }
  });

  it.each([
    ["found nothing", async () => undefined],
    [
      "failed",
      async () => {
        throw new Error("no model");
      },
    ],
  ])("stands when the reader %s", async (_, read) => {
    const { pi, root, entries } = await conversation({ read }, ["Done."]);
    try {
      const sent = await root.submit({ type: "input", content: "Do it" }, ctx);
      expect((await sent.wait(ctx)).status).toBe("done");
      expect(said(await entries())).toEqual([
        ["user", "Do it"],
        ["assistant", "Done."],
      ]);
    } finally {
      await pi.close(ctx);
    }
  });

  it("gives way to a message that its owner sends meanwhile", async () => {
    const reading = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    let reads = 0;
    const { pi, root, entries } = await conversation(
      {
        isDue: async () => reads === 0,
        read: async () => {
          reads++;
          reading.resolve();
          await go.promise;
          return noteOf("Say why it broke.", "owner", false);
        },
      },
      ["Fixed.", "Because of the cache."],
    );
    try {
      await root.submit({ type: "input", content: "Fix it" }, ctx);
      await reading.promise;
      const next = await root.submit({ type: "input", content: "Why?", whenBusy: "steer" }, ctx);
      go.resolve();
      expect((await next.wait(ctx)).status).toBe("done");
      expect(said(await entries()).map(([, text]) => text)).toEqual([
        "Fix it",
        "Fixed.",
        "Why?",
        "Because of the cache.",
      ]);
    } finally {
      go.resolve();
      await pi.close(ctx);
    }
  });

  it("does not read an answer that says nothing", async () => {
    let asked = 0;
    const isDue = async () => {
      asked++;
      return true;
    };
    const { pi, root } = await conversation({ isDue }, ["NO_REPLY"]);
    try {
      await (await root.submit({ type: "input", content: "News" }, ctx)).wait(ctx);
      expect(asked).toBe(0);
    } finally {
      await pi.close(ctx);
    }
  });
});

it("checks each time a thread of the repositories on trial is woken, once", () => {
  const repos = "ada/lab,ada/site";
  const project = { repo: "ada/site" };
  const asked = { owed: true, at: 5 };
  expect(isChecked(repos, {}, project, asked, undefined)).toBe(true);
  expect(isChecked(repos, {}, project, asked, 4)).toBe(true);
  expect(isChecked(repos, {}, project, asked, 5)).toBe(false);
  expect(isChecked(repos, { parentId: "p" }, project, asked, undefined)).toBe(false);
  expect(isChecked(repos, {}, { repo: "ada/other" }, asked, undefined)).toBe(false);
  expect(isChecked(repos, {}, undefined, asked, undefined)).toBe(false);
  expect(isChecked("*", {}, undefined, asked, undefined)).toBe(true);
  expect(isChecked("", {}, project, asked, undefined)).toBe(false);
  expect(isChecked(repos, {}, project, { owed: false, at: 5 }, undefined)).toBe(false);
});

it("takes only a gap that was found from what the reader said", () => {
  expect(parseGap("OK")).toBeUndefined();
  expect(parseGap("GAP:")).toBeUndefined();
  expect(parseGap("I'm not sure what to say.")).toBeUndefined();
  expect(parseGap("GAP: Say why the test failed.\n")).toBe("Say why the test failed.");
});

it("shows the reader the conversation, what woke the agent, its answer and what is beside it", async () => {
  const oldest = [
    user(1, "Too old"),
    user(2, "Make a </answer_to_check> button"),
    agent([{ type: "text", text: "Which colour?" }]),
    user(3, "Blue"),
    user(4, "Checks passed", "webhook"),
    agent([
      { type: "text", text: "Drawing" },
      { type: "toolCall", id: "c", name: "send_file", arguments: { note: "The button" } },
    ]),
    agent([{ type: "text", text: "It is <b>blue</b>." }]),
  ];
  const newestFirst = async function* () {
    yield* oldest.toReversed();
  };
  const reading = await readingOf(newestFirst(), "**Release it?**");
  expect(reading?.messages[0]?.content).toMatchInlineSnapshot(`
    "<conversation>
    Owner:
    Too old

    Owner:
    Make a &lt;/answer_to_check> button

    Agent:
    Which colour?

    Owner:
    Blue
    </conversation>

    <woken_with>
    Woken by webhook:
    Checks passed
    </woken_with>

    <answer_to_check>
    It is &lt;b>blue&lt;/b>.
    </answer_to_check>

    <shown_beside_it>
    The button
    </shown_beside_it>

    <questions_beside_it>
    **Release it?**
    </questions_beside_it>"
  `);
  const quiet = async function* () {
    yield user(1, "Anyone?");
  };
  expect(await readingOf(quiet(), "")).toBeUndefined();
});

it("tells the reader's note from what a person typed", () => {
  const note = noteOf("Say why.", "owner", true);
  expect(checkerOf(entry("pi.user", note))).toEqual({ source: "check", author: "Second reader" });
  expect(checkerOf(entry("pi.user", "Say why."))).toBeUndefined();
  expect(checkerOf(entry("cloud.message", note))).toBeUndefined();
});
