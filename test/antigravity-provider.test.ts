import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  CompactionTask,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  hook,
  LiveDoc,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { Bridge } from "../src/antigravity/bridge-client.ts";
import type { BridgeOption } from "../src/antigravity/bridge-client.ts";
import { historyText } from "../src/antigravity/conversation.ts";
import { planModels } from "../src/antigravity/models.ts";
import { antigravityProvider, providerWithoutSteps, Stretch } from "../src/antigravity/provider.ts";
import type { AntigravityHost, AntigravityNote } from "../src/antigravity/provider.ts";
import { ANTIGRAVITY } from "../src/antigravity/sign-in.ts";
import { stepTool, withSteps } from "../src/antigravity/steps.ts";
import { isJsonObject } from "../src/parse.ts";
import { rowsOf } from "../src/sessions.ts";
import { toTimelineEntries } from "../src/timeline-view.ts";
import { bridge as runBridge, folder, received, memoryStore } from "./antigravity/run-bridge.ts";

vi.stubGlobal("scheduler", {
  wait: (ms: number) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
});

type Started = Awaited<ReturnType<typeof runBridge>>;

/** Outlives the harness that used it, as a Durable Object's storage does. */
class LastingStorage extends MemoryStorage {
  override async close(): Promise<void> {}
}

const CLI = { provider: ANTIGRAVITY, modelId: "deep" };

