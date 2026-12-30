import { expect, it, vi } from "vite-plus/test";
import { updateRows } from "../clients/pi-roam/shared/list-update.ts";
import { countNeeding } from "../clients/pi-roam/shared/needs-owner.ts";
import { ListChanges } from "../src/list-changes.ts";
import { PublishedList } from "../src/published-list.ts";
import type { AgentRecord } from "../src/protocol.ts";
import { forMember } from "../src/sharing.ts";
import { focusOf } from "../web/focus.ts";
import { sectionsOf } from "../web/sections.ts";
import { Control, controlCases, fake, temporaryState } from "./node-worker.ts";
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
  using states = controlCases("control", env);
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
          const { state, control } = states.fresh();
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

function rowOf(index: number): AgentRecord {
  return {
    id: `thread-${index}`,
    owner,
    requester: owner,
    model: "m",
    status: "idle",
    sandbox: false,
    task: "task",
    name: "test",
    sharing: "view",
    usageInput: 0,
    usageOutput: 0,
    usageCost: 0,
    pendingApprovals: 0,
    createdAt: index,
    updatedAt: index,
  };
}

it("rebuilds the same own or shared list from any earlier poll, across restarts and missed changes", async () => {
  const edits = fc.array(
    fc.record({ index: fc.nat(70), action: fc.constantFrom("remove", "pin", "rename", "restore") }),
    { maxLength: 6 },
  );
  const polls = fc.array(fc.record({ edits, restart: fc.boolean(), earlier: fc.nat() }), {
    minLength: 1,
    maxLength: 12,
  });
  await fc.assert(
    fc.property(
      fc.constantFrom("own", "shared"),
      fc.constantFrom(0, 3, 31, 32, 33, 65),
      polls,
      (scope, size, reads) => {
        using state = temporaryState("control");
        const { storage } = state;
        const rows = new Map<string, AgentRecord>();
        for (let i = 0; i < size; i++) {
          const agent = rowOf(i);
          rows.set(agent.id, agent);
        }
        let published = new PublishedList(scope);
        let writes = new ListChanges();
        const whole = () =>
          Array.from(rows.values(), (row) =>
            scope === "shared" ? forMember(row, "view") : row,
          ).sort((a, b) => b.createdAt - a.createdAt);
        const first = published.since(storage, owner, rows, writes);
        const history = [{ cursor: first.cursor, agents: whole() }];
        for (const { edits, restart, earlier } of reads) {
          for (const { index, action } of edits) {
            const original = rowOf(index);
            const id = original.id;
            const row = rows.get(id) ?? original;
            if (action === "remove") {
              rows.delete(id);
            } else {
              rows.set(
                id,
                action === "restore"
                  ? original
                  : action === "pin"
                    ? { ...row, pinned: true }
                    : { ...row, name: "renamed" },
              );
            }
            writes.change(id);
          }
          if (restart) {
            published = new PublishedList(scope);
            writes = new ListChanges();
          }
          const before = history[earlier % history.length];
          if (before === undefined) {
            throw new Error("No earlier poll");
          }
          const { cursor, ids } = published.since(storage, owner, rows, writes, before.cursor);
          if (ids === undefined) {
            throw new Error("Lost a published cursor");
          }
          expect(ids.length).toBe(new Set(ids).size);
          const expected = whole();
          const byId = new Map(expected.map((agent) => [agent.id, agent]));
          const update = {
            delta: true,
            agents: ids.flatMap((id) => byId.get(id) ?? []),
            removed: ids.filter((id) => !rows.has(id)),
          };
          const agents = updateRows(before.agents, update);
          expect(agents).toEqual(expected);
          expect(updateRows(agents, update)).toEqual(expected);
          const last = history.at(-1);
          if (JSON.stringify(last?.agents) === JSON.stringify(expected)) {
            expect(cursor).toBe(last?.cursor);
          }
          expect(published.since(storage, owner, rows, writes, cursor).ids).toEqual([]);
          history.push({ cursor, agents });
        }
      },
    ),
  );
});

it("a fresh approval breaks through Later even if old calls expire before the next list read, but replaying a call does not", async () => {
  using cases = controlCases("control", env);
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 3 }),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom("same", "restart", "older release"),
      fc.boolean(),
      async (expiring, lasting, replace, when, readBetween) => {
        const start = Date.UTC(2026, 11, 1);
        const clock = vi.spyOn(Date, "now").mockReturnValue(start);
        try {
          const { state, control } = cases.fresh();
          spawn(control, "a");
          const ask = (taskId: string, until: number) => ({
            owner,
            requester: owner,
            taskId,
            key: "same",
            tool: "mail",
            argumentsJson: "{}",
            until: start + until,
          });
          const first = ask("0", 2);
          for (let i = 0; i < expiring; i++) {
            await control.requestApproval("a", ask(String(i), 2));
          }
          if (lasting) {
            await control.requestApproval("a", ask("still open", 10));
          }
          const before = await control.pageList(owner);
          clock.mockReturnValue(start + 1);
          control.putOffAgent(owner, "a", { at: start + 1, until: start + 10 });
          clock.mockReturnValue(start + 2);
          if (readBetween) {
            await control.pageList(owner);
          }
          const active = when === "restart" ? new Control(state, env) : control;
          clock.mockReturnValue(start + 3);
          await active.requestApproval(
            "a",
            replace ? ask("new", 10) : lasting ? ask("still open", 10) : first,
          );
          if (when === "older release") {
            state.storage.sql.exec("UPDATE agents SET needs_at = ? WHERE id = 'a'", start);
          } else {
            expect(active.agent(owner, "a")?.needsAt).toBe(replace ? start + 3 : start);
          }
          clock.mockReturnValue(start + 4);
          const reader = when === "older release" ? new Control(state, env) : active;
          const update = await reader.pageList(owner, true, before.cursor);
          const rows = updateRows(before.agents, update);
          const waiting = (update.sameApprovals ? before.approvals : update.approvals).map(
            (one) => ({ ...one, arguments: {} }),
          );
          expect(waiting).toHaveLength(Number(lasting) + Number(replace));
          expect(rows[0]?.pendingApprovals).toBe(waiting.length);
          expect(countNeeding(rows, Date.now())).toBe(Number(replace));
          expect(focusOf(sectionsOf(rows, Date.now()), waiting, Date.now())).toHaveLength(
            replace ? waiting.length : 0,
          );
          expect(rows[0]?.needsAt).toBe(replace ? start + 3 : start);
        } finally {
          clock.mockRestore();
        }
      },
    ),
  );
});
