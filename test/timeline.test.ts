import type { EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
  expandedCall,
  joinKnown,
  prepareTurns,
  rowsOf,
  withBeforePrompt,
  withPage,
  withStepPage,
  withTurns,
} from "../clients/pi-roam/shared/chat-model.ts";
import type { Known } from "../clients/pi-roam/shared/chat-model.ts";
import { imagesOf } from "../src/images";
import { applyTimelineEvent, IDLE, readTimelineEvents } from "../src/timeline";
import type { Timeline, TimelineEntry, TimelineEvent } from "../src/timeline";
import { formatDeliveredMessage, withoutFileList } from "../src/protocol";
import { earlierContext, earlierContextOf } from "../src/earlier-context";
import {
  TimelineFeed,
  toTimelineEntries,
  toTimelineEntry,
  toTimelinePage,
} from "../src/timeline-view";
import { endOf } from "../web/kept.ts";

type Source = Pick<EntryRecord, "kind" | "model" | "data"> & { id: number };

const answerEndedBy = (id: number, stopReason: "aborted" | "stop"): Source => ({
  id,
  kind: "pi.assistant",
  model: [
    {
      role: "assistant",
      api: "anthropic-messages",
      provider: "anthropic",
      model: "small",
      stopReason,
      timestamp: id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      content: [{ type: "text", text: "You said: half of" }],
    },
  ],
});

function user(id: number, text: string): Source {
  return {
    id,
    kind: "cloud.message",
    data: { source: "user", author: "ada" },
    model: [{ role: "user", content: text, timestamp: id }],
  };
}

it("keeps earlier turns by reference as the live answer and outstanding calls change", () => {
  const call = {
    type: "tool_call" as const,
    callId: "c",
    name: "bash",
    arguments: { command: "date" },
  };
  const entries: Array<TimelineEntry> = [
    { id: 1, role: "user", parts: [{ type: "text", text: "First" }] },
    {
      id: 2,
      role: "assistant",
      parts: [
        { type: "thinking", text: "considering" },
        { type: "text", text: "Done" },
      ],
    },
    { id: 3, role: "user", parts: [{ type: "text", text: "Again" }] },
    { id: 4, role: "assistant", parts: [call] },
    { id: 5, role: "user", parts: [{ type: "text", text: "Go on" }] },
    { id: 6, role: "assistant", parts: [], error: "trying again" },
  ];
  const draw = prepareTurns(entries, new Map());
  const before = draw(IDLE, false);
  expect(before.map((row) => row.kind).slice(0, 3)).toEqual(["message", "turn", "answer"]);
  for (const text of ["👍", "Here", "Here it is"]) {
    const live: Timeline["live"] = {
      ...IDLE,
      busy: true,
      tools: [{ name: "bash", callId: "c", status: "running", output: text }],
      partial: [call, { type: "text", text }],
    };
    const after = draw(live, true);
    expect(after).toEqual(withTurns(rowsOf(entries, live), true));
    for (const [index, row] of before.slice(0, 3).entries()) {
      expect(after[index]).toBe(row);
    }
  }
  expect(draw(IDLE, false)).toEqual(before);
});

it("keeps a withdrawn file and its sender without putting the message into model input", () => {
  const file = { id: "f", name: "menu.txt", contentType: "text/plain", size: 5 };
  expect(
    toTimelineEntry({
      id: 2,
      kind: "cloud.withdrawn",
      data: {
        author: "Ada",
        messageId: "m",
        source: "user",
        text: "Please review",
        at: 123,
        files: [file],
      },
    }),
  ).toMatchObject({
    source: "withdrawn",
    author: "Ada",
    messageId: "m",
    files: [file],
    parts: [{ type: "text", text: "Please review" }],
  });
});

function piInput(data: JsonObject, texts: Array<string>): Source {
  const content = texts.map((text) => ({ type: "text" as const, text }));
  return {
    id: 1,
    kind: "pi.harness.input",
    data,
    model: [{ role: "user", content, timestamp: 1 }],
  };
}

