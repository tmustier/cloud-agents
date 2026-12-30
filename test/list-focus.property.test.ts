import { expect, it } from "vite-plus/test";
import { groupsOf, signOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { currentTrees } from "../clients/pi-roam/shared/agent-tree.ts";
import { countNeeding } from "../clients/pi-roam/shared/needs-owner.ts";
import { moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { quietFamilies } from "../src/quiet.ts";
import type { Approval } from "../web/api.ts";
import { focusOf } from "../web/focus.ts";
import { withNews } from "../web/news.ts";
import { timelineOf } from "../web/scheduled.ts";
import { isRowUnread, lastNews, sectionsOf } from "../web/sections.ts";
import { byKind, childOrder } from "../web/started.ts";
import { fc } from "./property.ts";

const day = 86_400_000;
const now = 30 * day;
const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: "inspect",
  model: "test",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: now - 3 * day,
  updatedAt: now - day,
  ...more,
});
const state = fc.constantFrom("idle", "busy", "retry", "approval", "questions", "said", "failure");
const member = fc.record({
  state,
  pin: fc.boolean(),
  unread: fc.boolean(),
  due: fc.constantFrom("missed", "paused", "soon", "none", "none"),
  depth: fc.nat(),
});
const family = fc.record({
  place: fc.constantFrom("own", "own", "own", "shared", "later", "archived"),
  members: fc.array(member, { minLength: 1, maxLength: 5 }),
});

const agentsOf = (
  { place, members }: ReturnType<typeof family.generate>["value"],
  index: number,
) => {
  const id = (n: number) => `${index}-${n}`;
  const shared = place === "shared";
  return members.map(({ state, unread, pin, depth, due }, i) => {
    const running = state === "busy" || state === "retry";
    return row(id(i), {
      parentId: i ? id(depth % i) : undefined,
      createdAt: now - 3 * day + i,
      access: shared ? "view" : undefined,
      archivedAt: place === "archived" ? now : undefined,
      later: place === "later" && !i ? { at: now - 2, until: now + day } : undefined,
      pinned: !shared && pin,
      unread: !shared && unread,
      status: running
        ? "running"
        : state === "failure"
          ? "failed"
          : state === "approval"
            ? "waiting_approval"
            : "idle",
      retry: state === "retry" ? { at: now + day, why: "waiting" } : undefined,
      needsYou:
        shared || running || state === "idle"
          ? undefined
          : state === "said" || state === "questions"
            ? "question"
            : state,
      pendingApprovals: !shared && state === "approval" ? 2 : 0,
      asks:
        !shared && state === "questions"
          ? [{ id: "q", question: "Keep?", options: [] }]
          : undefined,
      schedules:
        due === "none"
          ? []
          : [
              {
                id: "s",
                name: "Check",
                message: "Check",
                time: { everyMinutes: 120 },
                nextAt: due === "soon" ? now + day : now - day,
                isPaused: due === "paused",
              },
            ],
    });
  });
};

const callsOf = (agents: ReadonlyArray<AgentRow>): Array<Approval> =>
  agents.flatMap(({ id, pendingApprovals }) =>
    Array.from({ length: pendingApprovals }, (_, i) => ({
      agentId: id,
      key: "call",
      taskId: String(i),
      tool: "write",
      arguments: {},
      until: now + day,
    })),
  );
const deck = (rows: Array<AgentRow>) => focusOf(sectionsOf(rows, now), callsOf(rows), now);

