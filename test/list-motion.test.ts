import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import {
  applyLiveBusy,
  classifyArrival,
  computeRowMotion,
  computeScrollCompensation,
  InteractionGate,
} from "../web/list-motion.ts";
import type { MeasuredItem } from "../web/list-motion.ts";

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
): [string, MeasuredItem] => [id, { id, relTop, viewportTop, section }];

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
    expect(computeRowMotion(undefined, 40, true, "later", "needsYou")).toEqual({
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

    gate.setPressed(true);
    gate.receive(2);
    expect(notifications).toBe(0);
    expect(gate.getSnapshot()).toBe(1);

    gate.setPressed(false);
    expect(notifications).toBe(1);
    expect(gate.getSnapshot()).toBe(2);
  });
});