function toolResult(id: number, text: string, details: JsonObject = {}): Source {
  return {
    id,
    kind: "pi.tool_result",
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "edit",
        content: [{ type: "text", text }],
        isError: false,
        timestamp: id,
        details,
      },
    ],
  };
}

function view(entries: Array<Source>, docs: Record<string, JsonObject> = {}, before?: number) {
  return before === undefined ? { entries, docs } : { entries, docs, before };
}

function writing(text: string, output = "", name = "bash") {
  return {
    "pi.live": {
      run: {},
      generation: { message: { role: "assistant", content: [{ type: "text", text }] } },
      tools: [{ callId: "c1", name, status: "running", output }],
    },
  };
}

function entry(id: number): TimelineEntry {
  return { id, role: "user", parts: [{ type: "text", text: `m${id}` }] };
}

function follow(events: Array<TimelineEvent | undefined>): Timeline | undefined {
  return events.reduce<Timeline | undefined>(
    (state, event) => (event === undefined ? state : applyTimelineEvent(state, event)),
    undefined,
  );
}

const image = (data: string) => ({ type: "image" as const, mimeType: "image/png", data });

describe("timeline entries", () => {
  it("says which of its entry's pictures a tool returned, as `imagesOf` counts them", () => {
    const result = (id: string, content: Array<ReturnType<typeof image>>) => ({
      role: "toolResult" as const,
      toolCallId: id,
      toolName: "read",
      content,
      isError: false,
      timestamp: 1,
    });
    const source = {
      id: 1,
      kind: "pi.tool_result",
      model: [result("a", [image("0")]), result("b", []), result("c", [image("1"), image("2")])],
    };
    const parts = toTimelineEntry(source)?.parts ?? [];
    expect(parts.map((part) => (part.type === "tool_result" ? part.images : []))).toEqual([
      [0],
      undefined,
      [1, 2],
    ]);
    expect(imagesOf(source).map(({ data }) => data)).toEqual(["0", "1", "2"]);
  });

  it("shows what a person wrote in a Pi session, without Pi's sender block", () => {
    const author = { kind: "person", person: "p", name: "Ada" };
    expect(toTimelineEntry(piInput({ author }, ["<sender/>", "hi"]))?.parts).toEqual([
      { type: "text", text: "hi" },
    ]);
    expect(
      toTimelineEntry(
        piInput({ author, chat: { messages: 2 } }, ["<sender/>", "<chat>…</chat>", "hi"]),
      )?.parts,
    ).toEqual([{ type: "text", text: "hi" }]);
    expect(
      toTimelineEntry(
        piInput({ author, mentions: [{ blocks: 3 }, { blocks: 1 }] }, [
          "<sender/>",
          "see @a.txt and @b.txt",
          "<mention>",
          "a",
          "</mention>",
          "<mention/>",
        ]),
      )?.parts,
    ).toEqual([{ type: "text", text: "see @a.txt and @b.txt" }]);
  });

  it("keeps who sent a message", () => {
    expect(toTimelineEntry(user(3, "hi"))).toEqual({
      id: 3,
      role: "user",
      parts: [{ type: "text", text: "hi" }],
      source: "user",
      author: "ada",
      at: 3,
    });
  });

  it("marks an answer that a stop or a restart interrupted, and no other", () => {
    expect(toTimelineEntry(answerEndedBy(1, "aborted"))?.cut).toBe(true);
    expect(toTimelineEntry(answerEndedBy(2, "stop"))?.cut).toBeUndefined();
  });

  it("expands just the clipped sibling and leaves new live output and results current", () => {
    const long = "x".repeat(8001);
    const calls: Source = {
      id: 1,
      kind: "pi.assistant",
      model: [
        {
          role: "assistant",
          api: "anthropic-messages",
          provider: "anthropic",
          model: "small",
          stopReason: "toolUse",
          timestamp: 1,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          content: [
            { type: "toolCall", id: "c1", name: "edit", arguments: { content: long } },
            { type: "toolCall", id: "c2", name: "edit", arguments: { content: "short" } },
          ],
        },
      ],
    };
    const results: Source = {
      ...toolResult(2, long),
      model: [
        ...(toolResult(2, long).model ?? []),
        {
          role: "toolResult",
          toolCallId: "c2",
          toolName: "edit",
          content: [{ type: "text", text: "ok" }],
          isError: false,
          timestamp: 2,
        },
      ],
    };
    const short = toTimelineEntries([calls, results]);
    const [finished, sibling] = rowsOf(short, IDLE);
    expect(sibling).toMatchObject({ clippedIn: [] });
    expect(finished).toMatchObject({ clippedIn: [1, 2] });
    const args = toTimelineEntry(calls, "whole");
    const output = toTimelineEntry(results, "whole");
    if (!args || !output || finished?.kind !== "call") {
      throw new Error("Missing call");
    }
    for (const text of ["running", "more output"]) {
      const [live] = rowsOf(short.slice(0, 1), {
        ...IDLE,
        busy: true,
        tools: [{ name: "edit", callId: "c1", status: "running", output: text }],
      });
      if (live?.kind !== "call") {
        throw new Error("Missing live call");
      }
      expect(expandedCall(live, [args])).toMatchObject({
        arguments: { content: long },
        output: text,
        clippedIn: [],
      });
    }
    expect(expandedCall(finished, [args])).toMatchObject({ clippedIn: [2] });
    expect(expandedCall(finished, [args, output])).toMatchObject({
      arguments: { content: long },
      output: long,
      clippedIn: [],
    });
    expect(expandedCall(finished, [])).toEqual(finished);
    const [hidden] = rowsOf(
      toTimelineEntries([calls, toolResult(2, long, { patch: "small diff" })]),
      IDLE,
    );
    expect(hidden).toMatchObject({ clippedIn: [] });
    const [patch] = rowsOf(toTimelineEntries([calls, toolResult(2, "ok", { patch: long })]), IDLE);
    expect(patch).toMatchObject({ clippedIn: [2] });
  });

  it("carries an edit's patch and shortens long output unless asked for all of it", () => {
    const long = "x".repeat(20_000);
    const short = toTimelineEntry(toolResult(4, long, { patch: "--- a\n+++ b" }));
    const part = short?.parts[0];
    expect(short?.clipped).toBe(true);
    expect(part?.type === "tool_result" && part.patch).toBe("--- a\n+++ b");
    expect(part?.type === "tool_result" && part.text.length < 9000).toBe(true);

    const full = toTimelineEntry(toolResult(4, long), "whole");
    expect(full?.clipped).toBeUndefined();
    expect(full?.parts[0]).toMatchObject({ text: long });
  });

  it("leaves out bookkeeping entries", () => {
    expect(toTimelineEntry({ id: 1, kind: "pi.system" })).toBeUndefined();
  });
});