/** An agent on the real bridge, whose `agy` is the stand-in: a message that is a list of steps scripts its turn. */
async function agent(
  dir = folder(),
  env: Record<string, string> = {},
  storage = new LastingStorage(),
) {
  let running: Started | undefined;
  let epoch = 0;
  let isCutOff = false;
  let cut = new AbortController();
  let open: string | undefined;
  let refusal: Awaited<ReturnType<AntigravityHost["refusal"]>>;
  const notices: Array<string> = [];
  const windows = new Map<string, number>();
  const notes: Array<AntigravityNote> = [];
  const ran: Array<string> = [];
  let offered: ReadonlyArray<BridgeOption> = [];
  let signIns = 0;
  let failure: number | undefined;
  const answered: Array<{ status: number; headers: Record<string, string> }> = [];

  const client = () => {
    const to = running;
    if (to === undefined) {
      throw new Error("no bridge");
    }
    return new Bridge(String(epoch), async (path, init) => {
      if (isCutOff) {
        return undefined;
      }
      const { signal } = cut;
      const response = await fetch(`${to.url}${path}`, {
        ...init,
        signal: init.signal === undefined ? signal : AbortSignal.any([init.signal, signal]),
        headers: { authorization: `Bearer ${to.token}`, "content-type": "application/json" },
      }).catch((error: unknown) => {
        if (init.signal?.aborted === true) {
          throw error;
        }
        return undefined;
      });
      return signal.aborted ? undefined : response;
    });
  };
  const startBridge = async () => {
    epoch++;
    running = await runBridge(dir, { BRIDGE_EPOCH: String(epoch), ...env });
  };
  const stopTurn = async () => {
    if (open !== undefined) {
      open = undefined;
      await client().cancel();
    }
  };
  const images = { dataOf: async () => "aW1hZ2U=" };
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(providerWithoutSteps(faux.provider));
  const provider = antigravityProvider({
    machine: {
      bridge: async () => {
        if (
          running === undefined ||
          running.child.exitCode !== null ||
          running.child.signalCode !== null ||
          running.child.killed
        ) {
          await startBridge();
        }
        return client();
      },
      opened: (turn) => {
        open = turn;
      },
      ended: () => {
        open = undefined;
      },
      stopTurn,
      signInAgain: () => {
        signIns++;
        running?.child.kill();
      },
      failed: (seq) => {
        failure = seq;
      },
      get failure() {
        return failure;
      },
    },
    models: () => planModels({ models: [{ id: "deep", name: "Deep" }] }),
    offered: (options) => {
      offered = options;
    },
    refusal: async () => refusal,
    notice: () => notices.shift(),
    ...images,
    contextWindow: (model, size) => {
      windows.set(model, size);
    },
    noted: (note) => {
      notes.push(note);
    },
  });
  models.setProvider({
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        onResponse: (response) => {
          answered.push(response);
        },
      }),
  });
  const steps = {
    bridge: (of: string) => (of === String(epoch) ? client() : undefined),
    stopTurn,
  };
  const waiting = new Map<string, (text: string) => void>();
  const textTool = (name: string, more: { deferred?: true } = {}) =>
    defineTool({
      name,
      description: `The ${name} tool for linear issues`,
      parameters: obj({ text: opt(str()) }),
      ...more,
      execute: async ({ text = "" }, _api, { abortSignal }) => {
        ran.push(`${name} ${text}`);
        const answer = text.startsWith("wait")
          ? await new Promise<string>((resolve, reject) => {
              waiting.set(text, resolve);
              abortSignal?.addEventListener("abort", () => reject(new Error("stopped")));
            })
          : `${name} got ${text}`;
        return { output: [{ type: "text", text: answer }] };
      },
    });
  const own = (name: string, parameters: ReturnType<typeof obj>) =>
    defineTool({
      name,
      description: name,
      parameters,
      execute: async () => {
        ran.push(`own ${name}`);
        return { output: [{ type: "text", text: "ran by Pi" }] };
      },
    });
  const registry = createRegistry();
  registry.install(
    withSteps(
      defineExtension({
        name: "coding",
        tools: [
          own("bash", obj({ command: str() })),
          own("read", obj({ path: str() }, { open: true })),
          own("edit", obj({ path: str() }, { open: true })),
          own("write", obj({ path: str(), content: str() })),
        ],
      }),
      steps,
    ),
  );
  registry.install(createToolSearchExtension());
  const planTool = defineTool({
    name: "plan",
    description: "Shows the steps of the work",
    parameters: obj({}, { open: true }),
    execute: async (args) => {
      ran.push(`plan ${JSON.stringify(args)}`);
      return { output: [{ type: "text", text: "Shown" }] };
    },
  });
  const imageTool = defineTool({
    name: "snap",
    description: "Takes a picture",
    parameters: obj({}),
    execute: async () => ({
      output: [
        { type: "text", text: "Captured" },
        { type: "image", mimeType: "image/png", data: "stored:0123456789abcdef:8" },
      ],
    }),
  });
  registry.install(
    defineExtension({
      name: "ours",
      tools: [
        textTool("send"),
        textTool("start"),
        planTool,
        textTool("linear_list", { deferred: true }),
        imageTool,
        stepTool(steps),
      ],
      hooks: [
        hook(CompactionTask, {
          beforeCompact: ({ messages }) => ({ kind: "summary", summary: historyText(messages) }),
        }),
      ],
    }),
  );
  const pi = await Harness.open(
    storage,
    {
      models,
      registry,
      settings: { steeringMode: "all", retry: { enabled: true, maxRetries: 3, baseDelayMs: 50 } },
    },
    BACKGROUND_CONTEXT,
  );
  const conversation = await pi.root(BACKGROUND_CONTEXT, {
    agent: { model: CLI, thinkingLevel: "high", instructions: "You are a cloud agent." },
  });

  const submit = (
    script: Array<JsonObject> | string,
    whenBusy: "steer" | "followUp" = "followUp",
  ) =>
    conversation.submit(
      {
        type: "input",
        content: typeof script === "string" ? script : JSON.stringify(script),
        whenBusy,
      },
      BACKGROUND_CONTEXT,
    );
  const entries = async () => {
    const { items } = await storage.scanEntries(
      { conversationId: conversation.id, order: "ascending" },
      200,
      undefined,
      BACKGROUND_CONTEXT,
    );
    return items;
  };
  /** What the owner sees, one line a part. */
  const seen = async () =>
    toTimelineEntries((await entries()).map((entry) => ({ ...entry, id: Number(entry.id) })))
      .filter(({ role }) => role !== "user")
      .flatMap(({ parts, error }) => [
        ...parts.flatMap((part) => {
          switch (part.type) {
            case "text":
              return [part.text];
            case "thinking":
              return [`(${part.text})`];
            case "tool_call":
              return [`${part.name} ${JSON.stringify(part.arguments)}`];
            case "tool_result":
              return [`${part.isError ? "failed" : "gave"}: ${part.text}`];
            default:
              return [];
          }
        }),
        ...(error === undefined ? [] : [`error: ${error}`]),
      ]);
  return {
    pi,
    conversation,
    dir,
    faux,
    notes,
    notices,
    ran,
    windows,
    waiting,
    submit,
    seen,
    entries,
    /** Ends this agent's object as a deploy does: at once, with its bridge and storage left as they are. */
    async crash() {
      isCutOff = true;
      open = undefined;
      await pi.close(BACKGROUND_CONTEXT);
    },
    /** Starts its object again on the same bridge. */
    async restart() {
      const next = await agent(dir, env, storage);
      next.take(running);
      void next.conversation.waitForIdle(BACKGROUND_CONTEXT);
      return next;
    },
    take: (from: Started | undefined) => {
      running = from;
      epoch = 1;
    },
    offered: () => offered,
    answered,
    signIns: () => signIns,
    openTurn: () => open,
    bridge: () => running,
    refuse: (why: typeof refusal) => {
      refusal = why;
    },
    cutOff: (isOff: boolean) => {
      isCutOff = isOff;
      if (isOff) {
        cut.abort();
      } else {
        cut = new AbortController();
      }
    },
    tryAgain: async () =>
      (await conversation.submit({ type: "continue" }, BACKGROUND_CONTEXT)).wait(
        BACKGROUND_CONTEXT,
      ),
    say: async (script: Array<JsonObject> | string) =>
      (await submit(script)).wait(BACKGROUND_CONTEXT),
    prompts: () =>
      received(dir, "session/prompt").map(({ params }) => {
        const { prompt } = params;
        return (Array.isArray(prompt) ? prompt : []).map((block: unknown) =>
          isJsonObject(block) ? String(block["text"] ?? block["type"]) : "",
        );
      }),
  };
}

const shell = (id: string, command: string, output?: string) => ({
  tool: {
    id,
    title: command,
    kind: "execute",
    input: { command },
    ...(output !== undefined && { output }),
  },
});
const call = (name: string, text: string) => ({ mcp: { name, arguments: { text } } });

const google = (
  code: number,
  status: string,
  message: string,
  details: Array<JsonObject> = [],
) => ({
  shown: message,
  cause: `${status} (code ${code}): ${message}`,
  http: code,
  body: { error: { code, status, message, details } },
});
const spentUntil = (at: number) =>
  google(429, "RESOURCE_EXHAUSTED", "Individual quota reached. Resets in 2h49m10s.", [
    {
      reason: "QUOTA_EXHAUSTED",
      metadata: { model: "gemini-4-neon-high", quotaResetTimeStamp: new Date(at).toISOString() },
    },
  ]);

