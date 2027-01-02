import { expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { currentTrees, familyOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { updateRows } from "../clients/pi-roam/shared/list-update.ts";
import { chatsAhead } from "../web/chats-ahead.ts";
import {
  applyLiveBusy,
  computeRowMotion,
  computeScrollCompensation,
  InteractionGate,
} from "../web/list-motion.ts";
import type { MeasuredItem } from "../web/list-motion.ts";
import { sectionsOf } from "../web/sections.ts";
import { fc } from "./property.ts";

const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: "read",
  model: "test",
  usageCost: 0,
  createdAt: 1,
  updatedAt: 2,
  status: "idle",
  pendingApprovals: 0,
  ...more,
});

it("holds the current list throughout a press and swipe, then reports only the latest net change once", async () => {
  const action = fc.oneof(
    fc.record({ kind: fc.constantFrom("pressed", "swiping"), active: fc.boolean() }),
    fc.record({ kind: fc.constant("receive"), value: fc.nat(4) }),
  );
  await fc.assert(
    fc.property(fc.array(action, { maxLength: 60 }), (events) => {
      const gate = new InteractionGate<number>(0, Object.is);
      const delivered: Array<number> = [];
      const unsubscribe = gate.subscribe(() => delivered.push(gate.getSnapshot()));
      const holds = new Set<string>();
      let incoming = 0;
      let shown = 0;
      const expected: Array<number> = [];
      for (const event of events) {
        if (event.kind === "receive") {
          incoming = event.value;
          expect(gate.showing(incoming)).toBe(holds.size ? shown : incoming);
          gate.receive(incoming);
        } else {
          if (event.active) {
            holds.add(event.kind);
          } else {
            holds.delete(event.kind);
          }
          if (event.kind === "pressed") {
            gate.setPressed(event.active);
          } else {
            gate.setSwiping(event.active);
          }
        }
        if (holds.size === 0 && incoming !== shown) {
          shown = incoming;
          expected.push(shown);
        }
        expect(gate.getSnapshot()).toBe(shown);
        expect(delivered).toEqual(expected);
      }
      unsubscribe();
      gate.setPressed(false);
      gate.setSwiping(false);
      expect(gate.getSnapshot()).toBe(incoming);
      expect(delivered).toEqual(expected);
    }),
  );
});

it("an open chat that comes to rest no longer promises a retry, while approval and live questions survive", async () => {
  const state = fc.constantFrom("approval", "ask", "retry", "running", "idle");
  await fc.assert(
    fc.property(state, fc.boolean(), fc.nat(), (kind, busy, at) => {
      const here = agent("here", {
        status: kind === "approval" ? "waiting_approval" : kind === "idle" ? "idle" : "running",
        ...(kind === "approval" && { pendingApprovals: 1, needsYou: "approval" as const }),
        ...(kind === "ask" && {
          needsYou: "question" as const,
          asks: [{ id: "q", question: "Continue?", options: [] }],
        }),
        ...(kind === "retry" && { retry: { at, why: "busy" } }),
      });
      const poll = [here, agent("other")];
      const live = { id: here.id, busy };
      const seen = applyLiveBusy(poll, live);
      expect(seen[1]).toBe(poll[1]);
      expect(seen[0]?.asks).toBe(here.asks);
      expect(seen[0]?.needsYou).toBe(here.needsYou);
      expect(seen[0]?.retry).toEqual(busy ? here.retry : undefined);
      expect(seen[0]?.status).toBe(
        kind === "approval" ? "waiting_approval" : busy ? "running" : "idle",
      );
      expect(applyLiveBusy(seen, live)).toBe(seen);
    }),
  );
});

it("changing one helper keeps other families in the same relative order with their very same rows", async () => {
  const family = fc.record({
    busy: fc.boolean(),
    unread: fc.boolean(),
    pinned: fc.boolean(),
    start: fc.nat(3),
  });
  await fc.assert(
    fc.property(fc.array(family, { minLength: 2, maxLength: 12 }), fc.nat(), (groups, index) => {
      const rows = groups.flatMap(({ busy, unread, pinned, start }, i) => [
        agent(`head-${i}`, { createdAt: start, pinned, unread }),
        agent(`helper-${i}`, {
          parentId: `head-${i}`,
          status: busy ? "running" : "idle",
          updatedAt: start + 2,
        }),
      ]);
      const changed = index % groups.length;
      const patch = agent(`helper-${changed}`, {
        parentId: `head-${changed}`,
        updatedAt: 100,
        needsYou: "question",
      });
      const next = updateRows(rows, { agents: [patch], delta: true });
      const others = (agents: Array<AgentRow>) =>
        sectionsOf(agents, 100).flatMap(({ nodes }) =>
          nodes.flatMap((node) => (node.agent.id === patch.parentId ? [] : [node])),
        );
      const before = others(rows);
      const after = others(next);
      expect(after).toHaveLength(before.length);
      for (const [i, node] of before.entries()) {
        expect(after[i]).toBe(node);
        expect(familyOf(node)).toContain(node.agent);
      }
      expect(currentTrees(rows).flatMap(familyOf)).not.toContain(patch);
      expect(currentTrees(next).flatMap(familyOf)).toContain(patch);
    }),
  );
});

