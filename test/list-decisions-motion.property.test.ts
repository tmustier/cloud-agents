import { expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { callOf } from "../web/call-key.ts";
import { applyDecisions, applyPendingAnswers, asWorking } from "../web/list-motion.ts";
import type { HeldFor } from "../web/list-motion.ts";
import { fc } from "./property.ts";

const actor = (id: string, pendingApprovals: number): AgentRow => ({
  id,
  name: "Review",
  task: "Review",
  model: "m",
  status: pendingApprovals ? "waiting_approval" : "idle",
  pendingApprovals,
  createdAt: 1,
  updatedAt: 1,
  usageCost: 0,
  needsYou: pendingApprovals ? "approval" : "question",
  asks: ["old", "new"].map((id) => ({ id, question: "Go?", options: [] })),
});
const time = fc.nat(20);
const pending = fc.record({
  agentId: fc.constantFrom("first", "second"),
  ids: fc.subarray(["old", "new", "withdrawn"], { minLength: 1 }),
  at: time,
});

it("only the answers to still-open questions count towards the agent’s last interaction", async () => {
  await fc.assert(
    fc.property(
      fc.array(pending, { maxLength: 8 }),
      time,
      fc.boolean(),
      (answers, askedAt, archived) => {
        const row = { ...actor("first", 0), askedAt, ...(archived && { archivedAt: 1 }) };
        const fresh = answers.filter(
          (a) => a.agentId === row.id && row.asks?.some(({ id }) => a.ids.includes(id)),
        );
        const shown = applyPendingAnswers([row], answers);
        if (archived || !fresh.length) {
          expect(shown[0]).toBe(row);
          return;
        }
        expect(shown[0]?.askedAt).toBe(Math.max(askedAt, ...fresh.map((a) => a.at)));
        expect(shown[0]?.asks ?? []).toEqual(
          row.asks?.filter(({ id }) => !fresh.some((a) => a.ids.includes(id))),
        );
        expect(applyPendingAnswers([row], [...fresh.toReversed(), ...fresh])).toEqual(shown);
      },
    ),
  );
});

const decisions = fc.array(fc.constantFrom("held", "sent", "open", "replaced"), {
  minLength: 1,
  maxLength: 5,
});
it("a press affects one agent, task and call, preserving the next question or approval on undo", async () => {
  await fc.assert(
    fc.property(
      decisions,
      decisions,
      fc.subarray(["old", "new"]),
      time,
      (first, second, ids, at) => {
        const agents = [actor("first", first.length), actor("second", second.length)];
        const held = new Map<string, HeldFor>();
        const sent = new Set<string>();
        const calls = [first, second].flatMap((actions, index) =>
          actions.map((action, i) => {
            const call = {
              agentId: index === 0 ? "first" : "second",
              taskId: `task${Math.floor(i / 2)}`,
              key: `call${i % 2}`,
              tool: "write",
              arguments: {},
              until: 100,
            };
            if (action === "sent") {
              sent.add(callOf(call));
            }
            if (action === "held" || action === "replaced") {
              held.set(callOf(call), { ms: 5, until: at + 5 });
            }
            return action === "replaced" ? { ...call, taskId: `replacement${i}` } : call;
          }),
        );
        const answered = applyPendingAnswers(agents, [{ agentId: "first", ids, at }]);
        const shown = applyDecisions(answered, calls, held, sent);
        expect(applyDecisions(answered, calls.toReversed(), held, sent)).toEqual(shown);
        for (const [index, actions] of [first, second].entries()) {
          const row = shown[index];
          const remaining = actions.filter((a) => a === "open" || a === "replaced").length;
          const questions = index === 0 ? 2 - ids.length : 2;
          expect(row?.asks?.length ?? 0).toBe(questions);
          expect(row?.pendingApprovals).toBe(remaining);
          expect(row?.needsYou).toBe(remaining ? "approval" : questions ? "question" : undefined);
          expect(row?.status).toBe(
            remaining || actions.includes("held") ? "waiting_approval" : "running",
          );
          const working = asWorking(agents[index] ?? actor("other", 1), at);
          expect(working.pendingApprovals).toBe(actions.length);
          expect(working.needsYou).toBe("approval");
          expect(asWorking(working, at)).toEqual(working);
        }
        expect(applyDecisions(answered, calls, new Map(), new Set())).toBe(answered);
      },
    ),
  );
});