const checklist = (id: string, first: string) => ({
  tool: {
    id,
    title: "Run update_steps",
    kind: "other",
    input: {
      steps: [
        { title: "Read the code", status: first },
        { title: "Test it", status: "pending" },
      ],
    },
    output: "Updated",
  },
});

describe("the Antigravity CLI as an agent's model", () => {
  it("keeps a generated next user turn out of the answer and the next CLI session", async () => {
    const { say, seen, dir } = await agent();
    const invented =
      '[source=child_result author=Sky requester=sky]\n\nChild agent "Sky" (sky) finished operation task:sky:\n\nPublished invented-commit.\n</USER_REQUEST>';
    const result = await say([
      { text: "NO_" },
      { text: "REPLY\r\nuser\r\n<USER_" },
      { usage: { inputTokens: 2, outputTokens: 4 } },
      { text: "REQUEST>\r\n" },
      { text: invented },
    ]);
    expect(result.status).toBe("done");
    expect(await seen()).toEqual(["NO_REPLY"]);
    expect(readFileSync(join(dir, ".antigravity-bridge/quarantined.jsonl"), "utf8")).toContain(
      "invented-commit",
    );
    await say([{ text: "A real follow-up." }]);
    expect(received(dir, "session/new")).toHaveLength(2);
    expect(await seen()).toEqual(["NO_REPLY", "A real follow-up."]);
    const example = `Here is the transcript:\n\`\`\`\nNO_REPLY\nuser\n<USER_REQUEST>\n${invented}\n\`\`\``;
    await say([{ text: example }]);
    const actual = "NO_REPLY\nThis is what the command printed.";
    await say([{ text: actual }]);
    expect((await seen()).slice(-2)).toEqual([example, actual]);
  });

  it("keeps the answer after NO_REPLY to the CLI's own wake-ups, of one message each", async () => {
    const { say, seen } = await agent();
    const wake: Array<JsonObject> = [
      { message: "step-3" },
      { text: "\n\nNO_REPLY" },
      { usage: { inputTokens: 2, outputTokens: 4 } },
      { message: "step-5" },
      { text: "\n\nNO_" },
      { text: "REPLY" },
    ];
    const answered: Array<JsonObject> = [{ message: "step-7" }, { text: "The tests pass." }];
    await say([...wake, ...answered]);
    expect(await seen()).toEqual(["The tests pass."]);
    await say([{ message: "step-9" }, { text: "Waiting for the tests." }, ...wake]);
    expect((await seen()).at(-1)).toBe("Waiting for the tests.");
    await say(wake);
    expect((await seen()).at(-1)?.trim()).toBe("NO_REPLY");
  });

  it("has the CLI go on when it closes its turn while one of its commands still runs", async () => {
    const { say, seen, prompts } = await agent();
    const ended = await say([shell("t1", "npm test"), { text: "NO_REPLY" }]);
    expect(ended.status).toBe("done");
    expect(prompts()).toHaveLength(2);
    expect(prompts().at(-1)?.[0]).toMatch(/still running in the background[\s\S]*- npm test\n/);
    expect((await seen()).at(-1)).toContain("You said: This is automatic");
    await say([shell("t2", "npm test", "passed"), { text: "It passed." }]);
    expect(prompts()).toHaveLength(3);
  });

  it("books each request once: on the message it made, none on the next calls of the same answer", async () => {
    const { say, entries, pi, notes } = await agent();
    const first = { input: 30_000, output: 200, thought: 150, id: "one" };
    const second = { input: 2000, cached: 30_100, output: 50, id: "two" };
    const result = await say([
      { request: first },
      call("send", "a"),
      call("send", "b"),
      { request: second },
      { text: "Done." },
    ]);
    expect(result.status).toBe("done");
    const answers = (await entries()).flatMap(({ model }) =>
      (model ?? []).flatMap((message) => (message.role === "assistant" ? [message] : [])),
    );
    const usages = answers.map(({ usage }) => usage);
    expect(usages.map(({ input, cacheRead, output }) => [input, cacheRead, output])).toEqual([
      [30_000, 0, 200],
      [0, 0, 0],
      [2000, 30_100, 50],
    ]);
    const requests = answers.map(({ diagnostics }) => diagnostics?.length ?? 0);
    expect(requests).toEqual([1, 0, 1]);
    const booked = (await pi.usage(BACKGROUND_CONTEXT)).models["antigravity/deep"];
    expect(booked).toMatchObject({ input: 32_000, output: 250, cacheRead: 30_100 });
    expect(notes.filter(({ kind }) => kind === "checked")).toMatchObject([
      { kind: "checked", check: { requests: 2, agrees: true }, model: "deep" },
    ]);
  });

  it("notes a count of an older bridge that can't be one step's, as it doesn't tell requests apart", () => {
    const notes: Array<AntigravityNote> = [];
    const [model] = planModels({
      models: [{ id: "deep", name: "Deep" }],
      contextWindow: 1_048_576,
    });
    if (model === undefined) {
      throw new Error("no model");
    }
    const stretch = new Stretch(
      model,
      {
        noted: (note) => {
          notes.push(note);
        },
      },
      "e1",
    );
    stretch.used({ inputTokens: 5000, cachedReadTokens: 400_000 }, false, 3);
    stretch.used({ inputTokens: 29_113, cachedReadTokens: 2_913_729 }, false, 4);
    expect(notes).toEqual([
      expect.objectContaining({
        kind: "impossible",
        place: { epoch: "e1", seq: 4 },
        why: "one count of usage read 2942842 tokens, more than the 1048576 of the context window",
      }),
    ]);
  });

  it("blames a restart for a cold request only when the session was taken up as it was", () => {
    const notes: Array<AntigravityNote> = [];
    const [model] = planModels({
      models: [{ id: "deep", name: "Deep" }],
      contextWindow: 1_048_576,
    });
    if (model === undefined) {
      throw new Error("no model");
    }
    const stretch = new Stretch(model, { noted: (note) => notes.push(note) }, "e1");
    const resumed = { type: "session", seq: 1, turn: "t", session: "resumed" } as const;
    stretch.opened({ ...resumed, agy: "the bridge started", changed: ["tools"], bytes: 300 });
    stretch.used({ inputTokens: 5000 }, true, 2);
    stretch.opened({ ...resumed, seq: 3, changed: ["tools"], why: "its cache had gone cold" });
    stretch.used({ inputTokens: 6000 }, true, 4);
    expect(notes.map((note) => (note.kind === "session" ? note.first?.cause : note.kind))).toEqual([
      "restarted",
      "tools",
    ]);
  });

  it("notes a request that can't be true, and what the session it followed cost", async () => {
    const { say, notes, dir, bridge } = await agent();
    await say([{ request: { input: 100, output: 1 } }, { text: "hi" }]);
    await say([{ request: { input: 900_000, cached: 900_000, output: 1 } }, { text: "big" }]);
    expect(notes.find(({ kind }) => kind === "impossible")).toMatchObject({
      kind: "impossible",
      size: 1_048_576,
      usage: { input: 900_000, cacheRead: 900_000 },
    });
    await bridge()?.stopMachine();
    rmSync(join(dir, ".antigravity-bridge"), { recursive: true });
    notes.length = 0;
    await say([{ request: { input: 5000, output: 2 } }, { text: "anew" }]);
    expect(notes.find(({ kind }) => kind === "session")).toMatchObject({
      kind: "session",
      event: { session: "new" },
      first: { input: 5000, cacheRead: 0, cause: "restarted" },
    });
  });

  it("shows a whole turn, runs our tools once and the CLI's own never", async () => {
    const { say, seen, ran, dir, pi, windows, entries, offered, openTurn } = await agent();
    const result = await say([
      { thought: "Hm." },
      { text: "Looking. " },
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
      shell("t1", "ls", "a\nb"),
      {
        tool: {
          id: "t2",
          title: "Read a.txt",
          kind: "read",
          input: { AbsolutePath: "/workspace/a.txt" },
          output: "hello",
        },
      },
      { text: "Sending." },
      call("send", "hello"),
      {
        tool: { id: "t3", title: "Search the web", kind: "search", input: { q: "x" }, output: "y" },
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
      { text: "Done." },
    ]);
    expect(result.status).toBe("done");
    const shown = await seen();
    // The two steps are followed side by side, so either may be over first.
    const sideBySide = shown.splice(4, 2);
    expect(new Set(sideBySide)).toEqual(new Set(["gave: a\nb", "gave: hello"]));
    expect(shown).toEqual([
      "(Hm.)",
      "Looking. ",
      'bash {"command":"ls"}',
      'read {"path":"/workspace/a.txt"}',
      "Sending.",
      'send {"text":"hello"}',
      "gave: send got hello",
      expect.stringContaining("tool said: send got hello"),
      'antigravity {"title":"Search the web","q":"x"}',
      "gave: y",
      "Done.",
    ]);
    expect(ran).toEqual(["send hello"]);
    const rawEntries = await entries();
    const timeline = toTimelineEntries(
      rawEntries.map((entry) => ({ ...entry, id: Number(entry.id) })),
    );
    const measured = timeline.filter((entry) => entry.context !== undefined);
    expect(measured.map(({ context, cached }) => ({ context, cached }))).toEqual([
      { context: 11_752, cached: 0 },
      { context: 17_482, cached: 11_639 / (5549 + 11_639) },
    ]);
    const booked = (await pi.usage(BACKGROUND_CONTEXT)).models["antigravity/deep"];
    expect(booked).toMatchObject({
      input: 17_188,
      output: 406,
      cacheRead: 11_639,
      cost: { total: 0 },
    });
    const sessionMsgs = rowsOf(
      rawEntries.map((entry) => ({ ...entry, id: Number(entry.id) })),
    ).messages.filter((row) => row.role === "assistant" && (row.inputTokens ?? 0) > 0);
    expect(sessionMsgs).toHaveLength(2);
    expect(windows.get("deep")).toBe(1_048_576);
    expect(offered().map(({ id }) => id)).toEqual(["model", "thought_level"]);
    expect(openTurn()).toBeUndefined();

    const [opened] = received(dir, "session/new");
    expect(JSON.stringify(opened)).toContain("You are a cloud agent.");
    expect(received(dir, "session/set_config_option").map(({ params }) => params["value"])).toEqual(
      ["deep", "High"],
    );
    const calls = rawEntries
      .flatMap(({ model = [] }) => model)
      .flatMap((message) => (message.role === "assistant" ? message.content : []))
      .flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
    expect(new Set(calls).size).toBe(calls.length);
    expect(calls.every((id) => /^[\w-]{1,64}$/.test(id))).toBe(true);
  });

  it("has our plan show the CLI's own checklist, and goes on with its turn", async () => {
    const { say, seen, ran } = await agent();
    const result = await say([
      checklist("s1", "in_progress"),
      call("send", "hello"),
      checklist("s2", "done"),
      { text: "Done." },
    ]);
    expect(result.status).toBe("done");
    expect(ran).toEqual([
      'plan {"steps":["Read the code","Test it"],"done":0}',
      "send hello",
      'plan {"steps":["Read the code","Test it"],"done":1}',
    ]);
    expect(await seen()).toContain("Done.");
  });

  it("passes tool result images to agy and distinguishes file writes with unified patches", async () => {
    const { say, seen, entries, ran } = await agent();
    const result = await say([
      { mcp: { name: "snap", arguments: {} } },
      {
        tool: {
          id: "w1",
          title: "Write hello.txt",
          kind: "edit",
          input: { Path: "/w/hello.txt", Content: "hi\nthere" },
          diff: { path: "/w/hello.txt", oldText: "", newText: "hi\nthere" },
        },
      },
      { text: "All set." },
    ]);
    expect(result.status).toBe("done");
    expect(ran).not.toContain("own write");
    expect(await seen()).toEqual([
      "snap {}",
      "gave: Captured\n[image]",
      "tool said: Captured | image:image/png:aW1hZ2U=",
      String.raw`write {"path":"/w/hello.txt","content":"hi\nthere"}`,
      "gave: @@ -0,0 +1,2 @@ /w/hello.txt\n+hi\n+there",
      "All set.",
    ]);
    const writeResult = toTimelineEntries(
      (await entries()).map((entry) => ({ ...entry, id: Number(entry.id) })),
    )
      .flatMap((entry) => entry.parts)
      .find((part) => part.type === "tool_result" && part.name === "write");
    expect(writeResult?.type === "tool_result" ? writeResult.patch : undefined).toBe(
      "@@ -0,0 +1,2 @@ /w/hello.txt\n+hi\n+there",
    );
  });

  it("reports a failed native write without replaying it", async () => {
    const { say, seen, ran } = await agent();
    await say([
      {
        tool: {
          id: "w2",
          title: "Write blocked.txt",
          kind: "edit",
          input: { path: "/w/blocked.txt", content: "" },
          failed: true,
          output: "Permission denied",
        },
      },
      { text: "No write." },
    ]);
    expect(ran).not.toContain("own write");
    expect(await seen()).toEqual([
      'write {"path":"/w/blocked.txt","content":""}',
      "failed: Permission denied",
      "No write.",
    ]);
  });

  it("offers our tools without those the CLI has itself, and calls what a search loaded", async () => {
    const { say, seen, ran, prompts } = await agent();
    await say([{ tools: true }]);
    expect(await seen()).toEqual(["tools: tool_search, send, start, plan, snap, call_tool"]);
    await say([
      { mcp: { name: "tool_search", arguments: { query: "linear issues", limit: 1 } } },
      {
        mcp: { name: "call_tool", arguments: { name: "linear_list", arguments: { text: "mine" } } },
      },
    ]);
    expect(ran).toEqual(["linear_list mine"]);
    expect((await seen()).join("\n")).toMatch(
      /Call them with call_tool\. Their arguments, as JSON Schema:\nlinear_list: \{.*"text"/,
    );
    expect(prompts()).toHaveLength(2);
  });

  it("runs calls the CLI makes at once side by side, and never waits for a step that waits for a call", async () => {
    const { say, seen, ran } = await agent();
    const result = await say([
      shell("t1", "sleep 9"),
      { text: "Meanwhile. " },
      call("send", "hello"),
      shell("t1", "sleep 9", "slept"),
      { text: "Bye." },
    ]);
    expect(result.status).toBe("done");
    expect(ran).toEqual(["send hello"]);
    expect(await seen()).toEqual([
      'bash {"command":"sleep 9"}',
      "gave: (It went on while the CLI called send.)",
      "Meanwhile. ",
      'send {"text":"hello"}',
      "gave: send got hello",
      "tool said: send got helloBye.",
    ]);
  });

  it("does not show the CLI's own account of a call to one of our tools", async () => {
    const { say, seen } = await agent();
    await say([
      {
        tool: {
          id: "t1",
          title: "call_mcp_tool",
          kind: "other",
          input: { ServerName: "cloud", ToolName: "send" },
        },
      },
      call("send", "hello"),
    ]);
    expect(await seen()).toEqual([
      'send {"text":"hello"}',
      "gave: send got hello",
      "tool said: send got hello",
    ]);
  });

  it("asks nothing twice when Pi asks again after losing the bridge, and gives the whole answer", async () => {
    const { submit, seen, prompts, cutOff, bridge } = await agent();
    const submitted = await submit([{ text: "One. " }, { hold: true }, { text: "Two." }]);
    const ending = submitted.wait(BACKGROUND_CONTEXT);
    await vi.waitFor(async () => expect(prompts()).toHaveLength(1), 5000);
    await bridge()?.until((event) => event["type"] === "text");
    cutOff(true);
    await vi.waitFor(async () => expect((await seen()).join()).toContain("Connection lost"), 5000);
    cutOff(false);
    await bridge()?.turn("poke", [{ text: "poked" }]);
    expect((await ending).status).toBe("done");
    expect((await seen()).at(-1)).toBe("One. Two.poked");
    expect(prompts()).toHaveLength(2);
  });

  it.each<[string, Array<JsonObject>, string, string]>([
    ["an answer", [{ text: "One. " }, { hold: true }], "text", "One. poked"],
    ["one of the CLI's steps", [shell("t1", "make"), { hold: true }], "tool", "poked"],
  ])("goes on after a deploy cut off %s", async (_, script, begun, last) => {
    const first = await agent();
    const submitted = await first.submit(script);
    await vi.waitFor(() => expect(first.bridge()).toBeDefined(), 5000);
    await first.bridge()?.until((event) => event["type"] === begun);
    if (begun === "tool") {
      await vi.waitFor(async () => expect(await first.seen()).toHaveLength(1), 5000);
    }
    await first.crash();
    const second = await first.restart();
    await first
      .bridge()
      ?.turn("poke", [
        ...(begun === "tool" ? [shell("t1", "make", "made")] : []),
        { text: "poked" },
      ]);
    await vi.waitFor(async () => expect((await second.seen()).at(-1)).toBe(last), 10_000);
    expect(second.prompts()).toHaveLength(2);
    expect(second.ran).toEqual([]);
    expect(submitted.id).toBeDefined();
  });

  it("ends the CLI's turn when one of its steps is stopped, and has it go on from there", async () => {
    const { submit, seen, prompts, pi, conversation } = await agent();
    const submitted = await submit([shell("t1", "sleep 9999"), { hold: true }]);
    const running = async () =>
      (await pi.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT))?.tools?.find(
        ({ status }) => status === "running",
      )?.taskId;
    await vi.waitFor(async () => expect(await running()).toBeDefined(), 5000);
    const step = await running();
    if (step !== undefined) {
      await pi.abortTask(step, BACKGROUND_CONTEXT);
    }
    expect((await submitted.wait(BACKGROUND_CONTEXT)).status).toBe("done");
    expect(prompts().at(-1)).toEqual([expect.stringContaining("Your turn was stopped")]);
    expect((await seen()).at(-1)).toContain("You said:");
  });

  it("steers the running turn at the next step", async () => {
    const { submit, seen, prompts, waiting } = await agent();
    const first = await submit([call("send", "wait 1"), { text: "First." }]);
    await vi.waitFor(() => expect(waiting.has("wait 1")).toBe(true), 5000);
    const second = await submit([{ text: "Second." }], "steer");
    const third = await submit([{ text: "Third." }], "steer");
    waiting.get("wait 1")?.("here");
    expect((await first.wait(BACKGROUND_CONTEXT)).status).toBe("done");
    expect((await second.wait(BACKGROUND_CONTEXT)).status).toBe("done");
    expect((await third.wait(BACKGROUND_CONTEXT)).status).toBe("done");
    expect((await seen()).join("\n")).toMatch(
      /tool said: here[\s\S]*First\.[\s\S]*Second\.[\s\S]*Third\./,
    );
    expect(prompts()).toHaveLength(3);
  });

  it("stops the CLI's turn with the run, and starts the next one apart from it", async () => {
    const { submit, seen, prompts, conversation, openTurn, say, bridge } = await agent();
    await submit([{ text: "Never " }, { hold: true }, { text: "said" }]);
    await vi.waitFor(async () => expect(openTurn()).toBeDefined(), 5000);
    await bridge()?.until((event) => event["type"] === "text");
    await conversation.abort(BACKGROUND_CONTEXT);
    await bridge()?.untilEnd();
    expect(openTurn()).toBeUndefined();
    expect((await say("Hello")).status).toBe("done");
    expect((await seen()).at(-1)).toBe("You said: Hello");
    expect(prompts()).toHaveLength(2);
  });

  it("goes on after a restart of its machine, giving the result that nobody waited for any more", async () => {
    const { submit, seen, prompts, waiting, bridge, notices, dir } = await agent();
    const submitted = await submit([{ text: "Asking. " }, call("send", "wait 1")]);
    const ending = submitted.wait(BACKGROUND_CONTEXT);
    await vi.waitFor(() => expect(waiting.has("wait 1")).toBe(true), 5000);
    await bridge()?.stopMachine();
    rmSync(join(dir, ".antigravity-bridge"), { recursive: true });
    notices.push("The sandbox was replaced.");
    waiting.get("wait 1")?.("The answer");
    expect((await ending).status).toBe("done");
    const [, resumed] = prompts();
    expect(resumed).toEqual([
      expect.stringMatching(/This conversation began before this session[\s\S]*You used send/),
      expect.stringMatching(/The sandbox was replaced\.[\s\S]*Your call of send[\s\S]*The answer/),
      expect.stringContaining("The machine you work on was restarted"),
    ]);
    expect((await seen()).at(-1)).toContain("You said:");
  });

  it("tells the CLI the result of a call that took longer than it waits for one, and has it ask nothing twice", async () => {
    for (const after of [[], [{ hold: true }]]) {
      const { submit, seen, prompts, waiting, ran } = await agent(folder(), {
        BRIDGE_HOLD_MS: "100",
      });
      const submitted = await submit([call("send", "wait 1"), ...after]);
      const ending = submitted.wait(BACKGROUND_CONTEXT);
      await vi.waitFor(() => expect(waiting.has("wait 1")).toBe(true), 5000);
      await scheduler.wait(400);
      waiting.get("wait 1")?.("Sent");
      expect((await ending).status).toBe("done");
      expect(ran).toEqual(["send wait 1"]);
      expect(prompts()).toHaveLength(2);
      expect(prompts()[1]?.[0]).toContain("Your call of send is over now. Its result:\nSent");
      expect((await seen()).at(-1)).toMatch(/still waiting[\s\S]*You said:/);
    }
  });

  it("remembers the conversation on another machine, and is told only what its copy lacks", async () => {
    const store = await memoryStore();
    const { say, seen, prompts, bridge, dir } = await agent(folder(), store.env);
    const replace = async () => {
      await bridge()?.stopMachine();
      store.replaceMachine(dir);
    };
    await say("The word is heron");
    await vi.waitFor(() => expect(store.copies()).toBe(1), 5000);
    await replace();
    await say([{ remember: true }]);
    expect((await seen()).at(-1)).toMatch(
      /^I heard: The word is heron \| \[\{"remember":true\}\]$/,
    );
    expect(prompts().at(-1)).toHaveLength(1);
    await vi.waitFor(() => expect(store.copies()).toBe(2), 5000);

    store.close();
    await say("Now it is stork");
    await say("No, it is crane");
    await replace();
    await say("Which word?");
    const [missed, ...rest] = prompts().at(-1) ?? [];
    expect(rest).toEqual(["Which word?"]);
    expect(missed).toMatch(/went on without this session[\s\S]*Now it is stork[\s\S]*it is crane/);
    expect(missed).not.toContain("heron");
  });

  it("goes on by itself when the bridge was started again in a step", async () => {
    const { submit, seen, prompts, bridge } = await agent();
    const submitted = await submit([{ text: "Working. " }, { hold: true }]);
    const ending = submitted.wait(BACKGROUND_CONTEXT);
    await vi.waitFor(async () => expect((await bridge()?.events())?.length).toBe(1), 5000);
    await bridge()?.stopMachine();
    expect((await ending).status).toBe("done");
    expect(prompts().at(-1)?.[0]).toContain("The machine you work on was restarted");
    expect((await seen()).at(-1)).toContain("Working. You said:");
  });

  it("says in the chat that nobody is signed in, and asks no second time", async () => {
    const { say, seen, signIns, prompts, refuse } = await agent(folder(), {
      STAND_IN_AUTH: "none",
    });
    const result = await say("Hello");
    expect(result.status).toBe("unanswered");
    expect(await seen()).toEqual([expect.stringMatching(/^error: Not signed in to Antigravity\./)]);
    expect(signIns()).toBe(1);
    expect(prompts()).toHaveLength(0);
    refuse("runner");
    await say("Hello");
    expect((await seen()).at(-1)).toMatch(/^error: .*this agent works on a runner/);
  });

  it("ends the run with the CLI's error, and does not send its message again with the next", async () => {
    const { say, seen, prompts } = await agent();
    const failed: Array<JsonObject> = [
      { text: "Hm." },
      { fail: { code: -32_603, message: "503 overloaded" } },
    ];
    expect((await say(failed)).status).toBe("unanswered");
    expect(await seen()).toEqual([
      "Hm.",
      "error: The Antigravity CLI ended its turn: 503 overloaded",
    ]);
    expect((await say("Again")).status).toBe("done");
    expect((await seen()).at(-1)).toBe("You said: Again");
    expect(prompts().map((prompt) => prompt.at(-1))).toEqual([JSON.stringify(failed), "Again"]);
  });

  it.each(["tried again", "sent something new"])(
    "hears all it was told while signed out, once its owner is signed in and has %s",
    async (then) => {
      const dir = folder();
      const { say, seen, prompts, tryAgain } = await agent(dir);
      await say("First");
      writeFileSync(join(dir, "signed-out"), "");
      expect((await say("The flight is booked")).status).toBe("unanswered");
      await say("No bags");
      await tryAgain();
      expect((await seen()).at(-1)).toMatch(/^error: Not signed in to Antigravity\./);
      const before = prompts().length;
      rmSync(join(dir, "signed-out"));
      const result = await (then === "tried again" ? tryAgain() : say("Hello?"));
      expect(result.status).toBe("done");
      expect(
        prompts()
          .slice(before)
          .map((prompt) => prompt.at(-1)),
      ).toEqual(["The flight is booked", "No bags", ...(then === "tried again" ? [] : ["Hello?"])]);
      const answered = (await seen()).slice(-1 - Number(then !== "tried again")).join();
      expect(answered).toContain("You said: ");
    },
  );

  it("goes on after a failure the chat has shown, each time it is tried again", async () => {
    const { say, seen, prompts, tryAgain } = await agent();
    const overloaded = { fail: { code: -32_603, message: "503 overloaded" } };
    await say([call("send", "a"), { text: "Hm." }, overloaded]);
    expect((await seen()).at(-1)).toContain("503 overloaded");
    for (const _ of [1, 2]) {
      expect((await tryAgain()).status).toBe("done");
      expect((await seen()).at(-1)).toMatch(/^You said: .*Go on from there\.$/);
      await say([overloaded]);
    }
    expect(prompts()).toHaveLength(5);
  });

  it("is told what another model did, and shows that one no tool that is only for its steps", async () => {
    const { say, faux, conversation, prompts, seen } = await agent();
    await say("First");
    await conversation.configure(
      { model: { provider: "faux", modelId: "faux" } },
      BACKGROUND_CONTEXT,
    );
    let offered = "";
    faux.setResponses([
      (context) => {
        offered = JSON.stringify(
          context.messages.flatMap((message) =>
            message.role === "system" ? (message.toolsAdded ?? []).map(({ name }) => name) : [],
          ),
        );
        return fauxAssistantMessage([fauxToolCall("send", { text: "from faux" })], {
          stopReason: "toolUse",
        });
      },
      fauxAssistantMessage("The number is 7."),
    ]);
    await say("Think of a number");
    expect(offered).toContain('"send"');
    expect(offered).not.toContain('"antigravity"');
    await conversation.configure({ model: CLI }, BACKGROUND_CONTEXT);
    await say("Which one?");
    const [, last] = prompts();
    expect(last?.[0]).toMatch(
      /went on without this session[\s\S]*Think of a number[\s\S]*number is 7\./,
    );
    expect(last?.[0]).not.toContain("First");
    expect((await seen()).at(-1)).toContain("Which one?");
  });

  it("shortens the conversation without asking the CLI, which keeps its place in it", async () => {
    const { say, pi, conversation, prompts, seen } = await agent();
    await say(`Remember 7. ${"x ".repeat(60_000)}`);
    await say(`And 8. ${"y ".repeat(60_000)}`);
    const task = await conversation.compact(undefined, BACKGROUND_CONTEXT);
    const settled = await pi.waitForTask(task, BACKGROUND_CONTEXT);
    expect(settled.state.outcome.status).toBe("completed");
    expect(prompts()).toHaveLength(2);
    expect((await say("Hello")).status).toBe("done");
    expect(prompts().at(-1)).toEqual(["Hello"]);
    expect((await seen()).at(-1)).toBe("You said: Hello");
  });

  it("fails the run on a location refusal banner instead of marking it done, and resends on retry", async () => {
    const dir = folder();
    const { say, seen, prompts, tryAgain } = await agent(dir);
    writeFileSync(
      join(dir, "refused.json"),
      JSON.stringify({ shown: "This feature is not available in your location.", http: 400 }),
    );
    expect((await say("Check our security scans")).status).toBe("unanswered");
    expect(await seen()).toEqual([
      "error: The Antigravity CLI ended its turn: This feature is not available in your location.",
    ]);
    rmSync(join(dir, "refused.json"));
    expect((await tryAgain()).status).toBe("done");
    expect(prompts().map((prompt) => prompt.at(-1))).toEqual([
      "Check our security scans",
      "Check our security scans",
    ]);
    expect(received(dir, "session/new")).toHaveLength(2);
    expect((await seen()).at(-1)).toBe("You said: Check our security scans");
  });

  it("says when a limit resets, and has the CLI go on once it has", async () => {
    const dir = folder();
    const { say, seen, prompts, tryAgain, answered } = await agent(dir);
    writeFileSync(
      join(dir, "refused.json"),
      JSON.stringify(spentUntil(Date.now() + 2.8 * 3_600_000)),
    );
    expect((await say("Water the plants")).status).toBe("unanswered");
    const why =
      "error: Rate limited: your Antigravity limit for Gemini models is used up for now. It resets in about 3 hours.";
    expect(new Set(await seen())).toEqual(new Set([why]));
    expect(Number(answered[0]?.headers["retry-after"])).toBeGreaterThan(10_000);

    rmSync(join(dir, "refused.json"));
    expect((await tryAgain()).status).toBe("done");
    expect(prompts().at(-1)).toEqual([
      "Your last turn failed before it was done. Go on from there.",
    ]);
  });

  it("asks again after a lost connection, and goes on where the CLI was", async () => {
    const { say, seen, prompts } = await agent();
    const shown = "There was a network issue connecting to the server, please try again.";
    const ended = await say([
      shell("t1", "npm test", "passed"),
      { error: { shown, cause: 'request failed: Post "https://example.com": EOF' } },
    ]);
    expect(ended.status).toBe("done");
    expect(prompts()).toHaveLength(2);
    expect((await seen()).slice(-2)).toEqual([
      "error: Connection lost between the Antigravity CLI and Google.",
      "You said: Your last turn failed before it was done. Go on from there.",
    ]);
  });

  it("starts a session anew that Google refuses for what it has saved, with the message it was to answer", async () => {
    const dir = folder();
    const { say, seen, prompts } = await agent(dir);
    await say("Hello");
    const stuck = {
      shown:
        "generating and executing: resolving message[47] media: mediaresolve: request inline media budget exceeded",
    };
    const script = JSON.stringify([{ error: stuck }]);
    const ended = await say(script);
    expect(ended.status).toBe("unanswered");
    expect(received(dir, "session/new")).toHaveLength(2);
    const [earlier, , again] = prompts().at(-1) ?? [];
    expect(earlier).toContain("Hello");
    expect(again).toBe(script);
    expect((await seen()).at(-1)).toMatch(/^error: The Antigravity CLI ended its turn: resolving/);
    expect((await say("Still there?")).status).toBe("done");
  });

  it("says what its owner has to do about their Google account", async () => {
    const { say, seen, signIns } = await agent();
    const link = "https://accounts.google.com/v3/signin/continue?plt=x";
    await say([
      {
        error: google(403, "PERMISSION_DENIED", "Verify your account to continue.", [
          { reason: "VALIDATION_REQUIRED", metadata: { validation_url: link } },
        ]),
      },
    ]);
    expect((await seen()).at(-1)).toBe(
      `error: Google asks you to verify your account before you can go on using Antigravity. Do so at ${link}, then send your message again.`,
    );
    await say([{ error: google(401, "UNAUTHENTICATED", "Invalid credentials.") }]);
    expect((await seen()).at(-1)).toMatch(/^error: Not signed in to Antigravity/);
    expect(signIns()).toBe(1);
  });
});
