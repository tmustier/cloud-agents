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
import { obj } from "@earendil-works/pi-schema";
import type { Observation } from "everystate";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { approvalExtension, approvalReceipts } from "../src/approvals.ts";
import type { ApprovalRecord } from "../src/approvals.ts";
import { assertConforms } from "./conform.ts";
import { Agent, Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";
import { fc } from "./property.ts";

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
  { key, agentId: id, taskId }: ApprovalRecord,
  allow: boolean,
  reason?: string,
): Promise<Response> {
  const request = new Request(`https://worker.test/approvals/${key}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.API_TOKEN}` },
    body: JSON.stringify({ agentId: id, taskId, allow, reason }),
  });
  return worker.fetch(request, env, fake<ExecutionContext>({}));
}

async function setupCall() {
  const durable = nodeState(agentId);
  let pi!: Harness;
  let agent!: Agent;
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
  const control = new Control(nodeState("control"), env);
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
        defineTool({ name: "send", description: "Send", parameters: obj({}), execute: send }),
      ],
    }),
  );
  registry.install(
    approvalExtension(
      () => true,
      async () => identity,
      (ask) => control.requestApproval(agentId, ask),
      receipts.remember,
    ),
  );
  const storage = new MemoryStorage();
  vi.spyOn(storage, "close").mockResolvedValue(undefined);
  const asleep = Promise.withResolvers<void>();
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
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("send", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("Done."),
  ]);
  await root.submit({ type: "input", content: "Send." }, context);
  await asleep.promise;
  const [call] = control.approvals(true);
  if (!call) {
    throw new Error("Missing approval");
  }
  const trace: Array<Observation> = [];
  const observe = (action: string, params?: Array<unknown>) => {
    const row = control
      .approvals(false)
      .find(
        (one) => one.agentId === call.agentId && one.taskId === call.taskId && one.key === call.key,
      );
    const decision =
      row?.decision === undefined
        ? "none"
        : row.decision.allow
          ? "allow"
          : row.decision.wrote === true
            ? "overtaken"
            : "refuse";
    trace.push({
      action,
      ...(params !== undefined && params.length > 0 && { params }),
      state: {
        decision,
        delivered: row?.deliveredAt !== undefined,
        withdrawn: row?.withdrawnAt !== undefined,
        expired: Date.now() >= call.until,
        receipt: receipts.has(call.taskId, call.key),
        execCount: send.mock.calls.length,
      },
    });
  };
  const restart = async () => {
    await pi.close(context);
    start();
    pi = await open();
    pi.resume();
  };
  return {
    control,
    get agent() {
      return agent;
    },
    get pi() {
      return pi;
    },
    call,
    send,
    receipts,
    trace,
    observe,
    restart,
    close: async () => {
      await pi.close(context);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("conforms to ApprovalLifecycle across lost acknowledgements, sync recovery and reopen", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  {
    const envCall = await setupCall();
    try {
      const { control, call, observe, trace, restart } = envCall;
      control.decide(call.key, true, undefined, call);
      observe("Decide", [true]);
      vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(() => {
        throw new Error("Lost Control ack");
      });
      expect((await post(call, true)).status).toBe(500);
      await envCall.pi.waitForIdle(context);
      observe("DeliverSignal", [false]);
      await restart();
      vi.spyOn(Date, "now").mockReturnValue(call.until);
      observe("Expire");
      vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(() => {
        throw new Error("Still unreachable");
      });
      expect(await envCall.agent.sync.onJob()).toHaveProperty("rescheduleAt");
      observe("ConfirmReceipt", [false]);
      await envCall.agent.sync.onJob();
      observe("ConfirmReceipt", [true]);
      assertConforms("ApprovalLifecycle", trace);
    } finally {
      await envCall.close();
    }
  }

  {
    const envCall = await setupCall();
    try {
      const { control, call, observe, trace, restart } = envCall;
      control.decide(call.key, true, undefined, call);
      observe("Decide", [true]);
      await restart();
      await envCall.pi.waitForIdle(context);
      observe("ReopenRecover");
      expect(control.closeUndelivered(call.agentId, call.taskId, call.key)).toBe(true);
      observe("CloseUndelivered");
      assertConforms("ApprovalLifecycle", trace);
    } finally {
      await envCall.close();
    }
  }

  {
    const envCall = await setupCall();
    try {
      const { control, call, observe, trace } = envCall;
      expect(control.overtakeApprovals(agentId)).toEqual([{ taskId: call.taskId, key: call.key }]);
      observe("Overtake");
      expect(await envCall.agent.decide(call.taskId, call.key, false)).toBe("delivered");
      await envCall.pi.waitForIdle(context);
      observe("DeliverSignal", [true]);
      if (envCall.receipts.has(call.taskId, call.key)) {
        await envCall.agent.sync.onJob();
        observe("ConfirmReceipt", [true]);
      }
      assertConforms("ApprovalLifecycle", trace);
    } finally {
      await envCall.close();
    }
  }

  {
    const envCall = await setupCall();
    try {
      const { call, observe, trace } = envCall;
      await (await envCall.pi.root(context)).abort(context);
      await envCall.pi.waitForIdle(context);
      observe("AbortTask");
      await envCall.agent.sync.onJob();
      observe("WithdrawOpen");
      expect((await post(call, true)).status).toBe(409);
      assertConforms("ApprovalLifecycle", trace);
    } finally {
      await envCall.close();
    }
  }
});

type Scenario = {
  kind: "allow" | "refuse" | "overtake" | "abort_open" | "abort_committed" | "expire_open";
  delivery: "ok" | "lost_pi" | "lost_control" | "reopen";
  recovery: "press" | "sync" | "sync_retry";
};

const scenario: fc.Arbitrary<Scenario> = fc.record({
  kind: fc.constantFrom(
    "allow",
    "refuse",
    "overtake",
    "abort_open",
    "abort_committed",
    "expire_open",
  ),
  delivery: fc.constantFrom("ok", "lost_pi", "lost_control", "reopen"),
  recovery: fc.constantFrom("press", "sync", "sync_retry"),
});

function lostAck(): never {
  throw new Error("lost ack");
}

it("follows ApprovalLifecycle across generated decisions, faults, aborts, overtakes and expiries", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await fc.assert(
    fc.asyncProperty(scenario, async ({ kind, delivery, recovery }) => {
      const envCall = await setupCall();
      try {
        const { control, call, send, receipts, observe, trace, restart } = envCall;
        if (kind === "abort_open") {
          await (await envCall.pi.root(context)).abort(context);
          await envCall.pi.waitForIdle(context);
          observe("AbortTask");
          await envCall.agent.sync.onJob();
          observe("WithdrawOpen");
        } else if (kind === "expire_open") {
          vi.spyOn(Date, "now").mockReturnValue(call.until);
          envCall.pi.resume();
          await envCall.pi.waitForIdle(context);
          observe("Expire");
        } else if (kind === "abort_committed") {
          control.decide(call.key, true, undefined, call);
          observe("Decide", [true]);
          await (await envCall.pi.root(context)).abort(context);
          await envCall.pi.waitForIdle(context);
          observe("AbortTask");
          expect((await post(call, true)).status).toBe(409);
          observe("CloseUndelivered");
        } else {
          const allow = kind === "allow";
          if (kind === "overtake") {
            control.overtakeApprovals(agentId);
            observe("Overtake");
          } else {
            control.decide(call.key, allow, undefined, call);
            observe("Decide", [allow]);
          }
          if (delivery === "reopen") {
            await restart();
            await envCall.pi.waitForIdle(context);
            observe("ReopenRecover");
          } else {
            if (delivery === "lost_control") {
              vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(lostAck);
            } else if (delivery === "lost_pi") {
              vi.mocked(envCall.agent.harness.signal).mockImplementationOnce(
                async (id, token, key, value) => {
                  await envCall.pi.signal(id, token, key, value, context);
                  return lostAck();
                },
              );
            }
            if (kind === "overtake") {
              if (delivery === "ok") {
                await envCall.agent.decide(call.taskId, call.key, false);
              } else {
                await expect(envCall.agent.decide(call.taskId, call.key, false)).rejects.toThrow(
                  "lost ack",
                );
              }
            } else {
              const res = await post(call, allow);
              expect(res.status).toBe(delivery === "ok" ? 200 : 500);
            }
            await envCall.pi.waitForIdle(context);
            observe("DeliverSignal", [delivery === "ok"]);
            if (delivery !== "ok") {
              await restart();
              if (recovery === "press" && kind !== "overtake") {
                const retry = await post(call, allow);
                expect(retry.status).toBe(200);
                observe("ConfirmReceipt", [true]);
              } else {
                if (recovery === "sync_retry") {
                  vi.spyOn(control, "markApprovalDelivered").mockImplementationOnce(lostAck);
                  await envCall.agent.sync.onJob();
                  observe("ConfirmReceipt", [false]);
                }
                await envCall.agent.sync.onJob();
                observe("ConfirmReceipt", [true]);
              }
            } else if (receipts.has(call.taskId, call.key)) {
              await envCall.agent.sync.onJob();
              observe("ConfirmReceipt", [true]);
            }
          }
        }
        expect(receipts.pending()).toEqual([]);
        expect(send).toHaveBeenCalledTimes(kind === "allow" ? 1 : 0);
        assertConforms("ApprovalLifecycle", trace);
      } finally {
        await envCall.close();
      }
    }),
    { numRuns: 30 },
  );
});
