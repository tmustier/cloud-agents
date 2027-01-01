import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  AgentDoc,
  createRegistry,
  Harness,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import type {
  CompactionResult,
  Conversation,
  ConversationWindow,
  EntryId,
  HarnessOptions,
  JsonObject,
  SubmissionId,
  TaskId,
} from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type { PiHarnessOptions } from "agents/harness/pi";
import { expect, it, vi } from "vite-plus/test";
import { Agent, fake, objects, temporaryState } from "./node-worker.ts";
import type { Control } from "./node-worker.ts";
import { NO_PROVIDERS } from "../src/own-providers.ts";
import type { AgentRecord } from "../src/protocol.ts";
import { REVISION } from "../src/revision.ts";

const env = fake<Env>({ OWNER: "aria", PORTAL_DOMAIN: "" });

function makeRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    owner: "aria",
    id: "cold-1",
    requester: "aria",
    task: "Check cold reads",
    name: "Cold",
    model: "faux/faux",
    pendingApprovals: 0,
    createdAt: Date.UTC(2027, 0, 1),
    updatedAt: Date.UTC(2027, 0, 1),
    status: "idle",
    sandbox: false,
    usageInput: 0,
    usageOutput: 0,
    usageCost: 0,
    ...overrides,
  };
}

function sqliteState(name: string, record: AgentRecord = makeRecord()) {
  const state = temporaryState(name);
  Object.assign(state.storage, {
    transaction: async <T>(work: () => Promise<T>) => work(),
  });
  state.storage.kv.put("record", record);
  return state;
}

function mockControl(): Control {
  const control = fake<Control>({
    noteAsked: async () => {},
    reportAgentState: async () => [],
    connectorCatalog: async () => [],
    connectorProblems: async () => [],
    connectorList: async () => [],
    ownProviders: async () => NO_PROVIDERS,
    getFile: async () => undefined,
    restoreAgents: async () => {},
    overtakeApprovals: async () => [],
  });
  objects.Control.getByName.mockClear().mockReturnValue(control);
  return control;
}

function createColdAgent(state: DurableObjectState) {
  const agent = new Agent(state, env);
  const piSpy = vi.fn(async () => {
    throw new Error("cold read must not boot PiHarness via pi()");
  });
  const sessionSpy = vi.fn(() => {
    throw new Error("cold read must not boot PiHarness via session()");
  });
  Object.assign(agent.harness, { pi: piSpy, session: sessionSpy });
  return { agent, piSpy, sessionSpy };
}

async function openWarmAgent(state: DurableObjectState) {
  mockControl();
  const storage = await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" });
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const options: HarnessOptions = {
    models,
    registry,
    now: () => 1_000_000,
    onWake: () => {},
  };
  const agent = new Agent(state, env);
  const {
    options: { harness: open },
  } = fake<{ options: PiHarnessOptions }>(agent.harness);
  const pi = await open({
    context,
    storage,
    onWake: () => {},
    instrument: () => options,
  });
  const root = await pi.root(context);
  const session = {
    entries: (query: Parameters<Conversation["entries"]>[0], limit: number) =>
      root.entries(query, limit, undefined, context),
    watch: (window?: ConversationWindow) => root.watch(context, window),
  };
  const sessionSpy = vi.fn(() => session);
  Object.assign(agent.harness, {
    pi: async () => pi,
    session: sessionSpy,
    root: async () => root,
  });
  return {
    agent,
    pi,
    root,
    storage,
    sessionSpy,
    async close() {
      await pi.close(context);
      await storage.close(context);
    },
  };
}

function userEntry(text: string, at: number, source = "user") {
  return {
    kind: "cloud.message",
    data: { source, author: "aria", requester: "aria", messageId: `msg-${at}` },
    model: [{ role: "user" as const, content: text, timestamp: at }],
  };
}