const sending = (args: Record<string, string>) =>
  view([], {
    "pi.live": {
      generation: {
        message: {
          content: [{ type: "toolCall", name: "agent_send", id: "1", arguments: args }],
        },
      },
    },
  });

describe("timeline feed", () => {
  it("carries a manual compaction failure across reconnects until a summary replaces it", () => {
    const feed = new TimelineFeed();
    const task = { taskId: 12, trigger: "manual" };
    const failed = view([], {
      "pi.live": { compactionFailure: { ...task, error: "Out of quota" } },
    });
    feed.snapshot(view([], { "pi.live": { compactions: [task] } }));
    const receipt = { ...IDLE, compactionFailure: "Out of quota" };
    expect(feed.next(failed)).toEqual({ type: "update", live: receipt });
    const restarted = new TimelineFeed();
    const recovered = restarted.snapshot(failed);
    expect(recovered.live).toEqual(receipt);
    const retry = restarted.next(
      view([], {
        "pi.live": {
          compactions: [{ ...task, taskId: 13 }],
          compactionFailure: { ...task, error: "Out of quota" },
        },
      }),
    );
    const summary = restarted.next(view([{ id: 7, kind: "pi.compaction" }]));
    expect(follow([recovered, retry, summary])).toMatchObject({
      entries: [{ role: "summary" }],
      live: IDLE,
    });
    expect(summary?.live).toEqual(IDLE);
  });

  it("does not report an automatic compaction as a failed manual request", () => {
    const failed = { taskId: 7, trigger: "threshold", error: "Out of quota" };
    expect(
      new TimelineFeed().snapshot(view([], { "pi.live": { compactionFailure: failed } })).live,
    ).toEqual(IDLE);
  });

  it("matches served pages across every cut, including a reconnect at a hidden record", () => {
    const log: Array<Source> = [
      user(2, "hello"),
      { id: 4, kind: "pi.system" },
      toolResult(5, "done"),
      { id: 6, kind: "pi.system" },
      { id: 7, kind: "pi.system" },
      { id: 8, kind: "cloud.stopped", data: { at: 8 } },
      user(10, "more"),
    ];
    const newest = log.toReversed();
    const all = toTimelineEntries(log);
    for (let cut = 0; cut <= log.length; cut++) {
      for (let start = 0; start < log.length; start++) {
        const feed = new TimelineFeed();
        const first = feed.snapshot(view(log.slice(0, cut)));
        const cursor = log[start - 1]?.id;
        const last = view(log.slice(start), {}, cursor);
        const reconnect = new TimelineFeed().snapshot(last);
        const page = toTimelinePage(newest, log.length - start);
        expect(reconnect).toMatchObject(page);
        for (const event of [feed.next(last), reconnect]) {
          const streamed = follow([first, event]);
          if (streamed === undefined) {
            throw new Error("Missing snapshot");
          }
          if (cursor === undefined || cursor <= (first.entries.at(-1)?.id ?? -1)) {
            expect(streamed.entries, `cut ${cut}, start ${start}`).toEqual(all);
          }
          let known: Known = streamed;
          while (known.earlier !== undefined) {
            const through = known.earlier;
            const older = toTimelinePage(
              newest.filter(({ id }) => id <= through),
              2,
            );
            expect(older.earlier ?? -1).toBeLessThan(through);
            known = withPage(known, older);
          }
          expect(known.entries, `cut ${cut}, start ${start}`).toEqual(all);
        }
      }
    }
  });

  it("reproduces a fresh live view for every pair of appends, replacements and resets", () => {
    const states = [
      view([]),
      view([], writing("")),
      view([], writing("ré", "🪴")),
      view([], writing("résumé", "🪴🪴")),
      view([], writing("résumé", "🪴🪴", "read")),
      view([], writing("résumé", "x".repeat(8001))),
      view([], { "pi.inbox": { items: [{ id: 1, mode: "steer", content: "next" }] } }),
    ];
    for (const before of states) {
      for (const after of states) {
        const feed = new TimelineFeed();
        const streamed = follow([feed.snapshot(before), feed.next(after)]);
        expect(streamed?.live).toEqual(new TimelineFeed().snapshot(after).live);
      }
    }
  });

  it("sends just the new argument characters to readers that can apply them, even with a large inbox", () => {
    const inbox = { items: [{ id: 1, mode: "steer", content: "next ".repeat(5000) }] };
    const call = (text: string, queue = inbox, name = "write") =>
      view([], {
        "pi.inbox": queue,
        "pi.live": {
          run: {},
          generation: {
            message: {
              content: [
                { type: "toolCall", name, id: "1", arguments: { path: "test", content: text } },
              ],
            },
          },
        },
      });
    const feed = new TimelineFeed(true);
    const original = feed.snapshot(call(""));
    let current: Timeline | undefined = applyTimelineEvent(undefined, original);
    const content = "abcdefgh🔵".repeat(800);
    let bytes = 0;
    for (let end = 40; end <= content.length; end += 40) {
      const event = feed.next(call(content.slice(0, end)));
      if (!event || event.type !== "update") {
        throw new Error("Expected argument update");
      }
      bytes += JSON.stringify(event).length;
      current = applyTimelineEvent(current, event);
      expect(current?.live.queued).toBe(original.live.queued);
    }
    expect(bytes).toBeLessThan(30_000);
    expect(current?.live).toEqual(new TimelineFeed().snapshot(call(content)).live);
    for (const replacement of [
      call(content + "!"),
      call("replacement"),
      call("replacement", { items: [] }),
      call("replacement", inbox, "edit"),
    ]) {
      const event = feed.next(replacement);
      expect(event?.live).toEqual(new TimelineFeed().snapshot(replacement).live);
    }
    const legacy = new TimelineFeed();
    legacy.snapshot(call(""));
    expect(legacy.next(call("x"))?.live).toEqual(new TimelineFeed().snapshot(call("x")).live);
  });

  it("replaces reordered arguments for both versions of the page, which show the first argument", () => {
    for (const reader of [new TimelineFeed(), new TimelineFeed(true)]) {
      reader.snapshot(sending({ id: "abc", text: "Hi" }));
      const event = reader.next(sending({ text: "Hi", id: "abc" }));
      const part = event?.live?.partial[0];
      expect(part?.type === "tool_call" && Object.keys(part.arguments)).toEqual(["text", "id"]);
    }
  });

  it("never applies an output twice when the provider repeated a call ID", () => {
    const before = writing("", "first");
    const after = writing("", "first!");
    for (const state of [before, after]) {
      state["pi.live"].tools.push({
        callId: "c1",
        name: "bash",
        status: "running",
        output: "other",
      });
    }
    for (const feed of [new TimelineFeed(), new TimelineFeed(true)]) {
      const streamed = follow([feed.snapshot(view([], before)), feed.next(view([], after))]);
      expect(streamed?.live.tools.map(({ output }) => output)).toEqual(["first!", "other"]);
    }
  });

  it("sends only the text added while an answer is written", () => {
    const feed = new TimelineFeed();
    const events = [
      feed.snapshot(view([user(1, "hi")], writing("Hel"))),
      feed.next(view([user(1, "hi")], writing("Hello", "a"))),
      feed.next(view([user(1, "hi")], writing("Hello", "a"))),
      feed.next(view([user(1, "hi"), toolResult(2, "done")])),
    ];
    expect(events[1]).toEqual({
      type: "update",
      append: [
        { to: "partial", index: 0, text: "lo" },
        { to: "tool", callId: "c1", text: "a" },
      ],
    });
    expect(events[2]).toBeUndefined();
    const streamed = follow(events.slice(0, 3));
    expect(streamed?.live.partial).toEqual([{ type: "text", text: "Hello" }]);
    expect(streamed?.live.tools[0]?.output).toBe("a");
    const done = follow(events);
    expect(done?.live).toEqual(IDLE);
    expect(done?.entries.map((item) => item.id)).toEqual([1, 2]);
  });

  it("starts over with a snapshot when the window moved past what was sent", () => {
    const feed = new TimelineFeed();
    feed.snapshot(view([user(1, "a")]));
    expect(feed.next(view([user(9, "b")], {}, 8))).toMatchObject({ type: "snapshot", earlier: 8 });
  });
});

