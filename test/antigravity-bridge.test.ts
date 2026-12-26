import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

const BRIDGE = join(import.meta.dirname, "../src/antigravity/bridge.mjs");
const STAND_IN = join(import.meta.dirname, "antigravity/agy-stand-in.mjs");
const TOKEN = "a-token-for-the-test";

type Received = { method: string; params: JsonObject };

const started: Array<ChildProcess> = [];
const folders: Array<string> = [];

afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill("SIGKILL");
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("no port"));
        }
      });
    });
  });
}

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "antigravity-bridge-"));
  folders.push(made);
  return made;
}

async function bridge(dir: string, env: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn("node", [BRIDGE], {
    env: {
      ...process.env,
      BRIDGE_TOKEN: TOKEN,
      BRIDGE_PORT: String(port),
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_DIR: join(dir, "bridge"),
      BRIDGE_CWD: dir,
      AGY_BIN: STAND_IN,
      STAND_IN_DIR: dir,
      HTTPS_PROXY: "http://127.0.0.1:7421",
      ...env,
    },
    stdio: "inherit",
  });
  started.push(child);
  const url = `http://127.0.0.1:${port}`;

  async function call(method: string, path: string, body?: unknown, token = TOKEN) {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, json: text === "" ? {} : parseJsonObject(text) };
  }

  async function events(after = 0, wait = 0): Promise<Array<JsonObject>> {
    const { json } = await call("GET", `/events?after=${after}&wait=${wait}`);
    const list = json["events"];
    if (!Array.isArray(list)) {
      throw new TypeError("no events");
    }
    return list.filter(isJsonObject);
  }

  async function until(
    isThere: (event: JsonObject) => boolean,
    after = 0,
  ): Promise<Array<JsonObject>> {
    const seen: Array<JsonObject> = [];
    for (;;) {
      seen.push(...(await events(after + seen.length, 5000)));
      if (seen.some(isThere)) {
        return seen;
      }
    }
  }

  async function turn(id: string, steps: Array<JsonObject> | string, more: JsonObject = {}) {
    const text = typeof steps === "string" ? steps : JSON.stringify(steps);
    const { status, json } = await call("POST", "/turns", {
      id,
      prompt: [{ type: "text", text }],
      tools: [],
      ...more,
    });
    expect(status).toBe(200);
    return json;
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      const { json } = await call("GET", "/health");
      if (json["agy"] !== null) {
        break;
      }
    } catch (error) {
      if (attempt > 200) {
        throw error;
      }
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  return {
    child,
    call,
    events,
    until,
    turn,
    untilEnd: (after = 0) => until((event) => event["type"] === "end", after),
  };
}

function received(dir: string, method: string): Array<Received> {
  const file = join(dir, "received.jsonl");
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(parseJsonObject)
    .flatMap((entry) => {
      const { params } = entry;
      return entry["method"] === method && isJsonObject(params) ? [{ method, params }] : [];
    });
}

function without(events: Array<JsonObject>): Array<JsonObject> {
  return events.map(({ seq: _seq, turn: _turn, ...rest }) => rest);
}

const TOOL = {
  name: "send_file",
  description: "Sends a file to the owner",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
};

describe("the Antigravity bridge", () => {
  it("runs a whole turn: text, thoughts, a tool of agy's, a permission, usage, the end", async () => {
    const dir = folder();
    const { turn, untilEnd, call } = await bridge(dir);
    expect((await call("GET", "/health")).json).toEqual({
      agy: "0.0.0-stand-in",
      session: null,
      turn: null,
      options: null,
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
      { type: "tool", ...tool, status: "running" },
      { type: "tool", ...tool, status: "done", output: "a\nb" },
      { type: "text", text: "permission: once" },
      { type: "text", text: "fs: -32601" },
      { type: "text", text: "Done." },
      { type: "end", stop: "end", usage: { inputTokens: 6, outputTokens: 3 } },
    ]);

    const [start] = received(dir, "started");
    expect(start?.params["argv"]).toEqual([
      "acp",
      "--dangerously-skip-permissions",
      "--log-file",
      join(dir, "bridge/agy-acp.log"),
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
        headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }],
      },
    ]);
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
    expect((await call("POST", "/results", { id: "call-2", text: "Sent." })).status).toBe(200);
    expect((await call("POST", "/results", { id: "call-2", text: "Twice." })).status).toBe(200);
    const rest = await untilEnd(2);
    expect(without(rest)).toEqual([
      { type: "text", text: "tool said: Sent." },
      { type: "end", stop: "end" },
    ]);

    await turn("two", [{ mcp: { name: "send_file", arguments: {} } }], { tools: [TOOL] });
    const [again] = await until((event) => event["type"] === "call", 4);
    await call("POST", "/results", {
      id: again?.["id"] ?? "",
      text: "No such file",
      isError: true,
    });
    expect(without(await untilEnd(5))).toEqual([
      { type: "text", text: "tool failed: No such file" },
      { type: "end", stop: "end" },
    ]);
    expect((await call("POST", "/results", { id: "call-2", text: "Late." })).status).toBe(200);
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
    const events = await untilEnd();
    expect(without(events).slice(2)).toEqual([
      {
        type: "tool",
        id: "t1",
        title: "sleep",
        kind: "execute",
        input: { command: "sleep 99" },
        status: "failed",
      },
      { type: "end", stop: "cancelled" },
    ]);
    expect((await call("POST", "/cancel")).status).toBe(200);

    await turn("two", "still there?");
    expect(without(await untilEnd(events.length))).toEqual([
      { type: "text", text: "You said: still there?" },
      { type: "end", stop: "end" },
    ]);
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
    first.child.kill("SIGKILL");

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
    first.child.kill("SIGKILL");
    rmSync(join(dir, "sessions.json"));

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
    first.child.kill("SIGKILL");

    const second = await bridge(dir, { STAND_IN_NO_RESUME: "1" });
    await second.turn("two", "more");
    expect(without(await second.untilEnd(2))).toEqual([
      { type: "text", text: "You said: more" },
      { type: "end", stop: "end" },
    ]);
    expect(received(dir, "session/load")).toHaveLength(1);
  });

  it("ends the turn with agy's error: nobody signed in, a refusal, agy gone", async () => {
    const dir = folder();
    const signedOut = await bridge(dir, { STAND_IN_AUTH: "none" });
    await signedOut.turn("one", "hi");
    expect(without(await signedOut.untilEnd())).toEqual([
      { type: "end", stop: "error", error: "Authentication required", code: -32_000 },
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
    expect((await call("GET", "/mcp")).status).toBe(405);
    expect((await call("GET", "/nothing")).status).toBe(404);
  });
});