function assistantTextEntry(text: string, at: number) {
  return {
    kind: "pi.assistant",
    model: [
      {
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        api: "anthropic-messages" as const,
        provider: "faux",
        model: "faux",
        usage: {
          input: 100,
          output: 20,
          cacheRead: 80,
          cacheWrite: 0,
          totalTokens: 200,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop" as const,
        timestamp: at,
      },
    ],
  };
}

function assistantToolCallEntry(callId: string, name: string, args: JsonObject, at: number) {
  return {
    kind: "pi.assistant",
    model: [
      {
        role: "assistant" as const,
        content: [{ type: "toolCall" as const, id: callId, name, arguments: args }],
        api: "anthropic-messages" as const,
        provider: "faux",
        model: "faux",
        usage: {
          input: 50,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 60,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse" as const,
        timestamp: at,
      },
    ],
  };
}

function toolResultEntry(callId: string, name: string, text: string, at: number) {
  return {
    kind: "pi.toolResult",
    model: [
      {
        role: "toolResult" as const,
        toolCallId: callId,
        toolName: name,
        content: [{ type: "text" as const, text }],
        isError: false,
        timestamp: at,
      },
    ],
  };
}

it("serves sinceAsked from cold SQLite on KV miss, hits KV without SQL or harness boot, and invalidates via clearViews", async () => {
  using state = sqliteState("cold-since");

  {
    const storage = await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" });
    const models = createModels();
    const pi = await Harness.open(
      storage,
      { models, registry: createRegistry(), onWake: () => {} },
      context,
    );
    const root = await pi.root(context, {
      agent: { model: { provider: "faux", modelId: "faux" }, thinkingLevel: "medium" },
    });
    await root.commit(async (tx) => {
      await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("First question", 1000));
      await tx.appendEntry(
        ROOT_CONVERSATION_ID,
        assistantToolCallEntry("c1", "send_file", { path: "/tmp/chart.png", note: "Chart" }, 1010),
      );
      await tx.appendEntry(
        ROOT_CONVERSATION_ID,
        toolResultEntry(
          "c1",
          "send_file",
          "Uploaded file f1: chart.png (image/png, 120 bytes)",
          1020,
        ),
      );
      await tx.appendEntry(ROOT_CONVERSATION_ID, assistantTextEntry("Here is the chart.", 1030));
      await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("Looks great, what next?", 2000));
      await tx.appendEntry(ROOT_CONVERSATION_ID, assistantTextEntry("Ready to ship.", 2010));
    }, context);
    await pi.close(context);
    await storage.close(context);
  }

  mockControl();
  const cold1 = createColdAgent(state);
  const firstResult = await cold1.agent.sinceAsked();
  expect(cold1.piSpy).not.toHaveBeenCalled();
  expect(cold1.sessionSpy).not.toHaveBeenCalled();
  expect(objects.Control.getByName).not.toHaveBeenCalled();
  expect(firstResult.asked?.parts[0]).toEqual({ type: "text", text: "Looks great, what next?" });
  expect(firstResult.answer?.parts[0]).toEqual({ type: "text", text: "Ready to ship." });
  expect(state.storage.kv.get("sinceAsked")).toEqual({ revision: REVISION, value: firstResult });

  const cold2 = createColdAgent(state);
  const sqlSpy = vi.spyOn(state.storage.sql, "exec");
  const cachedResult = await cold2.agent.sinceAsked();
  expect(cachedResult).toEqual(firstResult);
  expect(sqlSpy).not.toHaveBeenCalled();
  expect(cold2.piSpy).not.toHaveBeenCalled();
  expect(cold2.sessionSpy).not.toHaveBeenCalled();
  expect(objects.Control.getByName).not.toHaveBeenCalled();
  sqlSpy.mockRestore();

  state.storage.kv.put("sinceAsked", {
    revision: "stale-revision",
    value: { before: [], sent: [] },
  });
  const cold3 = createColdAgent(state);
  const recomputed = await cold3.agent.sinceAsked();
  expect(recomputed).toEqual(firstResult);
  expect(cold3.piSpy).not.toHaveBeenCalled();
  expect(cold3.sessionSpy).not.toHaveBeenCalled();
  expect(state.storage.kv.get("sinceAsked")).toEqual({ revision: REVISION, value: firstResult });

  const warm = await openWarmAgent(state);
  expect(await warm.agent.sinceAsked()).toEqual(firstResult);

  await warm.root.commit(async (tx) => {
    await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("Ship it now", 3000));
    await tx.appendEntry(ROOT_CONVERSATION_ID, assistantTextEntry("Shipped.", 3010));
  }, context);

  expect(state.storage.kv.get("sinceAsked")).toBeUndefined();

  const updated = await warm.agent.sinceAsked();
  expect(updated.asked?.parts[0]).toEqual({ type: "text", text: "Ship it now" });
  expect(updated.answer?.parts[0]).toEqual({ type: "text", text: "Shipped." });
  expect(state.storage.kv.get("sinceAsked")).toEqual({ revision: REVISION, value: updated });

  await warm.close();
  expect(state.storage.kv.get("sinceAsked")).toBeUndefined();
});

