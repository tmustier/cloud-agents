import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { JsonObject, LiveState, Storage, ToolRegistration } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { describe, expect, it, vi } from "vite-plus/test";
import { codemode } from "../src/features/codemode.ts";
import { featureExtensions } from "../src/features/feature.ts";
import type { FeatureHost } from "../src/features/feature.ts";
import { parseJsonObject } from "../src/parse.ts";
import { wholeForScripts, keptCallsIn, liveCallsOf, withScriptCalls } from "../src/script-calls.ts";
import { applyTimelineEvent, IDLE } from "../src/timeline.ts";
import type { LiveTool, ScriptCall } from "../src/timeline.ts";
import { liveAppends, toTimelineEntries } from "../src/timeline-view.ts";
import { withCleanTexts } from "../src/typed-results.ts";
import { rowsOf, scriptOutput, scriptTitle } from "../clients/pi-roam/shared/chat-model.ts";
import { rowsOf as sessionRows } from "../src/sessions.ts";

const ctx = BACKGROUND_CONTEXT;

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for records with pi-durable's own ids.
  return parts as T;
}

const HOST: FeatureHost = {
  agent: { id: "a1", owner: "ann" },
  target: "sandbox",
  file: async () => ({ error: "none" }),
  pageUse: async () => "",
  howOwnerDecides: { read: async () => "", edit: async () => "" },
  kept: { get: () => undefined, put() {}, delete() {} },
};

function tool(name: string, execute: ToolRegistration["execute"], of = {}): ToolRegistration {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: "object", properties: {} },
    replay: "safe",
    execute,
    ...of,
  };
}

async function agent(
  tools: Array<ToolRegistration>,
  storage: Storage = new MemoryStorage(),
  provider = "faux",
) {
  const faux = fauxProvider({ provider, models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "tools", tools }));
  for (const extension of featureExtensions([codemode], () => HOST)) {
    registry.install(extension);
  }
  const pi = await Harness.open(storage, { models, registry }, ctx);
  const root = await pi.root(ctx, { agent: { model: { provider, modelId: "faux" } } });
  const results = async () =>
    (await root.context(ctx)).contributions
      .flat()
      .filter((message) => message.role === "toolResult");
  return { pi, root, faux, results };
}

const scripted = (code: string) =>
  fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });

const textOf = (content: ReadonlyArray<{ type: string; text?: string }>) =>
  content.map(({ text = "" }) => text).join("\n");

const said = async (provider: string) => {
  const hidden = tool("zebra", async () => ({}), { callers: ["tools"] });
  const { pi, root, faux } = await agent([hidden], undefined, provider);
  let prompt = "";
  faux.setResponses([
    (context: { messages: ReadonlyArray<{ role: string }> }) => {
      prompt = JSON.stringify(context.messages.filter(({ role }) => role === "system"));
      return fauxAssistantMessage("Done");
    },
  ]);
  await (await root.submit({ type: "input", content: "Go" }, ctx)).wait(ctx);
  await pi.close(ctx);
  return prompt;
};

