import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { canArchive } from "../clients/pi-roam/shared/agent-tree.ts";
import {
  applyDecisions,
  applyLiveBusy,
  applyPendingAnswers,
  asWorking,
  classifyArrival,
  computeRowMotion,
  computeScrollCompensation,
  InteractionGate,
} from "../web/list-motion.ts";
import type { HeldFor, MeasuredItem } from "../web/list-motion.ts";
import { sectionsOf } from "../web/sections.ts";

const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: id,
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 1000,
  updatedAt: 1000,
  ...more,
});

describe("applyLiveBusy", () => {
  it("moves an answered question or idle chat to running without waiting for the next poll", () => {
    const list = [
      agent("asking", { needsYou: "question" }),
      agent("done"),
      agent("other", { needsYou: "question" }),
    ];
    expect(applyLiveBusy(list, { id: "asking", busy: true })).toEqual([
      agent("asking", { status: "running", needsYou: undefined }),
      agent("done"),
      agent("other", { needsYou: "question" }),
    ]);
    expect(applyLiveBusy(list, { id: "done", busy: true })).toEqual([
      agent("asking", { needsYou: "question" }),
      agent("done", { status: "running" }),
      agent("other", { needsYou: "question" }),
    ]);
  });

  it("never clears a pending approval when the live stream reports busy", () => {
    const list = [
      agent("approval", {
        status: "waiting_approval",
        pendingApprovals: 1,
        needsYou: "approval",
      }),
    ];
    expect(applyLiveBusy(list, { id: "approval", busy: true })).toBe(list);
  });

  it("clears running back to idle when the live stream settles", () => {
    const list = [agent("running", { status: "running" })];
    expect(applyLiveBusy(list, { id: "running", busy: false })).toEqual([
      agent("running", { status: "idle" }),
    ]);
  });

  it("drops stale idle activity when starting a run and keeps open asks on already-running agents", () => {
    const q1 = { id: "q1", question: "Build voice?", options: [] };
    const idleAsking = [
      agent("a", { status: "idle", needsYou: "question", activity: "Build voice?", asks: [q1] }),
    ];
    expect(applyLiveBusy(idleAsking, { id: "a", busy: true })).toEqual([
      agent("a", { status: "running", needsYou: undefined, asks: [q1] }),
    ]);

    const runningAsking = [
      agent("b", { status: "running", needsYou: "question", activity: "Reading", asks: [q1] }),
    ];
    expect(applyLiveBusy(runningAsking, { id: "b", busy: true })).toBe(runningAsking);
  });
});

describe("asWorking and applyPendingAnswers", () => {
  const q1 = { id: "q1", question: "Build voice?", options: [] };
  const q2 = { id: "q2", question: "Ship now?", options: [] };

  it("switches an answered or replied agent to working immediately while preserving approvals and live steps", () => {
    const asking = agent("a", {
      status: "idle",
      needsYou: "question",
      activity: "Build voice?",
      asks: [q1],
      replies: ["Yes"],
      unread: true,
      archivedAt: 900,
      later: { at: 900 },
    });
    expect(asWorking(asking, 2000)).toEqual(agent("a", { status: "running", askedAt: 2000 }));

    const running = agent("b", {
      status: "running",
      activity: "Running tests",
      retry: { at: 3000, why: "Rate limited" },
    });
    expect(asWorking(running, 2000)).toEqual(
      agent("b", {
        status: "running",
        activity: "Running tests",
        retry: { at: 3000, why: "Rate limited" },
        askedAt: 2000,
      }),
    );

    const approval = agent("c", {
      status: "waiting_approval",
      pendingApprovals: 1,
      needsYou: "approval",
      asks: [q1],
    });
    expect(asWorking(approval, 2000)).toEqual(
      agent("c", {
        status: "waiting_approval",
        pendingApprovals: 1,
        needsYou: "approval",
        askedAt: 2000,
      }),
    );
  });

  it("moves fully answered agents to working, trims partially answered asks, and stops once the server catches up", () => {
    const list = [
      agent("one", { needsYou: "question", activity: "Build voice?", asks: [q1] }),
      agent("two", { needsYou: "question", activity: "2 questions: Build voice?", asks: [q1, q2] }),
    ];
    expect(
      applyPendingAnswers(list, [
        { agentId: "one", ids: ["q1"], at: 2000 },
        { agentId: "two", ids: ["q1"], at: 2000 },
      ]),
    ).toEqual([
      agent("one", { status: "running", askedAt: 2000 }),
      agent("two", {
        needsYou: "question",
        activity: "2 questions: Build voice?",
        asks: [q2],
        askedAt: 2000,
      }),
    ]);

    const settled = [agent("one", { status: "idle", activity: "All done" })];
    expect(applyPendingAnswers(settled, [{ agentId: "one", ids: ["q1"], at: 2000 }])).toBe(settled);
  });
});