it("cold timelineSnapshot, timelinePage, and timelineEntry match warm harness identically without booting harness", async () => {
  using state = sqliteState("cold-timeline");
  const entryIds: Array<number> = [];
  let clippedEntryId = 0;

  {
    const storage = await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" });
    const models = createModels();
    const pi = await Harness.open(
      storage,
      { models, registry: createRegistry(), onWake: () => {} },
      context,
    );
    const root = await pi.root(context, {
      agent: { model: { provider: "faux", modelId: "faux" }, thinkingLevel: "high" },
    });
    await root.commit(async (tx) => {
      const opening = await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("Opening task", 1000));
      entryIds.push(Number(opening.id));
      const a1 = await tx.appendEntry(
        ROOT_CONVERSATION_ID,
        assistantTextEntry("Initial ack", 1010),
      );
      entryIds.push(Number(a1.id));

      const turnPrompt = await tx.appendEntry(
        ROOT_CONVERSATION_ID,
        userEntry("Run long investigation", 2000),
      );
      entryIds.push(Number(turnPrompt.id));

      const longText = "x".repeat(12_000);
      for (let i = 0; i < 28; i++) {
        const call = await tx.appendEntry(
          ROOT_CONVERSATION_ID,
          assistantToolCallEntry(`call-${i}`, "bash", { command: `echo ${i}` }, 2100 + i * 10),
        );
        const res = await tx.appendEntry(
          ROOT_CONVERSATION_ID,
          toolResultEntry(`call-${i}`, "bash", i === 20 ? longText : `output-${i}`, 2105 + i * 10),
        );
        entryIds.push(Number(call.id), Number(res.id));
        if (i === 20) {
          clippedEntryId = Number(res.id);
        }
      }
      const finalAnswer = await tx.appendEntry(
        ROOT_CONVERSATION_ID,
        assistantTextEntry("Investigation complete.", 5000),
      );
      entryIds.push(Number(finalAnswer.id));

      const live = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID);
      live.runFailure = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        taskId: 99 as TaskId,
        inputs: [],
        reason: "model_error",
        detail: "503 unavailable",
      };
      live.compactionFailure = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        taskId: 98 as TaskId<CompactionResult>,
        trigger: "manual",
        error: "compaction failed",
      };

      const inbox = await tx.doc(InboxDoc, ROOT_CONVERSATION_ID);
      inbox.items.push({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        id: 500 as SubmissionId,
        mode: "followUp",
        content: "Queued after failure",
        entry: {
          kind: "cloud.message",
          data: { source: "user", author: "aria", messageId: "queued-1" },
        },
      });
    }, context);
    await pi.close(context);
    await storage.close(context);
  }

  mockControl();
  const cold = createColdAgent(state);
  const newestId = entryIds.at(-1) ?? 0;
  const recentId = entryIds.at(-4) ?? 0;
  const oldId = entryIds[1] ?? 0;

  const coldFull = await cold.agent.timelineSnapshot();
  const coldAtTip = await cold.agent.timelineSnapshot({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
    from: (newestId + 1) as EntryId,
    revision: REVISION,
  });
  const coldDelta = await cold.agent.timelineSnapshot({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
    from: (recentId + 1) as EntryId,
    revision: REVISION,
  });
  const coldFarBehind = await cold.agent.timelineSnapshot({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
    from: (oldId + 1) as EntryId,
    revision: REVISION,
  });
  const coldInvalidCursor = await cold.agent.timelineSnapshot({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
    from: 999_999 as EntryId,
    revision: REVISION,
  });
  const coldWrongRevision = await cold.agent.timelineSnapshot({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
    from: (newestId + 1) as EntryId,
    revision: "old-build",
  });

  expect(coldFull.earlier).toBeDefined();
  expect(coldFull.opening?.parts[0]).toEqual({ type: "text", text: "Opening task" });
  expect(coldFull.prompt?.parts[0]).toEqual({ type: "text", text: "Run long investigation" });
  expect(coldFull.beforePrompt).toBeDefined();
  expect(coldFull.live.model).toBe("faux/faux");
  expect(coldFull.live.thinking).toBe("high");
  expect(coldFull.live.failure?.reason).toBe("model_error");
  expect(coldFull.live.compactionFailure).toBe("compaction failed");
  expect(coldFull.live.queued).toHaveLength(1);
  expect(coldAtTip.after).toBe(newestId);
  expect(coldAtTip.entries).toEqual([]);
  expect(coldDelta.after).toBe(recentId);
  expect(coldDelta.entries).toHaveLength(3);
  expect(coldFarBehind.after).toBeUndefined();
  expect(coldFarBehind.earlier).toBe(coldFull.earlier);

  const coldPage = await cold.agent.timelinePage(coldFull.earlier ?? 1);
  const coldClippedEntry = await cold.agent.timelineEntry(clippedEntryId);
  const coldMissingEntry = await cold.agent.timelineEntry(999_999);
  const coldZeroEntry = await cold.agent.timelineEntry(0);

  expect(cold.piSpy).not.toHaveBeenCalled();
  expect(cold.sessionSpy).not.toHaveBeenCalled();
  expect(objects.Control.getByName).not.toHaveBeenCalled();

  const warm = await openWarmAgent(state);
  try {
    expect(coldFull).toEqual(await warm.agent.timelineSnapshot());
    expect(coldAtTip).toEqual(
      await warm.agent.timelineSnapshot({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        from: (newestId + 1) as EntryId,
        revision: REVISION,
      }),
    );
    expect(coldDelta).toEqual(
      await warm.agent.timelineSnapshot({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        from: (recentId + 1) as EntryId,
        revision: REVISION,
      }),
    );
    expect(coldFarBehind).toEqual(
      await warm.agent.timelineSnapshot({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        from: (oldId + 1) as EntryId,
        revision: REVISION,
      }),
    );
    expect(coldInvalidCursor).toEqual(
      await warm.agent.timelineSnapshot({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        from: 999_999 as EntryId,
        revision: REVISION,
      }),
    );
    expect(coldWrongRevision).toEqual(
      await warm.agent.timelineSnapshot({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        from: (newestId + 1) as EntryId,
        revision: "old-build",
      }),
    );
    expect(coldPage).toEqual(await warm.agent.timelinePage(coldFull.earlier ?? 1));
    expect(coldClippedEntry).toEqual(await warm.agent.timelineEntry(clippedEntryId));
    expect(coldMissingEntry).toBeUndefined();
    expect(coldZeroEntry).toBeUndefined();
    const firstPart = coldClippedEntry?.parts[0];
    expect(firstPart?.type === "tool_result" ? firstPart.text.length : 0).toBe(12_000);
  } finally {
    await warm.close();
  }
});