it("a scroll adjustment cancels the shift of the first surviving visible row, regardless of measurement order", async () => {
  const shape = fc.record({
    height: fc.integer({ min: 20, max: 120 }),
    change: fc.constantFrom("gone", "moved", "same"),
    shift: fc.integer({ min: -25, max: 60 }),
  });
  await fc.assert(
    fc.property(
      fc.array(shape, { maxLength: 25 }),
      fc.nat(10),
      fc.boolean(),
      (rows, above, reverse) => {
        const first = rows.slice(0, above).reduce((n, row) => n + row.height, 0);
        const before = new Map<string, MeasuredItem>();
        const after = new Map<string, MeasuredItem>();
        let oldTop = 0;
        let newTop = 0;
        let anchor: string | undefined;
        for (const [i, { height, change, shift }] of rows.entries()) {
          const id = `agent:${i}`;
          before.set(id, {
            id,
            relTop: oldTop,
            shift: 0,
            viewportTop: oldTop - first,
            section: "ready",
          });
          if (change !== "gone") {
            if (i >= above && change === "same") {
              anchor ??= id;
            }
            after.set(id, {
              id,
              relTop: newTop,
              shift: 0,
              viewportTop: newTop - first,
              section: change === "moved" ? "working" : "ready",
            });
            newTop += Math.max(10, height + shift);
          }
          oldTop += height;
        }
        const compensation = computeScrollCompensation(
          0,
          first,
          reverse ? new Map([...before].reverse()) : before,
          after,
        );
        if (anchor === undefined || first === 0) {
          expect(compensation).toBe(0);
        } else {
          const old = before.get(anchor);
          const next = after.get(anchor);
          if (old === undefined || next === undefined) {
            throw new Error("The anchor vanished");
          }
          expect(computeRowMotion(old.relTop + compensation, next.relTop, false)).toEqual({
            kind: "none",
          });
        }
      },
    ),
  );
});

it("prefetches visible chats after likely ones, excluding the open chat and local starts, without refetching on every step", async () => {
  const info = fc.record({
    kind: fc.constantFrom("unread", "new", "working", "ask", "away", "read", "pinned"),
    onScreen: fc.boolean(),
    updated: fc.nat(10),
  });
  await fc.assert(
    fc.property(fc.array(info, { maxLength: 30 }), fc.nat(), (states, position) => {
      const rows = states.map(({ kind, updated }, i) =>
        agent(`${kind === "new" ? "starting-" : ""}${i}`, {
          status: kind === "working" ? "running" : "idle",
          updatedAt: updated + 10,
          askedAt: updated,
          archivedAt: kind === "away" ? 1 : undefined,
          needsYou: kind === "ask" ? "question" : undefined,
          unread: kind === "unread",
          pinned: kind === "pinned",
        }),
      );
      const selected = rows[position % (rows.length + 1)]?.id;
      const onScreen = rows.flatMap(({ id }, i) => (states[i]?.onScreen ? [id] : []));
      const likely = chatsAhead(rows, selected, []);
      const wanted = chatsAhead(rows, selected, onScreen);
      const others = new Set(
        rows.flatMap(({ id }) => (id === selected || id.startsWith("starting-") ? [] : [id])),
      );
      const first = new Set(likely.map(({ id }) => id));
      const order = ["ask", "unread", "working", "pinned", "read"].flatMap((priority) =>
        rows
          .filter(({ id }, i) => others.has(id) && states[i]?.kind === priority)
          .sort((a, b) => b.updatedAt - a.updatedAt),
      );
      expect(first.size > 0).toBe(order.length > 0);
      expect([...first]).toEqual(order.slice(0, first.size).map(({ id }) => id));
      expect(wanted.slice(0, likely.length)).toEqual(likely);
      expect(wanted.slice(likely.length).map(({ id }) => id)).toEqual(
        onScreen.filter((id) => others.has(id) && !first.has(id)),
      );
      for (const { id, updatedAt, isPersisted } of wanted) {
        const row = rows.find((one) => one.id === id);
        expect(others.delete(id)).toBe(true);
        if (isPersisted) {
          expect(row?.archivedAt).toBeUndefined();
        }
        expect(updatedAt).toBe(
          row?.status === "running" ? (isPersisted ? row.askedAt : undefined) : row?.updatedAt,
        );
      }
    }),
  );
});