describe("following a timeline", () => {
  it("keeps loaded history over a reconnect that connects to it, and drops it otherwise", () => {
    const start: Timeline = { entries: [entry(1), entry(2), entry(3)], live: IDLE };
    const connected = applyTimelineEvent(start, {
      type: "snapshot",
      entries: [entry(3), entry(4)],
      earlier: 2,
      live: IDLE,
    });
    expect(connected?.entries.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    expect(connected?.earlier).toBeUndefined();

    const gap = applyTimelineEvent(start, {
      type: "snapshot",
      entries: [entry(8)],
      earlier: 7,
      live: IDLE,
    });
    expect(gap).toEqual({ entries: [entry(8)], earlier: 7, live: IDLE });
  });

  it("reads events split anywhere, skips pings, and rejects unknown ones", async () => {
    const event = new TimelineFeed().snapshot(view([user(1, "résumé 🪴\nmore")]));
    const bytes = new TextEncoder().encode(
      `: ping\n\ndata: ${JSON.stringify(event)}\n\ndata: {"type":"other"}\n\n`,
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) {
          controller.enqueue(new Uint8Array([byte]));
        }
        controller.close();
      },
    });
    const events = readTimelineEvents(body);
    expect((await events.next()).value).toEqual(event);
    await expect(events.next()).rejects.toThrow("unknown timeline event");
  });
});

