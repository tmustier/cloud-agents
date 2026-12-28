import { rowsOf, expandedCall } from "../clients/pi-roam/chat-model.ts";
import type { EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { imagesOf } from "../src/images";
import { applyTimelineEvent, IDLE, readTimelineEvents } from "../src/timeline";
import type { Timeline, TimelineEntry, TimelineEvent } from "../src/timeline";
import { formatDeliveredMessage, withoutFileList } from "../src/protocol";
import { TimelineFeed, toTimelineEntry, toTimelineEntries } from "../src/timeline-view";

type Source = Pick<EntryRecord, "kind" | "model" | "data"> & { id: number };

function user(id: number, text: string): Source {
  return {
    id,
    kind: "cloud.message",
    data: { source: "user", author: "ada" },
    model: [{ role: "user", content: text, timestamp: id }],
  };
}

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

function writing(text: string, output = "") {
  return {
    "pi.live": {
      run: {},
      generation: { message: { role: "assistant", content: [{ type: "text", text }] } },
      tools: [{ callId: "c1", name: "bash", status: "running", output }],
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
    const args = toTimelineEntry(calls, true);
    const output = toTimelineEntry(results, true);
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

    const full = toTimelineEntry(toolResult(4, long), true);
    expect(full?.clipped).toBeUndefined();
    expect(full?.parts[0]).toMatchObject({ text: long });
  });

  it("leaves out bookkeeping entries", () => {
    expect(toTimelineEntry({ id: 1, kind: "pi.system" })).toBeUndefined();
  });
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
    const event: TimelineEvent = { type: "snapshot", entries: [entry(1)], live: IDLE };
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
