import type { Message } from "@earendil-works/pi-ai";
import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { parseEvent } from "../src/antigravity/bridge-client.ts";
import {
  answerContent,
  formatPlace,
  historyText,
  roomBefore,
  isOwnAccount,
  parsePlace,
  promptOf,
  shownStep,
  standingOf,
} from "../src/antigravity/conversation.ts";
import { BridgeMachine } from "../src/antigravity/machine.ts";
import type { KeptBridge } from "../src/antigravity/machine.ts";
import {
  offeredIn,
  planModels,
  printedModels,
  sharedPlan,
  withContextWindow,
} from "../src/antigravity/models.ts";
import { usageOf } from "../src/antigravity/provider.ts";
import { readPlan } from "../src/plan.ts";
import { modelOptions } from "../src/models.ts";

const user = (content: string, timestamp = 1): Message => ({ role: "user", content, timestamp });
const answer = (provider: string, text: string, responseId = ""): Message => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "x",
  provider,
  model: "m",
  responseId,
  usage: usageOf({}),
  stopReason: "stop",
  timestamp: 1,
});

const step = (more: JsonObject) => {
  const event = parseEvent({
    seq: 1,
    turn: "a",
    type: "tool",
    id: "t",
    first: 1,
    title: "T",
    kind: "other",
    input: {},
    status: "running",
    ...more,
  });
  if (event?.type !== "tool") {
    throw new Error("not a step");
  }
  return event;
};