it("falls back to the harness when LiveDoc shows an active run", async () => {
  using state = sqliteState("cold-active");
  let entryId = 0;

  const storage = await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" });
  const models = createModels();
  const pi = await Harness.open(
    storage,
    { models, registry: createRegistry(), onWake: () => {} },
    context,
  );
  try {
    const root = await pi.root(context);
    await root.commit(async (tx) => {
      const entry = await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("Running task", 1000));
      entryId = Number(entry.id);
      const live = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID);
      live.run = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        taskId: 42 as TaskId,
        inputs: [],
        turns: 1,
      };
      live.tools = [
        {
          callId: "c-run",
          name: "bash",
          status: "running",
          output: "running...",
        },
      ];
      const agentDoc = await tx.doc(AgentDoc, ROOT_CONVERSATION_ID);
      agentDoc.model = { provider: "faux", modelId: "faux" };
    }, context);

    const agent = new Agent(state, env);
    const session = {
      entries: (query: Parameters<Conversation["entries"]>[0], limit: number) =>
        root.entries(query, limit, undefined, context),
      watch: (window?: ConversationWindow) => root.watch(context, window),
    };
    const sessionSpy = vi.fn(() => session);
    Object.assign(agent.harness, {
      pi: async () => pi,
      session: sessionSpy,
    });

    const snapshot = await agent.timelineSnapshot();
    expect(sessionSpy).toHaveBeenCalledTimes(1);
    expect(snapshot.live.busy).toBe(true);
    expect(snapshot.live.tools).toEqual([
      { callId: "c-run", name: "bash", status: "running", output: "running..." },
    ]);

    const page = await agent.timelinePage(entryId);
    expect(page.entries).toHaveLength(1);
    expect(sessionSpy).toHaveBeenCalledTimes(2);

    const entry = await agent.timelineEntry(entryId);
    expect(entry?.id).toBe(entryId);
    expect(sessionSpy).toHaveBeenCalledTimes(3);

    const asked = await agent.sinceAsked();
    expect(asked.asked?.id).toBe(entryId);
    expect(sessionSpy).toHaveBeenCalledTimes(4);
  } finally {
    await pi.close(context);
    await storage.close(context);
  }
});

