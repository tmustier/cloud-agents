import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { scheduler } from "node:timers/promises";
import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { bridge, folder, freePort, memoryStore, received } from "./antigravity/run-bridge.ts";

function without(events: Array<JsonObject>): Array<JsonObject> {
  return events.map(({ seq: _seq, turn: _turn, ...rest }) => rest);
}

const TOOL = {
  name: "send_file",
  description: "Sends a file to the owner",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
};

describe("the bridge that tests run", () => {
  it("discards an unfinished memory upload when the machine stops", async () => {
    const store = await memoryStore();
    const url = new URL(store.env.BRIDGE_MEMORY_URL);
    const socket = connect(Number(url.port), url.hostname);
    socket.resume();
    socket.end(
      `PUT ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nContent-Length: 8\r\n\r\npart`,
    );
    await once(socket, "close");
    expect(store.copies()).toBe(0);
    expect((await fetch(url, { method: "PUT", body: "complete" })).status).toBe(204);
    expect(store.copies()).toBe(1);
  });

  it("is their own, also when another test took its port first", async () => {
    const other = await bridge(folder());
    const ports = [Number(new URL(other.url).port)];
    const own = await bridge(folder(), {}, async () => ports.shift() ?? (await freePort()));
    expect(own.url).not.toBe(other.url);
    await own.turn("one", "hi");
    await own.untilEnd();
    expect(await other.events()).toEqual([]);
    expect((await other.call("GET", "/health", undefined, own.token)).status).toBe(401);
  });
});