describe("a script of an agent", () => {
  it("gets answers whole that a model is shown the start of", async () => {
    const long = "line\n".repeat(40_000);
    const reader = wholeForScripts(
      tool("reader", async () => ({ output: [{ type: "text", text: long }] })),
    );
    const refuses = wholeForScripts(
      tool("refuses", async () => ({ output: [{ type: "text", text: "no" }], isError: true })),
    );
    const { pi, root, faux, results } = await agent([reader, refuses]);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("reader", {})], { stopReason: "toolUse" }),
      scripted(
        "const all = await tools.reader({}); return [all.length, await tools.refuses({}).catch((e) => e.message)]",
      ),
      fauxAssistantMessage("Done"),
    ]);
    await (await root.submit({ type: "input", content: "Go" }, ctx)).wait(ctx);
    const [shown, script] = (await results()).map(({ content }) => textOf(content));
    await pi.close(ctx);
    expect(shown?.length).toBeLessThan(60_000);
    expect(script).toContain(`[${long.length},"`);
    expect(script).toContain("no");
    expect(script).not.toContain("truncated");
  });

  it("goes on after a restart where it was, without making its finished calls again", async () => {
    const folder = mkdtempSync(join(tmpdir(), "codemode-"));
    const open = () => openNodeSqliteStorage(join(folder, "session.sqlite"));
    const made: Array<string> = [];
    let hold = true;
    const first = tool("first", async () => {
      made.push("first");
      return { output: [{ type: "text", text: "one" }] };
    });
    const second = tool("second", async (_args, _api, context) => {
      made.push("second");
      if (hold) {
        await new Promise((_, reject) => {
          context.abortSignal?.addEventListener("abort", () => reject(new Error("closed")));
        });
      }
      return { output: [{ type: "text", text: "two" }] };
    });
    const before = await agent([first, second], await open());
    before.faux.setResponses([
      scripted("const a = await tools.first({}); return a + (await tools.second({}));"),
    ]);
    await before.root.submit({ type: "input", content: "Go" }, ctx);
    await vi.waitUntil(() => made.includes("second"));
    await before.pi.close(ctx);
    hold = false;

    const after = await agent([first, second], await open());
    after.faux.setResponses([fauxAssistantMessage("Done")]);
    after.pi.resume();
    await vi.waitFor(async () => {
      const [result] = await after.results();
      expect(result?.isError).toBe(false);
      expect(textOf(result?.content ?? [])).toContain("onetwo");
    });
    expect(made).toEqual(["first", "second", "second"]);
    await after.pi.close(ctx);
    rmSync(folder, { recursive: true });
  });

  it("reaches no tool that is only for the agent to call", async () => {
    const { pi, root, faux, results } = await agent([
      tool("ask", async () => ({}), { callers: ["model"] }),
    ]);
    faux.setResponses([
      scripted("return ALL_TOOLS.map(({ name }) => name);"),
      fauxAssistantMessage("Done"),
    ]);
    await (await root.submit({ type: "input", content: "Go" }, ctx)).wait(ctx);
    expect(textOf((await results())[0]?.content ?? [])).toContain("[]");
    await pi.close(ctx);
  });

  it("says nothing of scripts to Google's CLI, which isn't offered them", async () => {
    expect(await said("faux")).toContain("zebra");
    expect(await said("antigravity")).not.toContain("zebra");
  });
});

const call = (id: number, of: Partial<ScriptCall> = {}): ScriptCall => ({
  callId: `s/c${id}`,
  name: "bash",
  arguments: {},
  status: "running",
  ...of,
});

const live = (calls: Array<ScriptCall>) => {
  const script: LiveTool = {
    callId: "s",
    name: "codemode",
    status: "running",
    output: "",
    calls,
  };
  return { ...IDLE, busy: true, tools: [script] };
};

const slot = (id: number, status: "running" | "done", output = "") =>
  fake<NonNullable<LiveState["nestedTools"]>[number]>({
    callId: `s/c${id}`,
    parentCallId: "s",
    parentTaskId: 1,
    taskId: 2,
    name: "bash",
    arguments: { command: `sleep ${id}` },
    status,
    output,
  });