it("matches warm output for helper agents and migrates older LiveDoc versions on cold reads", async () => {
  using state = sqliteState("cold-helper", makeRecord({ id: "helper-1", parentId: "parent-1" }));

  {
    const storage = await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" });
    const models = createModels();
    const pi = await Harness.open(
      storage,
      { models, registry: createRegistry(), onWake: () => {} },
      context,
    );
    const root = await pi.root(context);
    await root.commit(async (tx) => {
      await tx.appendEntry(ROOT_CONVERSATION_ID, userEntry("Parent delegated task", 1000, "agent"));
      await tx.appendEntry(ROOT_CONVERSATION_ID, assistantTextEntry("Done for parent.", 1010));
      const live = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID);
      live.compactionFailure = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable ids are branded numbers.
        taskId: 77 as TaskId<CompactionResult>,
        trigger: "manual",
        error: "v1 compaction error",
      };
    }, context);
    await pi.close(context);
    await storage.close(context);
  }

  state.storage.sql.exec(
    `UPDATE pi_document_revisions
     SET version = 1,
         content = json_object('compactionFailure', json_object('taskId', 77, 'reason', 'manual', 'error', 'v1 compaction error'))
     WHERE document_id = (SELECT id FROM pi_documents WHERE kind = 'pi.live' AND retired_at IS NULL)`,
  );

  mockControl();
  const cold = createColdAgent(state);
  const coldSnap = await cold.agent.timelineSnapshot();
  const coldAsked = await cold.agent.sinceAsked();
  expect(cold.piSpy).not.toHaveBeenCalled();
  expect(cold.sessionSpy).not.toHaveBeenCalled();
  expect(coldSnap.live.compactionFailure).toBe("v1 compaction error");
  expect(coldAsked.asked?.parts[0]).toEqual({ type: "text", text: "Parent delegated task" });
  expect(coldAsked.answer?.parts[0]).toEqual({ type: "text", text: "Done for parent." });

  const warm = await openWarmAgent(state);
  try {
    expect(coldSnap).toEqual(await warm.agent.timelineSnapshot());
    state.storage.kv.delete("sinceAsked");
    expect(coldAsked).toEqual(await warm.agent.sinceAsked());
  } finally {
    await warm.close();
  }
});