describe("the Antigravity bridge", () => {
  it("runs a whole turn: text, thoughts, a tool of agy's, a permission, usage, the end", async () => {
    const dir = folder();
    const { turn, untilEnd, call, token } = await bridge(dir);
    expect((await call("GET", "/health")).json).toEqual({
      agy: "0.0.0-stand-in",
      session: null,
      turn: null,
      options: null,
      known: [],
    });

    const answer = await turn(
      "one",
      [
        { thought: "Let me look." },
        { text: "Looking. " },
        {
          tool: {
            id: "t1",
            title: "ls",
            kind: "execute",
            input: { command: "ls" },
            output: "a\nb",
          },
        },
        { permission: true },
        { readFile: true },
        { usage: { inputTokens: 5, outputTokens: 2 } },
        { usage: { inputTokens: 1, outputTokens: 1 } },
        { text: "Done." },
      ],
      { model: "deep", effort: "high", instructions: "You run as a cloud agent." },
    );
    expect(answer).toEqual({ turn: "one", from: 0 });

    const events = await untilEnd();
    expect(events.map((event) => event["seq"])).toEqual(events.map((_, index) => index + 1));
    expect(events.every((event) => event["turn"] === "one")).toBe(true);
    const tool = { id: "t1", title: "ls", kind: "execute", input: { command: "ls" } };
    expect(without(events)).toEqual([
      { type: "thought", text: "Let me look." },
      { type: "text", text: "Looking. " },
      { type: "tool", ...tool, first: 3, status: "running" },
      { type: "tool", ...tool, first: 3, status: "done", output: "a\nb" },
      { type: "text", text: "permission: once" },
      { type: "text", text: "fs: -32601" },
      { type: "usage", used: 10, size: 100, usage: { inputTokens: 5, outputTokens: 2 } },
      { type: "usage", used: 10, size: 100, usage: { inputTokens: 1, outputTokens: 1 } },
      { type: "text", text: "Done." },
      {
        type: "end",
        stop: "end",
        used: 10,
        size: 100,
        usage: { inputTokens: 6, outputTokens: 3 },
      },
    ]);

    const [start] = received(dir, "started");
    expect(start?.params["argv"]).toEqual([
      "acp",
      "--dangerously-skip-permissions",
      "--log-file",
      join(dir, ".antigravity-bridge/agy-acp.log"),
    ]);
    expect(start?.params["proxy"]).toBe("http://127.0.0.1:7421");

    const [made] = received(dir, "session/new");
    expect(made?.params["cwd"]).toBe(dir);
    expect(made?.params["_meta"]).toEqual({
      antigravity: {
        eagerMcpServers: ["cloud"],
        systemPrompt: { append: "You run as a cloud agent." },
      },
    });
    expect(made?.params["mcpServers"]).toMatchObject([
      {
        type: "http",
        name: "cloud",
        headers: [{ name: "Authorization", value: expect.stringMatching(/^Bearer [0-9a-f]{48}$/) }],
      },
    ]);
    expect(JSON.stringify(made?.params["mcpServers"])).not.toContain(`Bearer ${token}`);
    expect(received(dir, "session/set_config_option").map((entry) => entry.params)).toEqual([
      { sessionId: "session-1", configId: "model", value: "deep" },
      { sessionId: "session-1", configId: "thought_level", value: "High" },
    ]);

    const health = (await call("GET", "/health")).json;
    expect(health).toMatchObject({ session: "session-1", turn: null });
    expect(health["options"]).toContainEqual({
      id: "model",
      current: "deep",
      values: [
        { value: "fast", name: "FAST" },
        { value: "deep", name: "DEEP" },
      ],
    });
  });

  it("changes nothing when the same turn is posted again", async () => {
    const dir = folder();
    const { turn, untilEnd, events } = await bridge(dir);
    const first = await turn("one", "hello");
    expect(await turn("one", "hello")).toEqual(first);
    const all = await untilEnd();
    expect(await turn("one", "hello")).toEqual(first);
    expect(without(all)).toEqual([
      { type: "text", text: "You said: hello" },
      { type: "end", stop: "end" },
    ]);
    expect(await events()).toEqual(all);
    expect(received(dir, "session/prompt")).toHaveLength(1);

    expect(await turn("two", "again")).toEqual({ turn: "two", from: 2 });
    await untilEnd(2);
    expect(received(dir, "session/new")).toHaveLength(1);
  });

  it("gives the events after a position, and waits for the next one", async () => {
    const { turn, events, until, untilEnd } = await bridge(folder());
    const before = Date.now();
    expect(await events(0, 150)).toEqual([]);
    expect(Date.now() - before).toBeGreaterThanOrEqual(140);

    const waiting = events(0, 10_000);
    await turn("one", [{ text: "a" }, { text: "b" }, { hold: true }, { text: "c" }]);
    expect((await waiting)[0]).toMatchObject({ seq: 1, type: "text", text: "a" });
    await until((event) => event["text"] === "b");
    expect(await events(1)).toEqual([{ seq: 2, turn: "one", type: "text", text: "b" }]);
    expect(await events(2)).toEqual([]);

    const next = events(2, 10_000);
    await turn("steer", [{ text: "steered" }]);
    expect((await next)[0]).toMatchObject({ seq: 3, text: "c" });
    await until((event) => event["text"] === "steered");
    await untilEnd();
  });

  it("serves our tools to agy and answers a call of one by what is posted", async () => {
    const dir = folder();
    const { turn, until, untilEnd, call } = await bridge(dir);
    await turn(
      "one",
      [{ tools: true }, { mcp: { name: "send_file", arguments: { path: "a.txt" } } }],
      {
        tools: [TOOL],
      },
    );
    const seen = await until((event) => event["type"] === "call");
    expect(without(seen)).toEqual([
      { type: "text", text: "tools: send_file" },
      { type: "call", id: "call-2", name: "send_file", arguments: { path: "a.txt" } },
    ]);
    expect((await call("GET", "/health")).json["turn"]).toBe("one");

    expect((await call("POST", "/results", { id: "no-such", text: "x" })).status).toBe(404);
    const delivered = { status: 200, json: { delivered: true } };
    expect(await call("POST", "/results", { id: "call-2", text: "Sent." })).toEqual(delivered);
    expect(await call("POST", "/results", { id: "call-2", text: "Twice." })).toEqual(delivered);
    const rest = await untilEnd(2);
    expect(without(rest)).toEqual([
      { type: "result", id: "call-2" },
      { type: "text", text: "tool said: Sent." },
      { type: "end", stop: "end" },
    ]);

    await turn("two", [{ mcp: { name: "send_file", arguments: {} } }], { tools: [TOOL] });
    const [again] = await until((event) => event["type"] === "call", 5);
    await call("POST", "/results", {
      id: again?.["id"] ?? "",
      text: "No such file",
      isError: true,
    });
    expect(without(await untilEnd(6))).toEqual([
      { type: "result", id: "call-6" },
      { type: "text", text: "tool failed: No such file" },
      { type: "end", stop: "end" },
    ]);
  });

  it("cancels a turn, closing what was open", async () => {
    const { turn, until, untilEnd, call } = await bridge(folder());
    await turn("one", [
      { tool: { id: "t1", title: "sleep", kind: "execute", input: { command: "sleep 99" } } },
      { mcp: { name: "send_file", arguments: {} } },
      { text: "never said" },
    ]);
    await until((event) => event["type"] === "call");
    expect((await call("POST", "/cancel")).status).toBe(200);
    expect((await call("POST", "/cancel")).status).toBe(200);
    const next = turn("two", "still there?");
    const read = await untilEnd();
    // The next turn may have begun by the time this is read.
    const events = read.slice(0, read.findIndex((event) => event["type"] === "end") + 1);
    expect(await call("POST", "/results", { id: "call-2", text: "Late." })).toEqual({
      status: 200,
      json: { delivered: false },
    });
    expect(without(events).slice(2)).toEqual([
      {
        type: "tool",
        id: "t1",
        first: 1,
        title: "sleep",
        kind: "execute",
        input: { command: "sleep 99" },
        status: "failed",
      },
      { type: "end", stop: "cancelled" },
    ]);
    expect(await next).toEqual({ turn: "two", from: events.length });
    expect(without(await untilEnd(events.length))).toEqual([
      { type: "text", text: "You said: still there?" },
      { type: "end", stop: "end" },
    ]);
    expect((await call("POST", "/cancel")).status).toBe(200);
  });

  it.each([
    ["with the turn", {}],
    ["at once", { STAND_IN_STEER: "early" }],
  ])("steers a running turn by a second prompt, which agy answers %s", async (_, env) => {
    const dir = folder();
    const { turn, until, untilEnd, events } = await bridge(dir, env);
    await turn("one", [{ text: "working" }, { hold: true }, { text: "back to work" }]);
    await until((event) => event["text"] === "working");
    expect(await turn("two", [{ text: "noted" }, { hold: true }])).toEqual({
      turn: "one",
      from: 1,
    });
    await until((event) => event["text"] === "noted");
    expect(await turn("two", "ignored")).toEqual({ turn: "one", from: 1 });
    expect(await turn("three", [{ text: "last" }])).toEqual({ turn: "one", from: 3 });
    const all = await untilEnd();
    expect(without(all)).toEqual([
      { type: "text", text: "working" },
      { type: "text", text: "back to work" },
      { type: "text", text: "noted" },
      { type: "text", text: "last" },
      { type: "end", stop: "end" },
    ]);
    expect(all.every((event) => event["turn"] === "one")).toBe(true);
    expect(await events()).toEqual(all);
    expect(received(dir, "session/prompt")).toHaveLength(3);
  });

  it("ends a turn the bridge was restarted in, keeps the events, and takes the session up again", async () => {
    const dir = folder();
    const first = await bridge(dir);
    await first.turn("one", [{ text: "before" }, { hold: true }]);
    const before = await first.until((event) => event["text"] === "before");
    await first.stopMachine();

    const second = await bridge(dir);
    const after = await second.events();
    expect(after).toEqual([
      ...before,
      {
        seq: 2,
        turn: "one",
        type: "end",
        stop: "error",
        error: "The bridge was restarted while this turn ran.",
        interrupted: true,
      },
    ]);
    expect(await second.turn("one", "ignored")).toEqual({ turn: "one", from: 0 });
    expect((await second.call("GET", "/health")).json).toMatchObject({ session: "session-1" });

    expect(await second.turn("two", "hello again", { history: "User: hi" })).toEqual({
      turn: "two",
      from: 2,
    });
    expect(without(await second.untilEnd(2))).toEqual([
      { type: "text", text: "You said: hello again" },
      { type: "end", stop: "end" },
    ]);
    expect(received(dir, "session/resume").map((entry) => entry.params["sessionId"])).toEqual([
      "session-1",
    ]);
    expect(received(dir, "session/new")).toHaveLength(1);
  });

  it("tells a new session the conversation so far when agy no longer has the old one", async () => {
    const dir = folder();
    const first = await bridge(dir);
    await first.turn("one", "hi", { history: "" });
    expect(without(await first.untilEnd())[0]).toEqual({ type: "text", text: "You said: hi" });
    await first.stopMachine();
    rmSync(join(dir, "sessions.json"));
    rmSync(join(dir, ".gemini"), { recursive: true });

    const second = await bridge(dir);
    await second.turn("two", "and now?", { history: "User: hi\nAssistant: You said: hi" });
    const [said] = without(await second.untilEnd(2));
    expect(said?.["text"]).toBe(
      "You said: This conversation began before this session. What was said so far:\n\n" +
        "User: hi\nAssistant: You said: hi\n\nThe message to answer now follows. | and now?",
    );
    expect((await second.call("GET", "/health")).json["session"]).toBe("session-1");
    expect(received(dir, "session/new")).toHaveLength(2);
  });

  it("loads the session when agy cannot resume, without repeating what it replays", async () => {
    const dir = folder();
    const first = await bridge(dir, { STAND_IN_NO_RESUME: "1" });
    await first.turn("one", "hi");
    await first.untilEnd();
    await first.stopMachine();

    const second = await bridge(dir, { STAND_IN_NO_RESUME: "1" });
    await second.turn("two", "more");
    expect(without(await second.untilEnd(2))).toEqual([
      { type: "text", text: "You said: more" },
      { type: "end", stop: "end" },
    ]);
    expect(received(dir, "session/load")).toHaveLength(1);
  });

  it("keeps agy to its sign-in's file once the desktop has a session bus", async () => {
    const dir = folder();
    writeFileSync(join(dir, "bus"), "");
    const { turn, untilEnd } = await bridge(dir, { XDG_RUNTIME_DIR: dir });
    await turn("one", "hi");
    expect((await untilEnd()).at(-1)).toMatchObject({ type: "end", stop: "end" });
  });

  it("runs a turn anew that failed before agy heard it, also after a restart", async () => {
    const dir = folder();
    writeFileSync(join(dir, "signed-out"), "");
    const first = await bridge(dir);
    await first.turn("one", "hi");
    await first.untilEnd();
    expect(await first.turn("one", "hi")).toEqual({ turn: "one~1", from: 1 });
    await first.untilEnd(1);
    first.child.kill();
    rmSync(join(dir, "signed-out"));
    const second = await bridge(dir);
    const again = { turn: "one~2", from: 2 };
    expect(await second.turn("one", "hi")).toEqual(again);
    expect(without(await second.untilEnd(2))).toEqual([
      { type: "text", text: "You said: hi" },
      { type: "end", stop: "end" },
    ]);
    expect(await second.turn("one", "hi")).toEqual(again);
  });

  it("ends the turn with agy's error: nobody signed in, a refusal, agy gone", async () => {
    const dir = folder();
    const signedOut = await bridge(dir, { STAND_IN_AUTH: "none" });
    await signedOut.turn("one", "hi");
    expect(without(await signedOut.untilEnd())).toEqual([
      {
        type: "end",
        stop: "error",
        error: "Authentication required",
        code: -32_000,
        unheard: true,
      },
    ]);

    const { turn, untilEnd } = await bridge(folder());
    await turn("one", [{ stop: "refusal" }]);
    expect(without(await untilEnd())).toEqual([{ type: "end", stop: "refused" }]);
    await turn("two", [{ fail: { code: -32_603, message: "Quota reached" } }]);
    expect(without(await untilEnd(1))).toEqual([
      { type: "end", stop: "error", error: "Quota reached", code: -32_603 },
    ]);
    await turn("three", [{ text: "about to go" }, { exit: true }]);
    expect(without(await untilEnd(2))).toEqual([
      { type: "text", text: "about to go" },
      { type: "end", stop: "error", error: "agy exited (1)" },
    ]);
    await turn("four", "back?");
    expect(without(await untilEnd(4))).toEqual([
      { type: "text", text: "You said: back?" },
      { type: "end", stop: "end" },
    ]);
    await turn("five", "hi", { model: "no-such-model" });
    expect(without(await untilEnd(6))).toEqual([
      {
        type: "end",
        unheard: true,
        stop: "error",
        error: 'agy does not offer model "no-such-model". It offers: fast, deep',
      },
    ]);
  });

  it("answers nothing without its token, and says what is wrong with a request", async () => {
    const { call } = await bridge(folder());
    const paths: Array<[string, string]> = [
      ["GET", "/health"],
      ["GET", "/events"],
      ["POST", "/turns"],
      ["POST", "/results"],
      ["POST", "/cancel"],
      ["POST", "/mcp"],
    ];
    for (const [method, path] of paths) {
      expect((await call(method, path, undefined, "another-token")).status).toBe(401);
    }
    expect((await call("POST", "/turns", { id: "one", tools: [] })).json).toEqual({
      error: "prompt must be a list of ACP content blocks",
    });
    expect((await call("GET", "/events?after=-1")).status).toBe(400);
    // BRIDGE_TOKEN is not accepted on /mcp, which uses a separate per-process MCP token.
    expect((await call("GET", "/mcp")).status).toBe(401);
    expect((await call("GET", "/nothing")).status).toBe(404);
  });

  it("emits step deltas for cumulative turnUsage and remainder from prompt result without double-counting", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    await turn("one", [
      {
        usage: {
          used: 11_752,
          size: 1_048_576,
          turnUsage: {
            inputTokens: 11_639,
            outputTokens: 113,
            cachedReadTokens: 0,
            totalTokens: 11_752,
          },
        },
      },
      {
        usage: {
          used: 17_482,
          size: 1_048_576,
          turnUsage: {
            inputTokens: 17_188,
            outputTokens: 406,
            cachedReadTokens: 11_639,
            totalTokens: 29_233,
          },
        },
      },
      {
        resultUsage: {
          inputTokens: 19_000,
          outputTokens: 506,
          cachedReadTokens: 28_639,
          totalTokens: 48_145,
        },
      },
      { text: "Done." },
    ]);
    const events = await untilEnd();
    expect(without(events)).toEqual([
      {
        type: "usage",
        used: 11_752,
        size: 1_048_576,
        usage: {
          inputTokens: 11_639,
          outputTokens: 113,
          cachedReadTokens: 0,
          totalTokens: 11_752,
        },
      },
      {
        type: "usage",
        used: 17_482,
        size: 1_048_576,
        usage: {
          inputTokens: 5549,
          outputTokens: 293,
          cachedReadTokens: 11_639,
          totalTokens: 17_481,
        },
      },
      { type: "text", text: "Done." },
      {
        type: "usage",
        used: 17_482,
        size: 1_048_576,
        usage: {
          inputTokens: 1812,
          outputTokens: 100,
          cachedReadTokens: 17_000,
          totalTokens: 18_912,
        },
      },
      {
        type: "end",
        stop: "end",
        used: 17_482,
        size: 1_048_576,
        usage: {
          inputTokens: 19_000,
          outputTokens: 506,
          cachedReadTokens: 28_639,
          totalTokens: 48_145,
        },
      },
    ]);
  });

  it("refreshes the agy session when instructions or tools change between turns", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    await turn("one", [{ tools: true }], {
      instructions: "Secrets: none",
      tools: [TOOL],
    });
    expect(without(await untilEnd())[0]).toEqual({ type: "text", text: "tools: send_file" });

    // Unchanged instructions and tools reuse the live session without restarting agy.
    await turn("two", [{ tools: true }], {
      instructions: "Secrets: none",
      tools: [TOOL],
    });
    await untilEnd(2);
    expect(received(dir, "session/resume")).toHaveLength(0);

    // Adding a tool or changing instructions restarts agy and resumes the same session.
    const extra = { name: "type_secret", description: "Types a secret", inputSchema: {} };
    await turn("three", [{ tools: true }], {
      instructions: "Secrets: CARD",
      tools: [TOOL, extra],
    });
    const third = await untilEnd(4);
    expect(without(third)[0]).toEqual({ type: "text", text: "tools: send_file, type_secret" });
    const resumed = received(dir, "session/resume");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.params["_meta"]).toMatchObject({
      antigravity: { systemPrompt: { append: "Secrets: CARD" } },
    });
  });

  it("emits minimal unified diffs with line numbers for edits and new files", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    const oldLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    const newLines = [...oldLines];
    newLines[6] = "line 7 changed";
    await turn("one", [
      {
        tool: {
          id: "e1",
          title: "Edit a.txt",
          kind: "edit",
          input: { Path: "/w/a.txt" },
          diff: { path: "/w/a.txt", oldText: oldLines.join("\n"), newText: newLines.join("\n") },
        },
      },
      {
        tool: {
          id: "w1",
          title: "Write b.txt",
          kind: "edit",
          input: { Path: "/w/b.txt", Content: "alpha\nbeta" },
          diff: { path: "/w/b.txt", oldText: "", newText: "alpha\nbeta" },
        },
      },
    ]);
    const done = (await untilEnd()).filter(
      (event) => event["type"] === "tool" && event["status"] === "done",
    );
    expect(done[0]?.["output"]).toBe(
      [
        "@@ -4,7 +4,7 @@ /w/a.txt",
        " line 4",
        " line 5",
        " line 6",
        "-line 7",
        "+line 7 changed",
        " line 8",
        " line 9",
        " line 10",
      ].join("\n"),
    );
    expect(done[1]?.["output"]).toBe(["@@ -0,0 +1,2 @@ /w/b.txt", "+alpha", "+beta"].join("\n"));
  });

  it("delivers image content blocks in MCP tool results and compacts via POST /compact", async () => {
    const dir = folder();
    const { turn, until, untilEnd, call } = await bridge(dir);
    expect((await call("POST", "/compact")).json).toEqual({ compacted: false });
    await turn("one", [{ mcp: { name: "send_file", arguments: {} } }], { tools: [TOOL] });
    await until((event) => event["type"] === "call");
    await call("POST", "/results", {
      id: "call-1",
      text: "shot",
      content: [
        { type: "text", text: "Screenshot" },
        { type: "image", data: "aW1n", mimeType: "image/png" },
      ],
    });
    const rest = await untilEnd(1);
    expect(without(rest)).toContainEqual({
      type: "text",
      text: "tool said: Screenshot | image:image/png:aW1n",
    });

    const compacted = await call("POST", "/compact");
    expect(compacted).toEqual({
      status: 200,
      json: { compacted: true, used: 500, size: 1_048_576 },
    });
    // Compaction output is not added to the turn event stream.
    expect((await call("GET", "/events?after=0&wait=0")).json["events"]).toHaveLength(4);
  });

  it("turns a lone zero-token location refusal banner into an unheard error and rebuilds the session", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    await turn("one", [
      { text: "\n⚠ This feature " },
      { text: "is not available in your location.\n" },
    ]);
    const failed = await untilEnd();
    expect(without(failed)).toEqual([
      {
        type: "end",
        stop: "error",
        error: "This feature is not available in your location.",
        unheard: true,
      },
    ]);

    // Retrying the same turn id runs the prompt anew on a fresh session.
    const retried = await turn("one", [{ text: "Back in London." }]);
    expect(retried["turn"]).not.toBe("one");
    expect(without(await untilEnd(Number(retried["from"])))).toEqual([
      { type: "text", text: "Back in London." },
      { type: "end", stop: "end" },
    ]);
    expect(received(dir, "session/new")).toHaveLength(2);

    // Real model answers quoting the banner or starting with ⚠ pass through untouched.
    const quoted = await turn("two", [
      { usage: { inputTokens: 10, outputTokens: 9 } },
      { text: "⚠ This feature is not available in your location." },
    ]);
    expect(without(await untilEnd(Number(quoted["from"])))).toContainEqual({
      type: "text",
      text: "⚠ This feature is not available in your location.",
    });
    const warning = await turn("three", [{ text: "⚠ Disk almost full." }]);
    expect(without(await untilEnd(Number(warning["from"])))).toEqual([
      { type: "text", text: "⚠ Disk almost full." },
      { type: "end", stop: "end", size: 100 },
    ]);
  });

  it("serializes POST /turns after an in-flight POST /compact and rejects concurrent compactions", async () => {
    const dir = folder();
    const { turn, untilEnd, call } = await bridge(dir, { STAND_IN_COMPACT_MS: "250" });
    await turn("seed", "hello");
    const seeded = await untilEnd();

    // Start compaction, then race a second /compact and a POST /turns against it.
    const compacting = call("POST", "/compact");
    await scheduler.wait(40);
    const overlapCompact = await call("POST", "/compact");
    expect(overlapCompact).toEqual({
      status: 409,
      json: { error: "Compaction is already running" },
    });

    let compactDone = false;
    const trackedCompact = compacting.then((res) => {
      compactDone = true;
      return res;
    });
    const afterCompact = turn("after", "serialized").then((entry) => ({
      entry,
      sawCompactDone: compactDone,
    }));

    const [compactResult, turnResult] = await Promise.all([trackedCompact, afterCompact]);
    expect(compactResult).toEqual({
      status: 200,
      json: { compacted: true, used: 500, size: 1_048_576 },
    });
    expect(turnResult.sawCompactDone).toBe(true);
    expect(turnResult.entry).toEqual({ turn: "after", from: seeded.length });
    expect(without(await untilEnd(seeded.length))).toEqual([
      { type: "text", text: "You said: serialized" },
      { type: "end", stop: "end", size: 1_048_576 },
    ]);

    // Compaction while a turn is running is still rejected with 409.
    await turn("busy", [{ text: "working" }, { hold: true }]);
    await scheduler.wait(40);
    expect(await call("POST", "/compact")).toEqual({
      status: 409,
      json: { error: "A turn is running" },
    });
    await call("POST", "/cancel");
    await untilEnd(seeded.length + 2);
  });
});
