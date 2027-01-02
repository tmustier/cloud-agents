import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { scheduler } from "node:timers/promises";
import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vite-plus/test";
import errors from "./antigravity/agy-errors.json" with { type: "json" };
import { bridge, folder, freePort, memoryStore, received } from "./antigravity/run-bridge.ts";

/** The events without their places, and without the check of their usage, which tests of their own look at. */
function without(events: Array<JsonObject>): Array<JsonObject> {
  return events.map(({ seq: _seq, turn: _turn, checked: _checked, ...rest }) => rest);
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

const ofSubagents = (events: Array<JsonObject>) =>
  events.flatMap(({ about, usage }) => (about === "subagents" ? [usage] : []));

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
      protocol: 2,
      isWarm: false,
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
      {
        type: "usage",
        used: 10,
        size: 100,
        usage: { inputTokens: 5, outputTokens: 2 },
        request: true,
      },
      {
        type: "usage",
        used: 10,
        size: 100,
        usage: { inputTokens: 1, outputTokens: 1 },
        request: true,
      },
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
      { type: "session", session: "resumed", agy: "the bridge started" },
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
    const [opened, said] = without(await second.untilEnd(2));
    expect(opened).toEqual({
      type: "session",
      session: "new",
      why: "agy could not take it up again: Session not found: session-1",
      agy: "the bridge started",
    });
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
      { type: "session", session: "resumed", agy: "the bridge started" },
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
      { type: "session", session: "resumed", agy: "agy exited (1)" },
      { type: "text", text: "You said: back?" },
      { type: "end", stop: "end" },
    ]);
    await turn("five", "hi", { model: "no-such-model" });
    expect(without(await untilEnd(7))).toEqual([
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
        request: true,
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
        request: true,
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
        about: "answer",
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

  it("counts each request of a steered turn once, as agy 1.6.7 gives a steering prompt a total of its own", async () => {
    const dir = folder();
    const { turn, until, untilEnd } = await bridge(dir, { STAND_IN_STEER: "first" });
    await turn("one", [{ request: { input: 12_000, output: 300, thought: 250 } }, { hold: true }]);
    await until((event) => event["type"] === "usage");
    await turn("two", [
      { request: { input: 2700, cached: 9800, output: 260, thought: 220 } },
      { request: { input: 2300, cached: 10_500, output: 400 } },
      { request: { input: 2700, cached: 10_800, output: 46 } },
      { text: "Done." },
    ]);
    const events = await untilEnd();
    const counted = events.filter((event) => event["type"] === "usage");
    expect(counted.map(({ usage, request }) => ({ usage, request }))).toEqual([
      {
        request: true,
        usage: {
          inputTokens: 12_000,
          outputTokens: 300,
          cachedReadTokens: 0,
          cachedWriteTokens: 0,
          thoughtTokens: 250,
          totalTokens: 12_300,
        },
      },
      {
        request: true,
        usage: {
          inputTokens: 2700,
          outputTokens: 260,
          cachedReadTokens: 9800,
          cachedWriteTokens: 0,
          thoughtTokens: 220,
          totalTokens: 12_760,
        },
      },
      {
        request: true,
        usage: {
          inputTokens: 2300,
          outputTokens: 400,
          cachedReadTokens: 10_500,
          cachedWriteTokens: 0,
          thoughtTokens: 0,
          totalTokens: 13_200,
        },
      },
      {
        request: true,
        usage: {
          inputTokens: 2700,
          outputTokens: 46,
          cachedReadTokens: 10_800,
          cachedWriteTokens: 0,
          thoughtTokens: 0,
          totalTokens: 13_546,
        },
      },
    ]);
    const end = events.at(-1);
    expect(end).toMatchObject({
      type: "end",
      stop: "end",
      usage: { inputTokens: 19_700, cachedReadTokens: 31_100, outputTokens: 1006 },
      checked: { requests: 4, agrees: true },
    });
  });

  it("adds what agy wrote down and did not tell, and says that the two disagree", async () => {
    const { turn, untilEnd } = await bridge(folder());
    await turn("one", [
      { request: { input: 100, output: 10, id: "r1" } },
      { stored: { input: 50, cached: 100, output: 5, id: "r2" } },
      { text: "ok" },
    ]);
    const events = await untilEnd();
    expect(events.filter((event) => event["about"] === "database")).toMatchObject([
      {
        usage: { inputTokens: 50, cachedReadTokens: 100, outputTokens: 5 },
      },
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "end",
      usage: { inputTokens: 150, cachedReadTokens: 100, outputTokens: 15 },
      checked: {
        requests: 2,
        agrees: false,
        streamRequests: 1,
        database: { inputTokens: 150, cachedReadTokens: 100, outputTokens: 15 },
        stream: { inputTokens: 100, cachedReadTokens: 0, outputTokens: 10 },
      },
    });
  });

  it("counts a request that agy keeps again as a try once, and a try of another response as one more", async () => {
    const { turn, untilEnd } = await bridge(folder());
    const same = { input: 100, output: 10, id: "a" };
    await turn("one", [{ request: { ...same, tries: [same] } }, { text: "ok" }]);
    const first = await untilEnd();
    expect(first.at(-1)?.["checked"]).toEqual({ requests: 1, agrees: true });
    await turn("two", [
      { request: { input: 120, output: 10, id: "b", tries: [{ input: 80, output: 3, id: "b0" }] } },
      { text: "ok" },
    ]);
    const second = await untilEnd(first.length);
    expect(second.at(-1)).toMatchObject({
      usage: { inputTokens: 200, outputTokens: 13 },
      checked: { requests: 2, agrees: false },
    });
  });

  it("tells a warm session what changed in its instructions and tools, without opening it again", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    await turn("one", [{ request: { input: 100, output: 1 } }, { tools: true }], {
      instructions: "# Rules\nBe brief.\n\n<secrets>\nNone\n</secrets>",
      tools: [TOOL],
    });
    const first = await untilEnd();
    const extra = { name: "type_secret", description: "Types a secret", inputSchema: {} };
    await turn("two", [{ tools: true }], {
      instructions: "# Rules\nBe brief.\n\n<secrets>\nCARD\n</secrets>",
      tools: [TOOL, extra],
    });
    const second = without(await untilEnd(first.length));
    expect(second[0]).toMatchObject({
      type: "session",
      session: "told",
      changed: ["instructions", "tools"],
      where: "<secrets>",
    });
    // The session keeps the tools it was opened with, and is told of the new one, which call_tool calls.
    expect(second[1]).toEqual({ type: "text", text: "tools: send_file" });
    const told = received(dir, "session/prompt").at(-1)?.params["prompt"];
    const text = JSON.stringify(told);
    expect(text).toContain("-None");
    expect(text).toContain("+CARD");
    expect(text).toContain("type_secret: Types a secret");
    expect(received(dir, "session/resume")).toHaveLength(0);
    expect(received(dir, "started")).toHaveLength(1);

    await turn("three", "again", {
      instructions: "# Rules\nBe brief.\n\n<secrets>\nCARD\n</secrets>",
      tools: [TOOL, extra],
    });
    const third = without(await untilEnd(first.length + second.length));
    expect(third.map(({ type }) => type)).toEqual(["text", "end"]);
    expect(JSON.stringify(received(dir, "session/prompt").at(-1)?.params["prompt"])).not.toContain(
      "changed since",
    );
  });

  it("takes a saved session up in a new agy as it was opened, and tells what changed since", async () => {
    const dir = folder();
    const first = await bridge(dir);
    const before = "# Rules\nBe brief.\n\n<secrets>\nNone\n</secrets>";
    await first.turn("one", [{ request: { input: 100, output: 1 } }], {
      instructions: before,
      tools: [TOOL],
    });
    const seen = (await first.untilEnd()).length;
    await first.stopMachine();

    const second = await bridge(dir);
    const extra = { name: "type_secret", description: "Types a secret", inputSchema: {} };
    const now = {
      instructions: "# Rules\nBe brief.\n\n<secrets>\nCARD\n</secrets>",
      tools: [TOOL, extra],
    };
    await second.turn("two", [{ tools: true }], now);
    const events = without(await second.untilEnd(seen));
    expect(events.slice(0, 2)).toEqual([
      {
        type: "session",
        session: "resumed",
        agy: "the bridge started",
        changed: ["instructions", "tools"],
        where: "<secrets>",
        bytes: expect.any(Number),
      },
      { type: "text", text: "tools: send_file" },
    ]);
    const resumed = received(dir, "session/resume");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.params["_meta"]).toMatchObject({
      antigravity: { systemPrompt: { append: before } },
    });
    const told = JSON.stringify(received(dir, "session/prompt").at(-1)?.params["prompt"]);
    expect(told).toContain("+CARD");
    expect(told).toContain("type_secret: Types a secret");

    await second.turn("three", "again", now);
    const third = without(await second.untilEnd(seen + events.length));
    expect(third.map(({ type }) => type)).toEqual(["text", "end"]);
    expect(JSON.stringify(received(dir, "session/prompt").at(-1)?.params["prompt"])).not.toContain(
      "changed since",
    );
  });

  it("takes a session up on another machine as it was opened, or with its changes once its cache is cold", async () => {
    const store = await memoryStore();
    const dir = folder();
    const first = await bridge(dir, store.env);
    await first.turn("one", [{ request: { input: 100, output: 1 } }], {
      instructions: "Secrets: none",
      tools: [TOOL],
    });
    await first.untilEnd();
    await vi.waitFor(() => expect(store.copies()).toBe(1), 5000);
    await first.stopMachine();
    store.replaceMachine(dir);

    const second = await bridge(dir, store.env);
    await second.turn("two", "same", { instructions: "Secrets: none", tools: [TOOL] });
    const same = without(await second.untilEnd());
    expect(same[0]).toEqual({ type: "session", session: "resumed", agy: "the bridge started" });
    expect(received(dir, "session/resume").at(-1)?.params["_meta"]).toMatchObject({
      antigravity: { systemPrompt: { append: "Secrets: none" } },
    });
    await vi.waitFor(() => expect(store.copies()).toBe(2), 5000);
    await second.stopMachine();
    store.replaceMachine(dir);

    const cold = await bridge(dir, { ...store.env, BRIDGE_COLD_AFTER_MS: "0" });
    await cold.turn("three", "changed", { instructions: "Secrets: CARD", tools: [TOOL] });
    expect(without(await cold.untilEnd())[0]).toEqual({
      type: "session",
      session: "resumed",
      agy: "the bridge started",
      changed: ["instructions"],
      where: "the start",
      why: "its cache had gone cold",
    });
    expect(received(dir, "session/resume").at(-1)?.params["_meta"]).toMatchObject({
      antigravity: { systemPrompt: { append: "Secrets: CARD" } },
    });
  });

  it("opens the session again in the same agy with changes once its cache has gone cold or it compacted", async () => {
    const dir = folder();
    const { turn, untilEnd, call } = await bridge(dir, { BRIDGE_COLD_AFTER_MS: "0" });
    await turn("one", [{ request: { input: 100, output: 1 } }], {
      instructions: "Secrets: none",
      tools: [TOOL],
    });
    const first = await untilEnd();
    const extra = { name: "type_secret", description: "Types a secret", inputSchema: {} };
    await turn("two", [{ tools: true }], { instructions: "Secrets: CARD", tools: [TOOL, extra] });
    const second = without(await untilEnd(first.length));
    expect(second.slice(0, 2)).toEqual([
      {
        type: "session",
        session: "applied",
        why: "its cache had gone cold",
        changed: ["instructions", "tools"],
        where: "the start",
      },
      { type: "text", text: "tools: send_file, type_secret" },
    ]);
    const resumed = received(dir, "session/resume");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.params["_meta"]).toMatchObject({
      antigravity: { systemPrompt: { append: "Secrets: CARD" } },
    });
    expect(received(dir, "started")).toHaveLength(1);

    const warm = await bridge(folder());
    await warm.turn("one", [{ request: { input: 100, output: 1 } }], { instructions: "A" });
    const seeded = await warm.untilEnd();
    expect((await warm.call("POST", "/compact")).status).toBe(200);
    await warm.turn("two", "hi", { instructions: "A\n\n<connectors>\nLinear\n</connectors>" });
    expect(without(await warm.untilEnd(seeded.length))).toContainEqual({
      type: "session",
      session: "applied",
      why: "agy compacted the conversation",
      changed: ["instructions"],
      where: "<connectors>",
    });
    expect((await call("GET", "/health")).json).toMatchObject({ protocol: 2, isWarm: false });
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
        failure: {
          message: "This feature is not available in your location.",
          unavailable: true,
        },
        unheard: true,
      },
    ]);

    // Retrying the same turn id runs the prompt anew on a fresh session.
    const retried = await turn("one", [{ text: "Back in London." }]);
    expect(retried["turn"]).not.toBe("one");
    expect(without(await untilEnd(Number(retried["from"])))).toEqual([
      {
        type: "session",
        session: "new",
        why: "agy said this feature is not available in its location",
      },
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
    const warning = await turn("three", [
      { request: { input: 10, output: 9 } },
      { text: "⚠ Disk almost full." },
    ]);
    expect(without(await untilEnd(Number(warning["from"])))).toContainEqual({
      type: "text",
      text: "⚠ Disk almost full.",
    });
  });

  it("ends a turn that agy closed on an error with why, and without agy's word about it", async () => {
    const { turn, untilEnd } = await bridge(folder());
    const shown =
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h49m10s.";
    await turn("limit", [{ error: { shown, payload: errors.limit } }]);
    const refused = await untilEnd();
    expect(without(refused)).toEqual([
      {
        type: "end",
        stop: "error",
        error: shown,
        failure: {
          message: shown,
          cause: `RESOURCE_EXHAUSTED (code 429): ${shown}`,
          http: 429,
          status: "RESOURCE_EXHAUSTED",
          reason: "QUOTA_EXHAUSTED",
          model: "gemini-4-neon-high",
          resetsAt: Date.parse("2027-01-02T09:23:10Z"),
        },
      },
    ]);

    const network = "There was a network issue connecting to the server, please try again.";
    await turn("cut", [
      { message: "step-3" },
      { request: { input: 196, output: 4 } },
      { text: "The Keeper" },
      { error: { payload: errors.cutOnce } },
      { error: { shown: network, payload: errors.cut } },
    ]);
    const cut = without(await untilEnd(refused.length));
    expect(cut.filter(({ type }) => type === "text")).toEqual([
      { type: "text", text: "The Keeper" },
    ]);
    expect(cut.at(-1)).toMatchObject({
      stop: "error",
      error: network,
      failure: {
        message: network,
        cause: expect.stringContaining("request failed: Post"),
        reached: true,
      },
    });
  });

  it("begins a new session after two turns whose answer broke off before a word", async () => {
    const { turn, untilEnd } = await bridge(folder());
    const cause = "stream reading error: unexpected EOF";
    const lost = { error: { shown: "The model did not respond.", cause } };
    await turn("one", [lost]);
    const one = await untilEnd();
    expect(one.at(-1)).toMatchObject({ stop: "error", failure: { cause } });
    expect(one.at(-1)?.["failure"]).not.toHaveProperty("stuck");
    await turn("two", [lost]);
    const two = await untilEnd(one.length);
    expect(two.at(-1)).toMatchObject({ failure: { stuck: true } });
  });

  it("keeps the CLI from running a slash command that a message only mentions", async () => {
    const dir = folder();
    const { turn, untilEnd } = await bridge(dir);
    await turn("one", [{ commands: ["plan", "goal"] }, { text: "ok" }]);
    const first = await untilEnd();
    const mention = "Use /plan or\n/goal now, not docs/plan, /planet, `/plan` or /other";
    await turn("two", mention);
    const second = await untilEnd(first.length);
    await turn("three", "/goal and /goal");
    await untilEnd(first.length + second.length);
    const asked = received(dir, "session/prompt").map(({ params }) => params["prompt"]);
    expect(asked.slice(1)).toEqual([
      [
        {
          type: "text",
          text: "Use /\u2060plan or\n/\u2060goal now, not docs/plan, /planet, `/plan` or /other",
        },
      ],
      [{ type: "text", text: "/goal and /\u2060goal" }],
    ]);
  });

  it("calls a command failed by its exit code, which the CLI calls completed", async () => {
    const { turn, untilEnd } = await bridge(folder());
    const ran = { title: "ls", kind: "execute", input: {}, output: "x" };
    await turn("one", [
      { tool: { id: "a", ...ran, exit: 1 } },
      { tool: { id: "b", ...ran, exit: 0 } },
      { text: "ok" },
    ]);
    const tools = (await untilEnd()).filter(({ type }) => type === "tool");
    expect(tools.findLast(({ id }) => id === "a")).toMatchObject({ status: "failed" });
    expect(tools.findLast(({ id }) => id === "b")).toMatchObject({ status: "done" });
  });

  it("counts what the CLI's subagents used, once, and what they are still at later", async () => {
    const { turn, untilEnd } = await bridge(folder());
    const request = { request: { input: 100, output: 10, id: "r1" } };
    await turn("one", [
      request,
      { subagent: { id: "child", requests: [{ input: 50, output: 5 }], running: { input: 9 } } },
      { subagent: { id: "grandchild", parent: "child", requests: [{ input: 7, output: 1 }] } },
      { subagent: { id: "stranger", parent: "another", requests: [{ input: 1000 }] } },
      { text: "ok" },
    ]);
    const first = await untilEnd();
    expect(ofSubagents(first)).toMatchObject([{ inputTokens: 57, outputTokens: 6 }]);
    expect(first.at(-1)).toMatchObject({ checked: { requests: 1, agrees: true } });
    await turn("two", [
      { subagent: { id: "child", requests: [{ input: 20, output: 2 }] } },
      { text: "ok" },
    ]);
    const second = await untilEnd(first.length);
    expect(ofSubagents(second)).toMatchObject([{ inputTokens: 20, outputTokens: 2 }]);
    await turn("three", [{ text: "ok" }]);
    expect(ofSubagents(await untilEnd(first.length + second.length))).toEqual([]);
  });

  it("gives a session taken up again its model anew, and asks the CLI about one it does not list", async () => {
    const dir = folder();
    const env = { STAND_IN_NEW_MODEL: "newest" };
    const before = await bridge(dir, env);
    const models = () =>
      received(dir, "session/set_config_option").flatMap(({ params }) =>
        params["configId"] === "model" ? [params["value"]] : [],
      );
    await before.turn("one", "hi", { model: "fast" });
    let seen = (await before.untilEnd()).length;
    await before.turn("two", "hi", { model: "fast" });
    seen += (await before.untilEnd(seen)).length;
    expect(models()).toEqual(["fast"]);
    await before.stopMachine();
    const { turn, untilEnd } = await bridge(dir, env);
    await turn("three", "hi", { model: "fast" });
    seen += (await untilEnd(seen)).length;
    expect(models()).toEqual(["fast", "fast"]);
    await turn("four", "hi", { model: "newest" });
    const listed = await untilEnd(seen);
    expect(listed.at(-1)).toMatchObject({ stop: "end" });
    await turn("five", "hi", { model: "none" });
    expect((await untilEnd(seen + listed.length)).at(-1)).toMatchObject({
      stop: "error",
      error: expect.stringContaining('agy does not offer model "none"'),
    });
  });

  it("counts a turn that went on after an error as one that went well", async () => {
    const { turn, untilEnd } = await bridge(folder());
    await turn("one", [
      { error: { payload: errors.cutOnce } },
      { error: { shown: "There was a network issue connecting to the server, please try again." } },
      { message: "step-9" },
      { request: { input: 10, output: 2 } },
      { text: "Done." },
    ]);
    const events = without(await untilEnd());
    expect(events.filter(({ type }) => type === "text")).toEqual([{ type: "text", text: "Done." }]);
    expect(events.at(-1)).toMatchObject({ type: "end", stop: "end" });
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
      {
        type: "usage",
        usage: {
          inputTokens: 300,
          outputTokens: 60,
          cachedReadTokens: 900,
          cachedWriteTokens: 0,
          totalTokens: 1260,
        },
        request: true,
        about: "compaction",
      },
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