const call = (agentId: string, key: string) => ({
  agentId,
  key,
  taskId: "1",
  tool: "gmail__send_message",
  arguments: {},
  until: 9000,
});
const asking = (id: string, more: Partial<AgentRow> = {}) =>
  agent(id, { status: "waiting_approval", pendingApprovals: 1, needsYou: "approval", ...more });
const none = new Map<string, HeldFor>();
const sectionOf = (agents: ReadonlyArray<AgentRow>, id: string) =>
  sectionsOf(agents, 5000).find(({ nodes }) => nodes.some((node) => node.agent.id === id))?.name;

describe("applyDecisions", () => {
  it("rests an agent in Done while its decision can be taken back, and has it work once that is sent", () => {
    const list = [asking("a", { watches: ["https://github.com/ada/app/pull/1"] }), asking("other")];
    const waiting = [call("a", "x"), call("other", "y")];
    const held = new Map([["a/1/x", { ms: 1000, until: 4000 }]]);
    const during = applyDecisions(list, waiting, held, new Set());
    expect(during[0]).toMatchObject({ pendingApprovals: 0, updatedAt: 3000 });
    expect(during[0]).not.toHaveProperty("needsYou");
    expect(canArchive(during, "a")).toBe(false);
    expect(sectionOf(during, "a")).toBe("done");
    expect(sectionOf(during, "other")).toBe("needsYou");

    expect(applyDecisions(list, waiting, none, new Set())).toBe(list);
    expect(sectionOf(list, "a")).toBe("needsYou");

    const after = applyDecisions(list, waiting, none, new Set(["a/1/x"]));
    expect(sectionOf(after, "a")).toBe("working");
    const caughtUp = [agent("a", { status: "idle" })];
    expect(applyDecisions(caughtUp, [], none, new Set(["a/1/x"]))).toBe(caughtUp);
  });

  it("keeps an agent that has another call or a question open among those that need their owner", () => {
    const question = { id: "q1", question: "Ship now?", options: [] };
    const list = [asking("two", { pendingApprovals: 2 }), asking("asks", { asks: [question] })];
    const waiting = [call("two", "x"), call("two", "y"), call("asks", "z")];
    const held = new Map([
      ["two/1/x", { ms: 1000, until: 4000 }],
      ["asks/1/z", { ms: 1000, until: 4000 }],
    ]);
    const during = applyDecisions(list, waiting, held, new Set());
    expect(during[0]).toMatchObject({ pendingApprovals: 1, needsYou: "approval" });
    expect(during[1]).toMatchObject({ pendingApprovals: 0, needsYou: "question" });
    expect(sectionOf(during, "two")).toBe("needsYou");
    expect(sectionOf(during, "asks")).toBe("needsYou");
  });
});

describe("classifyArrival", () => {
  it("highlights attention upgrades and suppresses kept-section release moves", () => {
    expect(classifyArrival("working", "needsYou", "working", "needsYou", false)).toBe("needsYou");
    expect(classifyArrival("working", "needsYou", "working", "failed", false)).toBe("failed");
    expect(classifyArrival("working", "ready", "working", "unread", false)).toBe("ready");
    expect(classifyArrival("done", "working", "none", "working", false)).toBe("working");
    expect(classifyArrival("ready", "done", "unread", "none", false)).toBeUndefined();
    expect(classifyArrival("working", "needsYou", "working", "needsYou", true)).toBeUndefined();
    expect(classifyArrival("needsYou", "needsYou", "needsYou", "needsYou", false)).toBeUndefined();
  });
});