describe("the calls of a script in its thread", () => {
  const details: JsonObject & { calls: Array<JsonObject> } = {
    calls: [
      { id: 1, name: "bash", args: '{"command":"ls"}', status: "ok", durationMs: 5 },
      {
        id: 2,
        name: "write",
        args: '{"content":"long te...',
        status: "ok",
        subject: { path: "a" },
      },
      {
        id: 3,
        name: "gmail__send_message",
        args: "{}",
        status: "error",
        error: "Your owner refused this, so it was not run.",
      },
      {
        id: 4,
        name: "agent_start",
        args: '{"task":"x"}',
        status: "ok",
        subject: { name: "Helper" },
      },
      { id: 5, name: "read", args: "{}", status: "cancelled" },
    ],
  };
  const code = '// @options: {"timeout_ms": 5}\n// Tidying up\nreturn 1;';
  const entries = [
    {
      id: 1,
      kind: "pi.assistant",
      model: [{ ...scripted(code), timestamp: 1 }],
    },
  ];
  const callId = entries[0]?.model[0]?.content.find((part) => part.type === "toolCall")?.id ?? "";
  const all = [
    ...entries,
    {
      id: 2,
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult" as const,
          toolCallId: callId,
          toolName: "codemode",
          content: [{ type: "text" as const, text: "1" }],
          isError: false,
          timestamp: 2,
          details,
        },
      ],
    },
  ];

  it("are in the step, with what each was given and how it ended", () => {
    const [row] = rowsOf(toTimelineEntries(all), IDLE).filter((one) => one.kind === "call");
    expect(row?.calls?.map(({ name, status, arguments: args }) => [name, status, args])).toEqual([
      ["bash", "done", { command: "ls" }],
      ["write", "done", { content: "long te…", path: "a" }],
      ["gmail__send_message", "declined", {}],
      ["agent_start", "done", { task: "x", name: "Helper" }],
      ["read", "stopped", {}],
    ]);
  });

  it("are counted in a brief timeline, which has only the agents they started", () => {
    const [row] = rowsOf(toTimelineEntries(all, "brief"), IDLE).filter(
      (one) => one.kind === "call",
    );
    expect(row?.facts?.calls).toBe(5);
    expect(row?.calls?.map(({ name }) => name)).toEqual(["agent_start"]);
    expect(row?.briefIn).toEqual([2]);
  });

  it("are rows of the sessions database beside the script", () => {
    const { toolCalls } = sessionRows(fake<Parameters<typeof sessionRows>[0]>(all));
    expect(toolCalls.map((row) => [row.entry, row.callId, row.name])).toEqual([
      [1, callId, "codemode"],
      ...[1, 2, 3, 4, 5].map((id) => [1, `${callId}/c${id}`, details.calls[id - 1]?.name]),
    ]);
    for (const row of toolCalls) {
      expect(parseJsonObject(row.arguments)).toBeTypeOf("object");
    }
  });

  it("arrive one by one as the script runs", () => {
    const before = live([call(1), call(2)]);
    const after = live([call(1, { status: "done" }), call(2), call(3)]);
    const append = liveAppends(before, after);
    expect(append).toEqual([
      { to: "calls", callId: "s", calls: [call(1, { status: "done" }), call(3)] },
    ]);
    const timeline = applyTimelineEvent(
      { entries: [], live: before },
      { type: "update", append: append ?? [] },
    );
    expect(timeline?.live).toEqual(after);
  });

  it("are read from records of any shape", () => {
    expect(keptCallsIn(undefined, "s")).toEqual([]);
    expect(
      keptCallsIn({ calls: [null, { name: "x" }, { name: "x", status: "toString" }] }, "s"),
    ).toEqual([]);
  });

  it("show a running script as busy to the watchdog, with what it waits for", () => {
    const script = { call: "codemode", output: "", outputSize: 0 };
    const one = withScriptCalls(script, [slot(1, "running")]);
    const two = withScriptCalls(script, [slot(1, "done"), slot(2, "running", "tick")]);
    expect(one.call).toContain("sleep 1");
    expect(two).toMatchObject({ output: "tick", call: expect.stringContaining("sleep 2") });
    expect(two.outputSize).toBeGreaterThan(one.outputSize);
    expect(liveCallsOf([slot(1, "done")], "other")).toEqual([]);
  });

  it("have a title from the comment that the script begins with", () => {
    expect(scriptTitle(code)).toBe("Tidying up");
    expect(scriptTitle("/* Tidying up */\nreturn 1")).toBe("Tidying up");
    expect(scriptTitle("return 1; // not this")).toBeUndefined();
    expect(scriptTitle("")).toBeUndefined();
  });

  it("show what the script gave without the header for the model", () => {
    expect(scriptOutput("Script completed\nWall time 0.1 seconds\nOutput:\n\n[1]")).toBe("[1]");
    expect(
      scriptOutput("Script failed\nWall time 12.0 seconds\nOutput:\n\nScript error:\nno"),
    ).toBe("Script error:\nno");
    expect(scriptOutput("Script completed early")).toBe("Script completed early");
  });
});

const clean = async (texts: Array<string>) => texts.map((text) => text.replaceAll("4242", "••••"));

describe("a typed secret in a result", () => {
  it("is taken out of what a script gets too", async () => {
    const result = await withCleanTexts(
      {
        output: [{ type: "text", text: "card 4242" }],
        structuredOutput: { output: "card 4242", lines: ["4242", 1], exitCode: 0 },
      },
      clean,
    );
    expect(result).toEqual({
      output: [{ type: "text", text: "card ••••" }],
      structuredOutput: { output: "card ••••", lines: ["••••", 1], exitCode: 0 },
    });
  });
});
