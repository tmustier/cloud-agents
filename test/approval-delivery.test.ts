import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { worker, Agent, Control, Directory, objects, fake, nodeState } from "./node-worker.ts";
import { approvalExtension, approvalReceipts, UNANSWERED } from "../src/approvals.ts";
import type { ApprovalRecord } from "../src/approvals.ts";
import { reasonIn } from "../src/call-reason.ts";
import { digest, viewOf } from "../src/approvals.ts";

let control: Control;
let agent: Agent;
let pi: Harness;
const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
  API_TOKEN: "test",
});
const agentId = "a";
const identity = { owner: env.OWNER, requester: env.OWNER };

function post(
  { key, agentId, taskId }: ApprovalRecord,
  allow: boolean,
  reason?: string,
): Promise<Response> {
  const request = new Request(`https://worker.test/approvals/${key}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.API_TOKEN}` },
    body: JSON.stringify({ agentId, taskId, allow, reason }),
  });
  return worker.fetch(request, env, fake<ExecutionContext>({}));
}

async function withoutReason(tool: string, args: JsonObject) {
  const { reason, rest } = reasonIn(args);
  return reason === undefined ? true : { tool, args: rest, reason };
}

async function parked(said: Record<string, string> = {}) {
  const durable = nodeState(agentId);
  const start = () => {
    agent = new Agent(durable, env);
    Object.assign(agent.harness, {
      pi: async () => pi,
      pending: async () => [],
      session: () => ({ entries: async () => ({ items: [] }) }),
    });
    vi.mocked(agent.harness.signal).mockImplementation((id, token, key, value) =>
      pi.signal(id, token, key, value, context),
    );
  };
  control = new Control(nodeState("control"), env);
  const report = control.reportAgentState.bind(control);
  Object.assign(control, {
    reportAgentState: async (...args: Parameters<typeof report>) => report(...args),
  });
  objects.Control.getByName.mockReturnValue(control);
  objects.Agent.getByName.mockImplementation(() => agent);
  objects.Directory.getByName.mockReturnValue(new Directory(nodeState("directory"), env));
  start();
  const { record } = control.spawnAgent({
    id: agentId,
    ...identity,
    name: "test",
    model: "faux",
    task: "send",
  });
  durable.storage.kv.put("record", record);
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const send = vi.fn(async () => ({ output: [] }));
  const registry = createRegistry();
  const receipts = approvalReceipts(durable.storage.kv);
  registry.install(
    defineExtension({
      name: "mail",
      tools: [
        defineTool({
          name: "send",
          description: "Send",
          parameters: obj({ to: opt(str()), reason: opt(str()) }),
          execute: send,
        }),
      ],
    }),
  );
  registry.install(
    approvalExtension(
      withoutReason,
      async () => identity,
      (ask) => control.requestApproval(agentId, ask),
      receipts.remember,
    ),
  );
  const storage = new MemoryStorage();
  vi.spyOn(storage, "close").mockResolvedValue(undefined);
  let asleep = Promise.withResolvers<void>();
  const open = () =>
    Harness.open(
      storage,
      {
        models,
        registry,
        now: () => Date.now(),
        onWake: ({ active, at }) => {
          if (!active && at !== undefined) {
            asleep.resolve();
          }
        },
      },
      context,
    );
  pi = await open();
  const root = await pi.root(context, { agent: { model: { provider: "faux", modelId: "faux" } } });
  const ask = async () => {
    asleep = Promise.withResolvers<void>();
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("send", said), { stopReason: "toolUse" }),
      fauxAssistantMessage("Done."),
    ]);
    await root.submit({ type: "input", content: "Send." }, context);
    await asleep.promise;
    const [call] = control.approvals(true);
    if (!call) {
      throw new Error("Missing approval");
    }
    return call;
  };
  const call = await ask();
  const restart = async () => {
    await pi.close(context);
    start();
    pi = await open();
    pi.resume();
  };
  return { call, send, restart, receipts, ask };
}

afterEach(async () => {
  await pi.close(context);
  vi.restoreAllMocks();
});

it.each([true, false])(
  "honours the first decision (%s) and reason across competing presses",
  async (allow) => {
    const { call, send } = await parked();
    const decided = control.decide(call.key, allow, "first", call);
    expect(control.approvals(true)).toEqual([]);
    expect(control.approvals(false)[0]?.deliveredAt).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    const replies = await Promise.all([
      post(call, allow, "second"),
      post(call, !allow),
      post(call, allow),
    ]);
    expect(replies.map(({ status }) => status)).toEqual([200, 409, 200]);
    expect(await replies[0]?.json()).toMatchObject(decided);
    await pi.waitForIdle(context);
    expect(send).toHaveBeenCalledTimes(allow ? 1 : 0);
    if (!allow) {
      const root = await pi.root(context);
      expect(JSON.stringify((await root.context(context)).messages)).toContain("They said: first");
    }
    expect(control.approvals(false)).toMatchObject([
      { decision: { allow, reason: "first" }, deliveredAt: expect.any(Number) },
    ]);
    expect(control.approvals(false)[0]?.withdrawnAt).toBeUndefined();
  },
);

