import { expect, it, vi } from "vite-plus/test";
import { updateRows } from "../clients/pi-roam/list-update.ts";
import { countNeeding } from "../clients/pi-roam/needs-owner.ts";
import { ListChanges } from "../src/list-changes.ts";
import { focusOf } from "../web/focus.ts";
import { sectionsOf } from "../web/sections.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", DOMAIN: "", PORTAL_DOMAIN: "" });
const spawn = (control: Control, id: string) =>
  control.spawnAgent({
    id,
    owner,
    requester: owner,
    name: id,
    task: "plan",
    model: "test",
    status: "idle",
  });

it("sends the latest change to each agent once, even when earlier changes were compacted", async () => {
  const ids = fc.array(fc.constantFrom("a", "b", "c", "d", "__proto__"), { maxLength: 80 });
  await fc.assert(
    fc.property(ids, ids, fc.nat(), (before, after, position) => {
      const all = [...before, ...after];
      const through = position % (all.length + 1);
      const history = new Map<string, number>();
      for (const [i, id] of before.entries()) {
        history.set(id, i + 1);
      }
      const log = new ListChanges(
        "one",
        [...history].map(([id, revision]) => ({ id, revision })),
      );
      for (const id of after) {
        log.change(id);
      }
      const latest = log.since(`one:${through}`);
      expect(latest.ids).toEqual([...new Set(all.slice(through).reverse())]);
      expect(log.since(latest.cursor).ids).toEqual([]);
      expect(log.since(`two:${through}`).ids).toBeUndefined();
      expect(log.since(`one:${all.length + 1}`).ids).toBeUndefined();
    }),
  );
});

it("drops only expired approvals from the cards, the list and the badge in the same update", async () => {
  const calls = fc.array(
    fc.record({ agentId: fc.constantFrom("a", "b"), until: fc.integer({ min: 1, max: 4 }) }),
    { minLength: 1, maxLength: 8 },
  );
  await fc.assert(
    fc.asyncProperty(
      calls,
      fc.nat(4),
      fc.boolean(),
      fc.boolean(),
      async (asks, at, restart, question) => {
        const start = Date.UTC(2026, 11, 1);
        const clock = vi.spyOn(Date, "now").mockReturnValue(start);
        try {
          const state = nodeState("control");
          const control = new Control(state, env);
          spawn(control, "a");
          spawn(control, "b");
          if (question) {
            control.noteAsked(owner, "a", [
              { id: "q1", question: "Continue?", options: [], at: start },
            ]);
          }
          for (const [i, { agentId, until }] of asks.entries()) {
            await control.requestApproval(agentId, {
              owner,
              requester: owner,
              taskId: String(i),
              key: "same",
              tool: "mail",
              argumentsJson: "{}",
              until: start + until,
            });
          }
          const first = await control.pageList(owner);
          clock.mockReturnValue(start + at);
          const active = restart ? new Control(state, env) : control;
          const update = await active.pageList(owner, true, first.cursor);
          const agents = updateRows(first.agents, update);
          const approvals = (update.sameApprovals ? first.approvals : update.approvals).map(
            (call) => ({ ...call, arguments: {} }),
          );
          const waiting = asks.flatMap(({ until }, i) => (until > at ? [String(i)] : []));
          expect(approvals.map(({ taskId }) => taskId).sort()).toEqual(waiting);
          const cards = focusOf(sectionsOf(agents, Date.now()), approvals, Date.now());
          expect(
            cards
              .flatMap((card) => (card.kind === "approval" ? [card.approval.taskId] : []))
              .sort(),
          ).toEqual(waiting);
          for (const agent of agents) {
            const count = approvals.filter((call) => call.agentId === agent.id).length;
            expect(agent.pendingApprovals).toBe(count);
            expect(agent.needsYou).toBe(
              count ? "approval" : question && agent.id === "a" ? "question" : undefined,
            );
          }
          expect(countNeeding(agents, Date.now())).toBe(
            new Set(cards.map(({ head }) => head.id)).size,
          );
          expect((await active.pageList(owner, true, update.cursor)).agents).toEqual([]);
        } finally {
          clock.mockRestore();
        }
      },
    ),
  );
});