it("shows the files of a message, not what the model was told about them", () => {
  const files = [{ id: "f1", name: "a.png", contentType: "image/png", size: 3 }];
  const text = formatDeliveredMessage({
    owner: "ada",
    requester: "ada",
    author: "ada",
    source: "user",
    text: "Look at this",
    files,
  });
  expect(text).not.toContain("your sandbox");
  expect(
    withoutFileList(
      "Look at this\n\nAttached files (use read_file_ref with the fileId to inspect or save to your sandbox):\n- fileId=f1",
    ),
  ).toBe("Look at this");
  const entry = toTimelineEntry({
    id: 1,
    kind: "cloud.message",
    data: { source: "user", author: "ada", files },
    model: [
      {
        role: "user",
        content: [
          { type: "text", text },
          { type: "image", mimeType: "image/png", data: "AAAA" },
        ],
        timestamp: 1,
      },
    ],
  });
  expect(entry?.parts).toEqual([{ type: "text", text: "Look at this" }]);
  expect(entry?.files).toEqual(files);
});

it("tells which model and thinking level come next", () => {
  const agent = { model: { provider: "anthropic", modelId: "claude" }, thinkingLevel: "high" };
  const event = new TimelineFeed().snapshot(view([], { "pi.agent": agent }));
  expect(event.live).toMatchObject({ model: "anthropic/claude", thinking: "high" });
});