it("shows its owner why a call is made, and decides on the call without the reason", async () => {
  const { call, send } = await parked({ to: "venue@example.com", reason: "To book the terrace." });
  expect(JSON.parse(call.argumentsJson)).toEqual({
    to: "venue@example.com",
    reason: "To book the terrace.",
  });
  expect(viewOf(call).why).toBe("To book the terrace.");
  expect(call.key).toBe(await digest("send", JSON.stringify({ to: "venue@example.com" })));
  expect((await post(call, true)).status).toBe(200);
  await pi.waitForIdle(context);
  expect(send).toHaveBeenCalledTimes(1);
});

it("recovers a committed decision on reopen before the signal arrives", async () => {
  const { call, send, restart } = await parked();
  control.decide(call.key, true, undefined, call);
  await restart();
  await pi.waitForIdle(context);
  expect(send).toHaveBeenCalledTimes(1);
  expect(control.approvals(false)[0]?.deliveredAt).toBeDefined();
  expect(control.approvals(false)[0]?.withdrawnAt).toBeUndefined();
  expect((await post(call, true)).status).toBe(409);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["withdrawn", "expired"])(
  "the %s card cannot decide the next identical call",
  async (ending) => {
    const { call, send, ask } = await parked();
    if (ending === "withdrawn") {
      await (await pi.root(context)).abort(context);
      await pi.waitForIdle(context);
      await agent.sync.onJob();
      expect(control.approvals(false)[0]?.withdrawnAt).toBeDefined();
    } else {
      vi.spyOn(Date, "now").mockReturnValue(call.until);
      pi.resume();
      await pi.waitForIdle(context);
      const root = await pi.root(context);
      expect(JSON.stringify((await root.context(context)).messages)).toContain(UNANSWERED);
    }
    expect(control.approvals(true)).toEqual([]);
    const next = await ask();
    expect(next.key).toBe(call.key);
    expect(next.taskId).not.toBe(call.taskId);
    expect((await post(call, true)).status).toBe(409);
    expect(control.approvals(true)).toMatchObject([{ taskId: next.taskId }]);
    expect(send).not.toHaveBeenCalled();
    expect((await post(next, true)).status).toBe(200);
    await pi.waitForIdle(context);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it("withdraws a decision when the task stops between commit and delivery", async () => {
  const { call, send, receipts } = await parked();
  control.decide(call.key, true, undefined, call);
  expect(control.approvedCard(agentId, call.taskId, call.key)).toEqual({});
  await (await pi.root(context)).abort(context);
  expect((await post(call, true)).status).toBe(409);
  const [ended] = control.approvals(false);
  expect(ended?.withdrawnAt).toBeDefined();
  expect(control.approvedCard(agentId, call.taskId, call.key)).toBeUndefined();
  expect(ended?.deliveredAt).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
  expect(receipts.pending()).toEqual([]);
});

it.each([
  ["Control", "press"],
  ["Pi", "press"],
  ["Control", "sync"],
  ["Pi", "sync"],
])(
  "keeps a delivered call when %s loses the acknowledgement, then recovers by %s",
  async (where, recovery) => {
    const { call, send, restart, receipts } = await parked();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const lost = () => {
      throw new Error(`Lost acknowledgement from ${where}`);
    };
    if (where === "Control") {
      vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(lost);
    } else {
      vi.mocked(agent.harness.signal).mockImplementationOnce(async (id, token, key, value) => {
        await pi.signal(id, token, key, value, context);
        return lost();
      });
    }
    expect((await post(call, true)).status).toBe(500);
    await pi.waitForIdle(context);
    expect(send).toHaveBeenCalledTimes(1);
    expect(control.approvals(false)[0]?.deliveredAt).toBeUndefined();
    await restart();
    if (recovery === "press") {
      const retry = await post(call, true);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ delivered: "duplicate" });
    } else {
      vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(lost);
      expect(await agent.sync.onJob()).toHaveProperty("rescheduleAt");
      expect(receipts.pending()).toHaveLength(1);
      await agent.sync.onJob();
    }
    await pi.waitForIdle(context);
    expect(receipts.pending()).toEqual([]);
    expect(control.approvals(false)[0]?.withdrawnAt).toBeUndefined();
    expect(control.approvals(false)[0]?.deliveredAt).toBeDefined();
    expect(send).toHaveBeenCalledTimes(1);
  },
);