it("counts each waiting family once and shows every request, including pinned and folded helpers, ahead of unread results", async () => {
  await fc.assert(
    fc.property(fc.array(family, { maxLength: 8 }), (cases) => {
      const families = cases.map(agentsOf);
      const rows = families.flat().reverse();
      const cards = deck(rows);
      const sections = sectionsOf(rows, now);
      const ready = sections.flatMap(({ name, nodes }) => (name === "ready" ? nodes : []));
      const firstResult = cards.findIndex(({ kind }) => kind === "result");
      if (firstResult >= 0) {
        expect(cards.slice(firstResult).every(({ kind }) => kind === "result")).toBe(true);
      }
      const needing = new Set<string>();
      const news = new Set<string>();
      const scheduled = new Set(
        timelineOf(rows, now).flatMap(({ slots }) => slots.map(({ entry }) => entry.agent.id)),
      );
      const piResting = new Set(
        groupsOf(rows, now).flatMap(({ resting }) => resting.map(({ agent }) => agent.id)),
      );
      for (const [index, family] of families.entries()) {
        const head = family[0];
        if (head === undefined) {
          throw new Error("No family head");
        }
        const requests = cards.filter((card) => card.head.id === head.id);
        const section = sections.find(({ nodes, resting }) =>
          [...nodes, ...resting].some(({ agent }) => agent.id === head.id),
        )?.name;
        const place = cases[index]?.place;
        if (place !== "own") {
          expect(requests).toEqual([]);
          expect(section).toBe(place === "shared" ? "shared" : undefined);
          if (place === "later") {
            expect(scheduled.has(head.id)).toBe(true);
          }
          continue;
        }
        const expected = family.flatMap(({ id, needsYou, asks, pendingApprovals }) => {
          if (needsYou === "approval") {
            return Array.from({ length: pendingApprovals }, (_, i) => `${id} approval ${i}`);
          }
          if (needsYou === "question") {
            return [`${id} ${asks ? "questions" : "said"}`];
          }
          return needsYou === "failure" ? [`${id} failure`] : [];
        });
        const missed = cases[index]?.members.some(({ due }) => due === "missed") === true;
        const pinned = family.some(({ pinned }) => pinned);
        const busy = family.some(({ status }) => status === "running");
        const unread = family.filter(({ unread }) => unread);
        if (expected.length || missed) {
          needing.add(head.id);
          expect(section).toBe(pinned ? "pinned" : "needsYou");
          expect(requests.filter(({ kind }) => kind === "missed")).toHaveLength(Number(missed));
          expect(
            requests
              .flatMap((item) =>
                item.kind === "missed"
                  ? []
                  : [
                      `${item.agent.id} ${item.kind}${item.kind === "approval" ? ` ${item.approval.taskId}` : ""}`,
                    ],
              )
              .sort(),
          ).toEqual(expected.sort());
          if (expected.length) {
            expect(piResting.has(head.id)).toBe(false);
          }
        } else {
          const results = busy ? [] : unread.map(({ id }) => id);
          expect(requests.map(({ agent }) => agent.id).sort()).toEqual(results.sort());
          expect(ready.some(({ agent }) => agent.id === head.id)).toBe(
            !pinned && results.length > 0,
          );
        }
        if (section === undefined) {
          expect(family.some(({ id }) => scheduled.has(id))).toBe(true);
        }
        for (const agent of family) {
          if (agent.needsYou !== undefined || agent.unread) {
            news.add(agent.id);
          }
          if (agent.needsYou !== undefined) {
            expect(moveOf(agent).state).toBe(agent.needsYou === "failure" ? "failed" : "needsYou");
          }
        }
      }
      const selected = rows[1]?.id ?? "none";
      news.delete(selected);
      const back = withNews(rows, selected, now);
      expect(back.map(({ id }) => id).sort()).toEqual([...news].sort());
      expect(back.map(({ needsYou }) => Number(needsYou === undefined))).toEqual(
        back.map(({ needsYou }) => Number(needsYou === undefined)).sort((a, b) => a - b),
      );
      expect(countNeeding(rows, now)).toBe(needing.size);
      expect(
        new Set(cards.filter(({ kind }) => kind !== "result").map(({ head }) => head.id)),
      ).toEqual(needing);
      for (const node of currentTrees(rows)) {
        if (["working", "retrying"].includes(signOf(node))) {
          expect(isRowUnread(node, now)).toBe(false);
        }
      }
    }),
  );
});

it("settling one missed job cannot dismiss another agent's job at the same time", async () => {
  await fc.assert(
    fc.property(fc.array(fc.nat(2), { minLength: 2, maxLength: 8 }), (jobs) => {
      const rows = jobs.map((id, i) =>
        row(String(i), {
          schedules: [
            { id: String(id), time: { everyMinutes: 120 }, message: "check", nextAt: now - day },
          ],
        }),
      );
      const cards = deck(rows);
      expect(new Set(cards.map(({ key }) => key)).size).toBe(rows.length);
    }),
  );
});

it("a second timed return gets its own card, even when the thread has not spoken again", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 40 }), fc.nat(day), (saidThrough, difference) => {
      const result = (until: number) =>
        deck([row("a", { saidThrough, later: { at: until - 1, until } })])[0];
      const first = result(now - difference - 10);
      const second = result(now);
      expect(first?.kind).toBe("result");
      expect(second?.kind).toBe("result");
      expect(first?.key).not.toBe(second?.key);
    }),
  );
});