function machine(said: Array<string>, duringStart?: (ticket: string) => void) {
  let kept: KeptBridge | undefined;
  const ran: Array<Record<string, string>> = [];
  const asked: Array<string> = [];
  let health: JsonObject | undefined;
  const bridge = new BridgeMachine({
    visit: async (_port, request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`);
      return health === undefined ? undefined : Response.json(health);
    },
    run: async (_script, env) => {
      ran.push(env);
      duringStart?.(env["AGY_START"] ?? "");
      return said.shift() ?? "";
    },
    used: () => {},
    kept: {
      get: () => kept,
      put: (next) => {
        kept = next;
      },
    },
  });
  return {
    bridge,
    ran,
    asked,
    kept: () => kept,
    keep: (change: Partial<KeptBridge>) => {
      if (kept !== undefined) {
        kept = { ...kept, ...change };
      }
    },
    answers: (with_: JsonObject | undefined) => {
      health = with_;
    },
  };
}

describe("the bridge on an agent's machine", () => {
  it("consumes a sign-in ticket once during startup and drops unused tickets even on failure", async () => {
    const other = machine([]);
    const issued: Array<string> = [];
    const { bridge } = machine(["OK"], (ticket) => {
      issued.push(ticket);
      expect(ticket).not.toBe("");
      expect(other.bridge.consumeSignInTicket(ticket)).toBe(false);
      expect(bridge.consumeSignInTicket("wrong")).toBe(false);
      if (issued.length === 1) {
        expect(bridge.consumeSignInTicket(ticket)).toBe(true);
        expect(bridge.consumeSignInTicket(ticket)).toBe(false);
      } else {
        throw new Error("startup interrupted");
      }
    });
    await bridge.bridge();
    await expect(bridge.bridge()).rejects.toThrow("startup interrupted");
    expect(new Set(issued).size).toBe(2);
    for (const ticket of issued) {
      expect(bridge.consumeSignInTicket(ticket)).toBe(false);
    }
  });

  it("is started once, with a token of its own, and used for as long as it answers", async () => {
    const { bridge, ran, kept, answers } = machine(["OK\n"]);
    answers({ turn: null });
    const [one, other] = await Promise.all([bridge.bridge(), bridge.bridge()]);
    expect(one.epoch).toBe(other.epoch);
    expect(ran).toHaveLength(1);
    expect(ran[0]).toMatchObject({ BRIDGE_TOKEN: kept()?.token, BRIDGE_KEPT: "" });
    expect(ran[0]?.["BRIDGE_SOURCE"]).toContain("agy acp");
    expect((await bridge.bridge()).epoch).toBe(one.epoch);
    expect(ran).toHaveLength(1);
    expect(bridge.known(one.epoch)?.epoch).toBe(one.epoch);
    expect(bridge.known("0")).toBeUndefined();
  });

  it("is not started over one that only did not answer in time, but over one that is gone", async () => {
    const { bridge, ran, kept } = machine(["OK", "RUNNING", "OK"]);
    const { epoch } = await bridge.bridge();
    const token = kept()?.token;
    expect((await bridge.bridge()).epoch).toBe(epoch);
    expect(ran[1]?.["BRIDGE_KEPT"]).toBe(token);
    expect((await bridge.bridge()).epoch).not.toBe(epoch);
  });

  it("is replaced for a new sign-in and by newer code, but not while a turn runs", async () => {
    const { bridge, ran, answers, keep } = machine(["OK", "OK", "OK"]);
    await bridge.bridge();
    answers({ turn: "one" });
    keep({ version: "older" });
    await bridge.bridge();
    expect(ran).toHaveLength(1);
    answers({ turn: null });
    await bridge.bridge();
    expect(ran).toHaveLength(2);
    bridge.signInAgain();
    await bridge.bridge();
    expect(ran).toHaveLength(3);
    expect(ran.map((env) => env["BRIDGE_KEPT"])).toEqual(["", "", ""]);
  });

  it("says why it could not be started", async () => {
    const { bridge, kept } = machine([
      "FAILED The Antigravity CLI could not be installed: no disk",
    ]);
    await expect(bridge.bridge()).rejects.toThrow("could not be installed: no disk");
    expect(kept()).toBeUndefined();
  });

  it("cancels only a turn that is open", async () => {
    const { bridge, asked, answers } = machine(["OK"]);
    expect(bridge.phase).toEqual({ kind: "idle" });
    await bridge.bridge();
    answers({});
    await bridge.stopTurn();
    expect(asked).toEqual([]);
    bridge.opened("one");
    expect(bridge.phase).toEqual({ kind: "open", turn: "one" });
    await bridge.stopWith(Promise.resolve());
    expect(asked).toEqual(["POST /cancel"]);
    expect(bridge.openTurn).toBeUndefined();
    expect(bridge.phase).toEqual({ kind: "idle" });
  });

  it("does not invalidate an in-flight boot's sign-in ticket when stopWith runs concurrently", async () => {
    let kept: KeptBridge | undefined;
    const started = Promise.withResolvers<void>();
    const finishBoot = Promise.withResolvers<string>();
    let issuedTicket = "";
    const machineUnderTest = new BridgeMachine({
      visit: async () => undefined,
      run: async (_script, env) => {
        issuedTicket = env["AGY_START"] ?? "";
        started.resolve();
        return finishBoot.promise;
      },
      used: () => {},
      kept: {
        get: () => kept,
        put: (next) => {
          kept = next;
        },
      },
    });

    const booting = machineUnderTest.bridge();
    await started.promise;
    expect(machineUnderTest.phase).toEqual({ kind: "booting" });
    expect(issuedTicket).not.toBe("");

    await machineUnderTest.stopWith(Promise.resolve());
    expect(machineUnderTest.phase).toEqual({ kind: "booting" });
    expect(machineUnderTest.consumeSignInTicket(issuedTicket)).toBe(true);
    expect(machineUnderTest.consumeSignInTicket(issuedTicket)).toBe(false);

    finishBoot.resolve("OK");
    await booting;
    expect(machineUnderTest.phase).toEqual({ kind: "idle" });
  });
});

describe("an Antigravity plan's models", () => {
  it("are read from what the CLI printed, then from what a session offers", () => {
    expect(
      printedModels(
        "Available models:\n* gemini-3.5-pro  Gemini 3.5 Pro\n  Claude Opus 5.5 (current)\n",
      ),
    ).toEqual([
      { id: "gemini-3.5-pro", name: "Gemini 3.5 Pro" },
      { id: "Claude Opus 5.5", name: "Claude Opus 5.5" },
    ]);
    // As agy 1.6.4 printed them.
    expect(
      printedModels(
        [
          "Fetching available models...",
          "gemini-4-neon-high\tGemini Neon (High)",
          "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
          "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
          "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
        ].join("\n"),
      ),
    ).toEqual([
      { id: "gemini-4-neon", name: "Gemini Neon" },
      { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    ]);
    const plan = offeredIn([
      { id: "model", values: [{ value: "m1", name: "Model 1" }] },
      {
        id: "thought_level",
        values: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
    ]);
    expect(plan).toEqual({ models: [{ id: "m1", name: "Model 1" }], efforts: ["low", "high"] });
    expect(offeredIn([])).toBeUndefined();
    const options = modelOptions(new Set(["antigravity"]), plan, []);
    expect(options).toEqual([
      expect.objectContaining({ id: "antigravity/default", thinking: ["low", "high"] }),
      expect.objectContaining({ id: "antigravity/m1", provider: "Google Antigravity" }),
    ]);
    expect(modelOptions(new Set(["antigravity"]), undefined, [])).toEqual([]);
    expect(planModels({ models: [] }, "new").map(({ id }) => id)).toEqual(["default", "new"]);

    // Per-model context window and efforts are preserved across updates.
    const sized = withContextWindow(plan!, "m1", 1_048_576);
    const updated = offeredIn(
      [
        {
          id: "model",
          current: "m2",
          values: [
            { value: "m1", name: "Model 1" },
            { value: "m2", name: "Model 2" },
          ],
        },
        { id: "thought_level", values: [{ value: "medium", name: "Medium" }] },
      ],
      sized,
    );
    const listed = modelOptions(new Set(["antigravity"]), updated, []);
    expect(listed.find((one) => one.id === "antigravity/m1")).toMatchObject({
      contextWindow: 1_048_576,
    });
    expect(listed.find((one) => one.id === "antigravity/m2")).toMatchObject({
      thinking: ["medium"],
      contextWindow: 1_048_576,
    });
  });
});

const listed = (steps: Array<JsonObject>) =>
  step({ title: "Run update_steps", kind: "other", input: { steps } });

const titled = (title: string, input: JsonObject) =>
  shownStep(step({ title, kind: "other", input })).arguments["title"];

it("keeps the models all agents share when one that knows none learns a context window", () => {
  const offered = { models: [{ id: "gemini", name: "Gemini" }] };
  expect(withContextWindow(sharedPlan(offered, ""), "gemini", 500)).toEqual({
    models: [{ id: "gemini", name: "Gemini", contextWindow: 500 }],
    contextWindow: 500,
  });
  expect(sharedPlan({ models: [], contextWindow: 500 }, "gemini  Gemini\n")).toEqual({
    contextWindow: 500,
    models: [{ id: "gemini", name: "Gemini" }],
  });
});

describe("the conversation, for the CLI", () => {
  it("stands where the CLI's last message says", () => {
    const place = { epoch: "a1", turn: "m-1/x", seq: 7 };
    expect(parsePlace(formatPlace(place))).toEqual(place);
    const summary = user(
      "The conversation history before this point was compacted into the following summary: x",
    );
    expect(standingOf([summary, user("hi")])).toMatchObject({
      place: undefined,
      asked: [user("hi")],
      earlier: [summary],
    });
    const own = answer("antigravity", "One", formatPlace(place));
    const other = answer("anthropic", "Two");
    expect(standingOf([user("a"), own, user("b"), other, user("c")])).toEqual({
      place,
      results: [],
      missed: [user("b"), other],
      asked: [user("c")],
      earlier: [user("a"), own, user("b"), other],
    });
  });

  it("is told from its end when it is long", () => {
    const text = historyText(
      [user("first"), answer("anthropic", "x".repeat(50)), user("last")],
      90,
    );
    expect(text).toMatch(/^\(What was said before is left out here\.\)[\s\S]*x{50}[\s\S]*last$/);
  });

  it("leaves room for the message to answer in what the CLI reads of a prompt", () => {
    // It keeps the first 192,000 bytes, so what it was asked last was cut off behind a long history.
    const asked = "£".repeat(5000);
    const history = historyText(
      Array.from({ length: 400 }, (_, index) => user(`${index} ${"–".repeat(1000)}`)),
      roomBefore([asked]),
    );
    expect(history).toContain("399 –");
    const bytes = Buffer.byteLength(history + asked);
    expect(bytes).toBeGreaterThan(180_000);
    expect(bytes).toBeLessThan(186_000);
    expect(roomBefore(["x".repeat(300_000)])).toBe(0);
  });

  it("shows a step as the tool that does the same", () => {
    expect(shownStep(step({ kind: "execute", input: { CommandLine: "ls" } }))).toEqual({
      name: "bash",
      arguments: { command: "ls" },
    });
    expect(shownStep(step({ kind: "edit", input: { TargetFile: "/a" } }))).toEqual({
      name: "edit",
      arguments: { path: "/a", edits: [] },
    });
    expect(shownStep(step({ kind: "execute", title: "Run it" }))).toEqual({
      name: "antigravity",
      arguments: { title: "Run it" },
    });
    // As agy 1.6.4 sent them.
    const command = step({
      title: "uname -sr",
      kind: "execute",
      input: { CommandLine: "uname -sr", WaitMsBeforeAsync: 5000, toolSummary: "Run uname" },
    });
    expect(shownStep(command)).toEqual({
      name: "bash",
      arguments: { command: "uname -sr", doing: "Run uname" },
    });
    const edit = step({
      title: "File note.txt",
      kind: "edit",
      input: { Path: "/w/note.txt", Replacement: "goodbye", Target: "hello" },
    });
    expect(shownStep(edit)).toEqual({
      name: "edit",
      arguments: { path: "/w/note.txt", edits: [] },
    });
    const write = step({
      title: "File note.txt",
      kind: "edit",
      input: { Path: "/w/note.txt", Content: "hello", Overwrite: true },
    });
    expect(shownStep(write)).toEqual({
      name: "write",
      arguments: { path: "/w/note.txt", content: "hello" },
    });
    const search = step({
      title: '"Node LTS" on Web',
      kind: "search",
      input: { query: "Node LTS" },
    });
    expect(shownStep(search)).toMatchObject({ name: "antigravity" });
    const own = step({
      title: "Run mcp_cloud_agents_list",
      kind: "other",
      input: { toolSummary: "List cloud agents" },
    });
    expect(isOwnAccount(own, new Set(["agents_list"]))).toBe(true);
    const names = new Set(["agent_send"]);
    expect(isOwnAccount(step({ title: "mcp_cloud_agent_send" }), names)).toBe(true);
    expect(isOwnAccount(step({ input: { server: "cloud", tool: "agent_send" } }), names)).toBe(
      true,
    );
    expect(isOwnAccount(step({ title: "grep agent_send src" }), names)).toBe(false);
  });

  it("shows the CLI's checklist as the agent's plan, where it has one", () => {
    const steps = [
      { title: "Read the code", status: "done" },
      { title: "x".repeat(200), status: "in_progress" },
      { title: "Test it", status: "pending" },
    ];
    const names = new Set(["plan"]);
    const shown = shownStep(listed(steps), names);
    expect(shown).toMatchObject({ name: "plan", arguments: { done: 1 } });
    expect(readPlan(shown.arguments, undefined)).toMatchObject({ done: 1 });
    expect(
      shownStep(listed(steps.map(({ title }) => ({ title, status: "done" }))), names),
    ).toMatchObject({ arguments: { done: 3 } });
    expect(shownStep(listed(steps))).toMatchObject({
      name: "antigravity",
      arguments: { title: "Update the plan" },
    });
    const many = Array.from({ length: 13 }, () => ({ title: "One more", status: "pending" }));
    expect(shownStep(listed(many), names)).toMatchObject({ name: "antigravity" });
  });

  it("names what the CLI does with subagents and background commands", () => {
    expect(titled("Run invoke_subagent", { Role: "Site Developer" })).toBe(
      "Start a subagent: Site Developer",
    );
    expect(titled("Run manage_task", { Action: "status" })).toBe("Check a background command");
    expect(titled("Run manage_task", { Action: "kill" })).toBe("Stop a background command");
    expect(titled("Run something_new", {})).toBe("Run something_new");
  });

  it("leaves out the images beyond what the CLI takes in one prompt", async () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "stored:1" };
    const blocks = await promptOf(
      { role: "user", timestamp: 1, content: [image, image, image] },
      async () => "A".repeat(16_000_000),
    );
    expect(blocks.map(({ type }) => type)).toEqual(["image", "image", "text"]);
  });

  it("counts cached tokens once, whichever way the CLI counts them", () => {
    const apart = usageOf({
      inputTokens: 60,
      outputTokens: 7,
      cachedReadTokens: 40,
      totalTokens: 107,
    });
    const within = usageOf({
      inputTokens: 100,
      outputTokens: 7,
      cachedReadTokens: 40,
      totalTokens: 107,
    });
    expect(within).toEqual(apart);
    expect(apart).toMatchObject({ input: 60, output: 7, cacheRead: 40, cost: { total: 0 } });
  });

  it("replaces audio attachments with a text note and forwards image tool results", async () => {
    const blocks = await promptOf(
      {
        role: "user",
        timestamp: 1,
        content: [
          { type: "text", text: "Listen" },
          { type: "image", mimeType: "audio/wav", data: "AAA" },
          { type: "image", mimeType: "image/png", data: "stored:1" },
        ],
      },
      async (img) => `decoded:${img.data}`,
    );
    expect(blocks).toEqual([
      { type: "text", text: "Listen" },
      { type: "text", text: "[Audio omitted: this model does not accept inline audio.]" },
      { type: "image", mimeType: "image/png", data: "decoded:stored:1" },
    ]);
    const toolContent = await answerContent(
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "snap",
        isError: false,
        timestamp: 1,
        content: [
          { type: "text", text: "ok" },
          { type: "image", mimeType: "image/jpeg", data: "stored:2" },
        ],
      },
      [],
      async (img) => `decoded:${img.data}`,
    );
    expect(toolContent).toEqual([
      { type: "text", text: "ok" },
      { type: "image", mimeType: "image/jpeg", data: "decoded:stored:2" },
    ]);
  });
});
