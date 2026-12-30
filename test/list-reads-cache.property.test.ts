import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Approval } from "../web/api.ts";
import { fc } from "./property.ts";

const agent: AgentRow = {
  id: "one",
  name: "Make a plan",
  task: "Plant a tree",
  model: "test",
  status: "idle",
  createdAt: 2,
  updatedAt: 3,
  pendingApprovals: 1,
  usageCost: 0,
  project: { id: "plants", name: "Plants" },
  watches: ["sample/trees#23"],
  schedules: [{ id: "once", time: { once: 5 }, nextAt: 5, message: "go" }],
  plan: { steps: ["Dig"], done: 0 },
  asks: [{ id: "q", question: "Which?", options: [{ label: "A" }, { label: "B" }] }],
  landings: [{ repo: "sample/trees", branch: "seed", stage: "open", over: false }],
  topics: { list: [{ title: "Trees", state: "open" }], at: 1 },
};
const approval: Approval = {
  key: "request",
  agentId: agent.id,
  taskId: "action",
  tool: "tool",
  arguments: {},
  until: 8,
  prompts: [{ author: "tester", entry: 0 }],
};

const badAgent = fc.constantFrom(
  { task: null },
  { createdAt: false },
  { updatedAt: 1e100 },
  { taskVersion: "0" },
  { access: [] },
  { activity: {} },
  { project: { name: 3 } },
  { watches: [null] },
  { watches: null },
  { schedules: [{ ...agent.schedules?.[0], time: null }] },
  { plan: { done: 0 } },
  { asks: [null] },
  { asks: [{ ...agent.asks?.[0], options: [null] }] },
  { replies: [false] },
  { landings: [{}] },
  { topics: { list: [null], at: 1 } },
  { later: "" },
  { pinned: 0 },
  { retry: [] },
  { portals: [null] },
);
const badApproval = fc.constantFrom(
  { tool: false },
  { taskId: null },
  { until: [] },
  { arguments: [] },
  { draft: null },
  { prompts: [null] },
  { prompts: [{ entry: 0 }] },
);

async function reopen(list: unknown, boot: boolean) {
  const saved = new Map([
    ["kept/list-session", JSON.stringify({ id: "session" })],
    ["kept/signed-in-at", String(Date.now())],
    ["kept/list/2", JSON.stringify({ session: "session", list })],
  ]);
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => void saved.set(name, value),
    removeItem: (name: string) => void saved.delete(name),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      visibilityState: "visible",
      querySelector: () => (boot ? { textContent: JSON.stringify(list), remove() {} } : null),
    }),
  );
  return import("../web/kept.ts");
}

afterEach(() => vi.unstubAllGlobals());

it("recovers the good rows of a saved or boot list, dropping its cursor only when a repair is due", async () => {
  const damage = fc.oneof(
    badAgent.map((fields) => ({ kind: "agent" as const, fields })),
    badApproval.map((fields) => ({ kind: "approval" as const, fields })),
    fc.constant({ kind: "repeat" as const }),
  );
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.array(damage), fc.string(), async (boot, changes, name) => {
      const one = { ...agent, name };
      const list = {
        agents: [one, { ...one, id: "two" }],
        approvals: [approval, { ...approval, agentId: "two" }],
        cursor: "next",
      };
      const agents: Array<unknown> = [...list.agents];
      const approvals: Array<unknown> = [...list.approvals];
      for (const [index, change] of changes.entries()) {
        if (change.kind === "agent") {
          agents.splice(index, 0, { ...agent, id: `bad${index}`, ...change.fields });
        } else if (change.kind === "approval") {
          approvals.splice(index, 0, { ...approval, taskId: `bad${index}`, ...change.fields });
        } else {
          agents.push(one);
          approvals.push(approval);
        }
      }
      const kept = await reopen({ ...list, agents, approvals }, boot);
      expect(kept.storedList()).toEqual({
        ...list,
        cursor: changes.length ? undefined : list.cursor,
      });
      expect(kept.wasBootedFresh()).toBe(boot && !changes.length);
      const skipped = agents.length + approvals.length - list.agents.length - list.approvals.length;
      expect(kept.takeListMiss()).toEqual(skipped ? { why: "invalid rows", skipped } : undefined);
    }),
  );
});