it("pinning any member leaves the same timed reminder in Focus until it is read", async () => {
  await fc.assert(
    fc.property(
      fc.boolean(),
      fc.integer({ min: -day, max: day }),
      fc.boolean(),
      (pinHead, ago, seen) => {
        const until = now - ago;
        const rows = [
          row("head", { later: { at: now - day - 1, until }, seenAt: seen ? now : now - day - 2 }),
          row("helper", { parentId: "head" }),
        ];
        const before = deck(rows).map(({ key }) => key);
        const pinned = rows.map((agent, i) => ({ ...agent, pinned: (i === 0) === pinHead }));
        expect(before).toHaveLength(Number(!seen && until <= now));
        expect(deck(pinned).map(({ key }) => key)).toEqual(before);
      },
    ),
  );
});

it("marking a result unread after Got it makes it visible in Focus again", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 40 }), fc.nat(day), (saidThrough, ago) => {
      const agent = row("a", { saidThrough, unread: true, seenAt: now - day - ago });
      const key = deck([agent])[0]?.key;
      const read = { ...agent, seenAt: now, unread: false };
      expect(deck([read])).toEqual([]);
      const again = deck([{ ...read, unread: true }])[0];
      expect(again?.kind).toBe("result");
      expect(again?.key).not.toBe(key);
    }),
  );
});

it("a cancelled Later deadline is not news from the future and cannot change Ready or Done order", async () => {
  await fc.assert(
    fc.property(fc.boolean(), fc.boolean(), fc.nat(day), (unread, helper, wait) => {
      const head = row("head", { unread, later: { at: now - 2 * day, until: now + wait + 1 } });
      const interruption = { needsAt: now - day };
      const rows = [
        row("newer", { updatedAt: now, unread }),
        ...(helper
          ? [head, row("child", { parentId: head.id, ...interruption })]
          : [{ ...head, ...interruption }]),
      ];
      const section = sectionsOf(rows, now)[0];
      expect(section?.nodes.map(({ agent }) => agent.id)).toEqual(["newer", "head"]);
      expect(section?.nodes.map(lastNews)).toEqual([now, now - day]);
    }),
  );
});

it("an interrupted Later no longer resets the quiet clock, but an actual return does", async () => {
  await fc.assert(
    fc.property(fc.boolean(), fc.boolean(), fc.nat(day), (helper, needsYou, wait) => {
      const at = now - 10 * day;
      const interruption = needsYou ? { needsAt: at + day } : { askedAt: at + day };
      const rows = (interrupted: boolean) =>
        ["head", "helper"].map((id, i) => ({
          id,
          status: "idle" as const,
          pendingApprovals: 0,
          updatedAt: at + day,
          ...(i ? { parentId: "head" } : { later: { at, until: now + wait } }),
          ...(interrupted && Boolean(i) === helper && interruption),
        }));
      expect(quietFamilies(rows(false), now + wait + 2 * day)).toEqual([]);
      expect(quietFamilies(rows(true), now).map(({ id }) => id)).toEqual(["helper", "head"]);
    }),
  );
});

it("the newest running helper comes first regardless of progress, input order or intervening finished agents", async () => {
  const times = fc.array(
    fc.record({ start: fc.nat(9), work: fc.nat(9), running: fc.boolean(), asks: fc.boolean() }),
    { maxLength: 16 },
  );
  await fc.assert(
    fc.property(times, (states) => {
      const agents = states.map(({ start, work, running, asks }, i) =>
        row(String(i), {
          createdAt: start,
          updatedAt: start + work,
          status: running ? "running" : "idle",
          ...(asks && {
            needsYou: "question" as const,
            asks: [{ id: "q", question: "Continue?", options: [] }],
          }),
        }),
      );
      const groups = byKind(agents, now);
      for (const nodes of groups.values()) {
        const starts = nodes.flatMap(({ agent }) =>
          agent.status === "running" ? [agent.createdAt] : [],
        );
        expect(starts).toEqual(starts.toSorted((a, b) => b - a));
        const ordered = nodes.toSorted(childOrder);
        for (const [i, one] of ordered.entries()) {
          for (const earlier of ordered.slice(0, i)) {
            expect(childOrder(earlier, one)).toBeLessThanOrEqual(0);
          }
        }
      }
    }),
  );
});