const measured = (
  id: string,
  relTop: number,
  viewportTop: number,
  section: MeasuredItem["section"],
): [string, MeasuredItem] => [id, { id, relTop, shift: 0, viewportTop, section }];

describe("computeScrollCompensation", () => {
  it("stays at the top when the list is not scrolled down", () => {
    const prev = new Map([measured("agent:a", 40, 100, "done")]);
    const next = new Map([measured("agent:a", 140, 200, "done")]);
    expect(computeScrollCompensation(60, 0, prev, next)).toBe(0);
    expect(computeScrollCompensation(60, 4, prev, next)).toBe(0);
  });

  it("compensates scrollTop using the topmost stable visible row when scrolled down", () => {
    const prev = new Map([
      measured("agent:moved", 120, 80, "working"),
      measured("agent:above", 40, 0, "done"),
      measured("agent:anchor", 200, 160, "done"),
      measured("agent:below", 260, 220, "done"),
    ]);
    const next = new Map([
      measured("agent:moved", 20, -20, "needsYou"),
      measured("agent:above", 100, 60, "done"),
      measured("agent:anchor", 280, 240, "done"),
      measured("agent:below", 340, 300, "done"),
    ]);
    expect(computeScrollCompensation(60, 100, prev, next)).toBe(80);
    expect(computeRowMotion(200 + 80, 280, false, "done", "done")).toEqual({ kind: "none" });
  });

  it("stays at the foot of a list read from there, and holds the lowest stable row in sight higher up", () => {
    const prev = new Map([
      measured("agent:above", 40, 100, "done"),
      measured("agent:anchor", 200, 260, "done"),
      measured("agent:hidden", 700, 760, "done"),
    ]);
    const next = new Map([
      measured("agent:above", 40, 100, "done"),
      measured("agent:anchor", 260, 320, "done"),
      measured("agent:hidden", 720, 780, "done"),
    ]);
    const turned = { scrollerBottom: 660, foot: 900 };
    expect(computeScrollCompensation(60, 840, prev, next, { ...turned, atFoot: true })).toBe(60);
    expect(computeScrollCompensation(60, 0, prev, next, { ...turned, atFoot: false })).toBe(60);
  });
});

describe("computeRowMotion", () => {
  it("glides nearby moves, elevates cross-section movers, and caps long jumps to directional entries", () => {
    expect(computeRowMotion(240, 80, true, "working", "needsYou")).toEqual({
      kind: "glide",
      dy: 160,
      elevated: true,
    });
    expect(computeRowMotion(240, 300, false, "done", "done")).toEqual({
      kind: "glide",
      dy: -60,
      elevated: false,
    });
    expect(computeRowMotion(120, 120.4, false, "done", "done")).toEqual({ kind: "none" });
    expect(computeRowMotion(900, 40, true, "done", "needsYou")).toEqual({
      kind: "enter",
      fromY: 20,
    });
    expect(computeRowMotion(undefined, 40, true, "shared", "needsYou")).toEqual({
      kind: "enter",
      fromY: 20,
    });
    expect(computeRowMotion(undefined, 400, true, "working", "done")).toEqual({
      kind: "enter",
      fromY: -20,
    });
    expect(computeRowMotion(undefined, 40, false)).toEqual({
      kind: "enter",
      fromY: -6,
    });
  });
});

describe("InteractionGate", () => {
  it("defers updates during pointer press without notifying on quiet clicks", () => {
    const gate = new InteractionGate<number>(1, Object.is);
    let notifications = 0;
    gate.subscribe(() => {
      notifications += 1;
    });

    gate.setPressed(true);
    gate.setPressed(false);
    expect(notifications).toBe(0);
    expect(gate.getSnapshot()).toBe(1);

    expect(gate.showing(2)).toBe(2);
    gate.setPressed(true);
    expect(gate.showing(2)).toBe(1);
    gate.receive(2);
    expect(notifications).toBe(0);
    expect(gate.getSnapshot()).toBe(1);

    gate.setPressed(false);
    expect(notifications).toBe(1);
    expect(gate.getSnapshot()).toBe(2);
  });
});