it("keeps a queued schedule wake distinct from something its owner wrote", () => {
  const wake = {
    id: 9,
    mode: "followUp",
    content: "Check tomorrow",
    entry: { kind: "cloud.message", data: { source: "schedule", author: "Schedule" } },
  };
  const { live } = new TimelineFeed().snapshot(view([], { "pi.inbox": { items: [wake] } }));
  expect(live.queued).toMatchObject([
    { source: "schedule", author: "Schedule", text: "Check tomorrow" },
  ]);
});

const personEntry = (id: number, text: string): TimelineEntry => ({
  id,
  role: "user",
  source: "user",
  author: "ada",
  parts: [{ type: "text", text }],
});

const replyEntry = (id: number, text: string): TimelineEntry => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
});

const toolEntry = (id: number): TimelineEntry => ({
  id,
  role: "tool",
  parts: [{ type: "tool_result", callId: `c${id}`, name: "read", text: "ok", isError: false }],
});

async function* entriesStream(items: ReadonlyArray<TimelineEntry>) {
  yield* items;
}

describe("earlier context for lengthy chats", () => {
  it("finds opening and cut-off prompt across 1-turn, multi-turn, clean boundary, scheduled and helper chats", async () => {
    const oneTurnOlder = [personEntry(1, "Start"), toolEntry(2), toolEntry(3)];
    let touchedStart = false;
    const oneTurn = await earlierContext(
      toolEntry(4),
      3,
      false,
      (async function* () {
        touchedStart = true;
        yield* oneTurnOlder;
      })(),
      entriesStream(oneTurnOlder.toReversed()),
    );
    expect(oneTurn).toEqual({
      prompt: personEntry(1, "Start"),
    });
    expect(touchedStart).toBe(false);
    expect(earlierContextOf(oneTurnOlder, toolEntry(4), false)).toEqual(oneTurn);

    const multiOlder = [
      personEntry(1, "First"),
      replyEntry(9, "Done 1"),
      personEntry(10, "Second"),
      toolEntry(11),
    ];
    const multi = await earlierContext(
      toolEntry(12),
      11,
      false,
      entriesStream(multiOlder),
      entriesStream(multiOlder.toReversed()),
    );
    expect(multi).toEqual({
      opening: personEntry(1, "First"),
      prompt: personEntry(10, "Second"),
      beforePrompt: 9,
    });
    expect(earlierContextOf(multiOlder, toolEntry(12), false)).toEqual(multi);

    const clean = await earlierContext(
      personEntry(12, "Ship it"),
      11,
      false,
      entriesStream(multiOlder),
      entriesStream(multiOlder.toReversed()),
    );
    expect(clean).toEqual({ opening: personEntry(1, "First") });
    expect(earlierContextOf(multiOlder, personEntry(12, "Ship it"), false)).toEqual(clean);

    const scheduledOlder: Array<TimelineEntry> = [
      personEntry(1, "Watch nightly"),
      replyEntry(2, "Watching"),
      { id: 3, role: "user", source: "schedule", parts: [{ type: "text", text: "Nightly check" }] },
      toolEntry(4),
    ];
    expect(earlierContextOf(scheduledOlder, toolEntry(5), false)).toEqual({
      opening: personEntry(1, "Watch nightly"),
    });

    const parentMsg: TimelineEntry = {
      id: 1,
      role: "user",
      source: "agent",
      author: "parent-1",
      parts: [{ type: "text", text: "Check tests" }],
    };
    expect(earlierContextOf([parentMsg, toolEntry(2)], toolEntry(3), true)).toEqual({
      prompt: parentMsg,
    });
  });

  it("loads earlier turns before a cut-off prompt and fills skipped steps without losing order", () => {
    const first = personEntry(1, "Start");
    const second = personEntry(20, "Follow-up");
    const initial: Known = {
      entries: [toolEntry(41), replyEntry(42, "Answer 2")],
      earlier: 40,
      opening: first,
      prompt: second,
      beforePrompt: 19,
    };

    const afterMessages = withBeforePrompt(initial, {
      entries: [replyEntry(19, "Answer 1")],
      earlier: 18,
      opening: first,
      prompt: first,
    });
    expect(afterMessages).toEqual({
      entries: [replyEntry(19, "Answer 1"), second, toolEntry(41), replyEntry(42, "Answer 2")],
      earlier: 18,
      opening: first,
      prompt: first,
      gaps: [{ after: 20, through: 40 }],
    });

    const reconnected = joinKnown(afterMessages, {
      entries: [replyEntry(42, "Answer 2"), personEntry(43, "Thanks")],
      earlier: 41,
      opening: first,
    });
    expect(reconnected.gaps).toEqual([{ after: 20, through: 40 }]);
    expect(reconnected.prompt).toEqual(first);
    expect(reconnected.entries.map((one) => one.id)).toEqual([19, 20, 41, 42, 43]);

    const halfGap = withStepPage(
      afterMessages,
      { entries: [toolEntry(31), toolEntry(40)], earlier: 30 },
      { after: 20, through: 40 },
    );
    expect(halfGap.entries.map((one) => one.id)).toEqual([19, 20, 31, 40, 41, 42]);
    expect(halfGap.gaps).toEqual([{ after: 20, through: 30 }]);

    const closedGap = withStepPage(
      halfGap,
      { entries: [second, toolEntry(21), toolEntry(30)], earlier: 19 },
      { after: 20, through: 30 },
    );
    expect(closedGap.entries.map((one) => one.id)).toEqual([19, 20, 21, 30, 31, 40, 41, 42]);
    expect(closedGap.gaps).toBeUndefined();

    const done = withStepPage(closedGap, { entries: [first, toolEntry(2)], earlier: undefined });
    expect(done).toEqual({
      entries: [
        first,
        toolEntry(2),
        replyEntry(19, "Answer 1"),
        second,
        toolEntry(21),
        toolEntry(30),
        toolEntry(31),
        toolEntry(40),
        toolEntry(41),
        replyEntry(42, "Answer 2"),
      ],
    });

    const topStepsClosed = withStepPage(initial, {
      entries: [replyEntry(19, "Answer 1"), second, toolEntry(30), toolEntry(40)],
      earlier: 18,
    });
    expect(topStepsClosed).toEqual({
      entries: [second, toolEntry(30), toolEntry(40), toolEntry(41), replyEntry(42, "Answer 2")],
      earlier: 19,
      opening: first,
    });
  });

  it("preserves opening and cut-off prompt when endOf trims a chat for device storage", () => {
    const big = "x".repeat(105_000);
    const trimmed = endOf({
      entries: [
        personEntry(1, "Opening brief"),
        replyEntry(2, "Answer 1"),
        personEntry(3, "Follow-up prompt"),
        replyEntry(4, big),
        toolEntry(5),
        replyEntry(6, "Final answer"),
      ],
    });
    expect(trimmed.entries.map((one) => one.id)).toEqual([5, 6]);
    expect(trimmed.earlier).toBe(4);
    expect(trimmed.opening).toEqual(personEntry(1, "Opening brief"));
    expect(trimmed.prompt).toEqual(personEntry(3, "Follow-up prompt"));
    expect(trimmed.beforePrompt).toBe(2);
  });
});

