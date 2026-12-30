import { expect, it } from "vite-plus/test";
import { groupsOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import {
  ancestorsOf,
  canArchive,
  currentTrees,
  familyOf,
  treeOf,
} from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isPutOff, isPutOffIn } from "../clients/pi-roam/shared/later.ts";
import { archivePlan } from "../web/archive.ts";
import { withNews } from "../web/news.ts";
import { timelineOf } from "../web/scheduled.ts";
import { archivedIn, inProject, keep, projectsIn, sectionsOf, treesOf } from "../web/sections.ts";
import { fc } from "./property.ts";

const DAY = 86_400_000;
const now = 100 * DAY;
const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  owner: "ada",
  task: "task",
  model: "m",
  name: id,
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 1,
  updatedAt: now - DAY,
  ...more,
});
const idOf = (i: number) => `t${i}`;
const shape = fc.array(
  fc.record({
    parent: fc.option(fc.nat(), { nil: undefined, freq: 3 }),
    owner: fc.constantFrom("ada", "ada", "bea", "cal"),
    away: fc.boolean(),
    busy: fc.boolean(),
    project: fc.constantFrom(undefined, "app", "site"),
    day: fc.nat(4),
  }),
  { maxLength: 24 },
);
const fleet = shape.map((rows) =>
  rows
    .map(({ parent, owner, away, busy, project, day }, i) => {
      const shared = owner !== "ada";
      return row(idOf(i), {
        owner,
        access: shared ? "view" : undefined,
        parentId: parent === undefined ? undefined : idOf(parent % (i + 1)),
        project: !shared && project !== undefined ? { id: project, name: project } : undefined,
        createdAt: 1 + Math.floor(i / 2),
        updatedAt: now - day * DAY,
        archivedAt: away && !shared ? now : undefined,
        status: busy && !(away && !shared) ? "running" : "idle",
      });
    })
    .reverse(),
);

const ids = (rows: ReadonlyArray<AgentRow>) => rows.map(({ id }) => id).sort();
const heads = (nodes: ReadonlyArray<AgentNode>) => ids(nodes.map(({ agent }) => agent));

it("keeps every agent once under its own owner's nearest present parent, with archive and live branches apart", async () => {
  await fc.assert(
    fc.property(fleet, (agents) => {
      const roots = treesOf(agents);
      const pi = groupsOf(agents, now).flatMap(({ nodes, resting }) => [...nodes, ...resting]);
      expect(ids(roots.flatMap(familyOf))).toEqual(ids(agents));
      expect(ids(pi.flatMap(familyOf))).toEqual(ids(agents));
      expect(heads(pi)).toEqual(heads(roots));
      const visit = (node: AgentNode, above?: AgentRow) => {
        const child = node.agent;
        const parent = agents.find(
          (one) =>
            one.id === child.parentId &&
            one.id !== child.id &&
            one.owner === child.owner &&
            (one.archivedAt === undefined) === (child.archivedAt === undefined),
        );
        expect(above).toBe(parent);
        const starts = node.children.map(({ agent }) => agent.createdAt);
        expect(starts).toEqual(starts.toSorted((a, b) => a - b));
        for (const below of node.children) {
          visit(below, child);
        }
      };
      for (const root of roots) {
        visit(root);
      }
    }),
  );
});

it("finds exactly the same family and work to stop looking up or down, even across an archive", async () => {
  await fc.assert(
    fc.property(fleet, (agents) => {
      for (const agent of agents) {
        const own = agents.filter((one) => one.owner === agent.owner);
        const below = new Set([agent.id]);
        for (const candidate of own.toReversed()) {
          if (candidate.parentId !== undefined && below.has(candidate.parentId)) {
            below.add(candidate.id);
          }
        }
        const expectedBusy = own.some((other) => below.has(other.id) && other.status === "running");
        expect(canArchive(agents, agent.id)).toBe(!expectedBusy);
        expect(ids(agents.filter((one) => ancestorsOf(agents, one.id).includes(agent.id)))).toEqual(
          [...below].filter((id) => id !== agent.id).sort(),
        );
        if (agent.access === undefined && agent.archivedAt === undefined) {
          expect(archivePlan(agents, agent)).toMatchObject({
            busy: expectedBusy,
            below: below.size - 1,
            canHide: currentTrees(agents).some(({ agent: head }) => head.id === agent.id),
          });
        }
      }
    }),
  );
});

it("counts the same families a project filter shows, including quiet ones, and just the owner's", async () => {
  await fc.assert(
    fc.property(fleet, (agents) => {
      const sections = sectionsOf(agents, now);
      const listed = sections.flatMap(({ nodes, resting }) => [...nodes, ...resting]);
      const projects = projectsIn(sections);
      const picked = projects.flatMap(({ id, count }) => {
        const found = listed.filter((node) => inProject(node, id));
        expect(found).toHaveLength(count);
        return found;
      });
      expect(heads(picked)).toEqual(
        heads(listed.filter(({ agent }) => agent.access === undefined)),
      );
      expect(ids([...listed, ...archivedIn(agents)].flatMap(familyOf))).toEqual(ids(agents));
    }),
  );
});

it("cannot lose, duplicate or loop on agents with missing parents or cyclic links", async () => {
  await fc.assert(
    fc.property(fc.array(fc.nat(12), { maxLength: 16 }), (parents) => {
      const agents = parents.map((parent, i) => row(idOf(i), { parentId: idOf(parent) }));
      expect(ids(treeOf(agents).flatMap(familyOf))).toEqual(ids(agents));
      for (const agent of agents) {
        const path = [agent.id, ...ancestorsOf(agents, agent.id)];
        expect(new Set(path).size).toBe(path.length);
      }
    }),
  );
});

it("ignores archived links and their news when applying Later to the list, Scheduled, chat and Back", async () => {
  const member = fc.record({ archived: fc.boolean(), latest: fc.boolean(), later: fc.boolean() });
  await fc.assert(
    fc.property(fc.array(member, { minLength: 1, maxLength: 8 }), (parts) => {
      const agents = parts.map(({ archived, latest, later }, i) =>
        row(idOf(i), {
          parentId: i ? idOf(i - 1) : undefined,
          archivedAt: archived ? now : undefined,
          needsAt: latest ? now : now - DAY,
          needsYou: archived ? undefined : "question",
          later: later ? { at: now - 1 } : undefined,
        }),
      );
      const live = agents.filter(({ archivedAt }) => archivedAt === undefined);
      expect(withNews(agents, "open", now)).toEqual(withNews(live, "open", now));
      const scheduled = new Set(
        timelineOf(agents, now).flatMap(({ slots }) => slots.map(({ entry }) => entry.agent.id)),
      );
      const listed = new Set(
        sectionsOf(agents, now).flatMap(({ nodes }) => nodes.map(({ agent }) => agent.id)),
      );
      for (const node of currentTrees(agents)) {
        const hidden = isPutOff(node.agent, familyOf(node), now);
        expect(isPutOffIn(agents, node.agent, now)).toBe(hidden);
        expect(scheduled.has(node.agent.id)).toBe(hidden);
        expect(listed.has(node.agent.id)).toBe(!hidden);
      }
    }),
  );
});

it("a selection can hold a row still for reading, not keep a newly deferred family in view", async () => {
  await fc.assert(
    fc.property(fc.boolean(), fc.nat(20), (busy, seconds) => {
      const agent = row("head", busy ? { status: "running" } : { unread: true });
      const kept = keep([agent], agent.id, now);
      const later = { at: now, until: now + 1 + 1000 * seconds };
      expect(sectionsOf([{ ...agent, later }], now, kept)).toEqual([]);
    }),
  );
});