it("resumes over hidden records, reset and compaction with fresh live state before deltas", () => {
  const original = {
    entries: [entry(40), entry(43)],
    earlier: 39,
    opening: entry(2),
    prompt: entry(7),
    beforePrompt: 6,
    live: { ...IDLE, busy: true, queued: [{ id: 4, text: "old", steer: false }] },
    revision: "r",
  };
  const entries = [
    { id: 49, kind: "pi.system" },
    { id: 55, kind: "pi.compaction" },
    { id: 62, kind: "pi.reset" },
    { id: 63, kind: "cloud.withdrawn", data: { source: "user", text: "Withdrawn" } },
    user(89, "Next"),
    { id: 91, kind: "pi.system" },
  ];
  const feed = new TimelineFeed(true);
  const snapshot = {
    ...feed.snapshot(view(entries, writing("Again", "first"), 43), 43),
    revision: "r",
  };
  const resumed = applyTimelineEvent(original, snapshot);
  expect(resumed).toEqual({
    ...original,
    entries: [...original.entries, ...toTimelineEntries(entries)],
    live: new TimelineFeed().snapshot(view(entries, writing("Again", "first"))).live,
  });
  const next = view([...entries, user(95, "Hi")], writing("Again!", "first output"), 43);
  const delta = feed.next(next);
  expect(delta?.type).toBe("update");
  expect(delta && applyTimelineEvent(resumed, delta)).toEqual({
    ...original,
    entries: [...original.entries, ...toTimelineEntries(next.entries)],
    live: new TimelineFeed().snapshot(next).live,
  });
  expect(applyTimelineEvent(undefined, snapshot)).toBeUndefined();
  expect(applyTimelineEvent(resumed, snapshot)).toBeUndefined();
  expect(applyTimelineEvent({ ...original, revision: "other" }, snapshot)).toBeUndefined();
  const full = new TimelineFeed().snapshot(view([user(55, "Now")], {}, 43));
  expect(applyTimelineEvent(original, full)?.entries).toEqual(full.entries);
  expect(applyTimelineEvent(original, { ...full, revision: "new" })?.entries).toEqual(full.entries);
});
