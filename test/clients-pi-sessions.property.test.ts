import { expect, it, vi } from "vite-plus/test";
import {
  configurePi,
  context,
  ids,
  piHost,
  sessionOf,
  Things,
} from "../clients/pi-roam/cloud/test/property-host.ts";
import { archiveOf } from "../clients/pi-roam/cloud-coding/archive-rows.ts";
import { ArchiveSync } from "../clients/pi-roam/cloud/cloud-archive.ts";
import { SessionList } from "../clients/pi-roam/cloud/session-list.ts";
import { HERE, PlacementStore } from "../clients/pi-roam/cloud/placements.ts";
import type { Placement } from "../clients/pi-roam/cloud/placements.ts";
import { fc } from "./property.ts";

const sessions = ["a", "b", "c"].map((n) => ids.session(`01a29e82-ee51-77d1-a846-da127078d74${n}`));
const change = fc.record({
  session: fc.constantFrom(...sessions),
  where: fc.constantFrom("clear", "here", "own", "external"),
  archived: fc.boolean(),
});

it("Pi can find exactly the sessions it lists by the agents they actually show", async () => {
  const pi = await piHost(async () => {
    throw new Error("unexpected fetch");
  });
  try {
    await pi.host.root(async (ctx) => {
      const store = await ctx.get(PlacementStore, {});
      await fc.assert(
        fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 8 }), async (changes) => {
          const model = new Map<(typeof sessions)[number], Placement>();
          try {
            for (const { session, where, archived } of changes) {
              if (where === "clear") {
                await store.clear({ session }, ctx);
                model.delete(session);
              } else {
                const placement: Placement =
                  where === "here"
                    ? HERE
                    : {
                        at: "cloud",
                        connection: "worker",
                        agent: where === "own" ? "" : `external-${session}`,
                        archived,
                      };
                await store.set({ session, placement }, ctx);
                model.set(session, placement);
              }
              const cloud = [...model].flatMap(([id, place]) =>
                place.at === "cloud" ? [{ session: id, agent: place.agent || id }] : [],
              );
              expect((await store.cloud({}, ctx)).toSorted()).toEqual(
                cloud.map((row) => row.session).sort(),
              );
              expect(store.inCloud.value).toHaveLength(cloud.length);
              expect(store.inCloud.value).toEqual(expect.arrayContaining(cloud));
              expect(await store.placement({ session }, ctx)).toEqual(model.get(session) ?? HERE);
              for (const agent of [session, `external-${session}`]) {
                expect(await store.showing({ agent }, ctx)).toEqual({
                  session: cloud.find((row) => row.agent === agent)?.session ?? null,
                });
              }
            }
          } finally {
            for (const session of model.keys()) {
              await store.clear({ session }, ctx);
            }
          }
        }),
      );
    }, context);
  } finally {
    await pi.close();
  }
});

const action = fc.record({
  origin: fc.constantFrom("cloud", "pi", "piDuringPoll"),
  archived: fc.boolean(),
  busy: fc.boolean(),
});

it("Pi follows archive changes without echoing them and rolls back a busy archive, even across a stale poll", async () => {
  const posts: Array<string> = [];
  const agent = "external";
  let remote = false;
  let busy = false;
  let delay: (() => Promise<void>) | undefined;
  const pi = await piHost(async (url, init) => {
    const path = new URL(url).pathname;
    if (init?.method === "POST") {
      posts.push(path);
      if (busy && path.endsWith("/archive")) {
        return Response.json({ error: "still running" }, { status: 409 });
      }
      remote = path.endsWith("/archive");
      return Response.json({ ok: true });
    }
    const row = { id: agent, ...(remote && { archivedAt: 1 }), status: busy ? "running" : "idle" };
    await delay?.();
    return Response.json({ agents: [row], approvals: [] });
  });
  try {
    const { connection } = await configurePi(pi);
    const workspace = await pi.workspace(ids.session("01a29e82-ee51-77d1-a846-da127078d74a"));
    const session = sessionOf(workspace);
    await pi.role(workspace, workspace, { kind: "agent", session }, "editor");
    await pi.host.root(async (ctx) => {
      const store = await ctx.get(PlacementStore, {});
      const list = await ctx.get(SessionList, { connection });
      const things = await ctx.get(Things, {});
      await store.set(
        { session, placement: { at: "cloud", agent, connection, archived: false } },
        ctx,
      );
      await ctx.get(ArchiveSync, { session });
      const agreed = async (archived: boolean) => {
        expect((await things.archivedOf({ workspaces: [workspace] }, ctx))[0]?.archived).toBe(
          archived,
        );
        expect((await store.placement({ session }, ctx)).archived).toBe(archived);
        expect(remote).toBe(archived);
      };
      await fc.assert(
        fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 5 }), async (actions) => {
          remote = false;
          await list.look(ctx);
          let model = false;
          for (const step of actions) {
            busy = step.busy;
            posts.length = 0;
            const expected: Array<string> = [];
            if (step.origin === "cloud") {
              remote = model = step.archived;
              await list.look(ctx);
            } else {
              const asked = Promise.withResolvers<void>();
              const answer = Promise.withResolvers<void>();
              delay = () => {
                asked.resolve();
                return answer.promise;
              };
              const pending = step.origin === "piDuringPoll" ? list.look(ctx) : undefined;
              try {
                if (pending) {
                  await asked.promise;
                }
                await pi.things.setArchived(
                  { parent: pi.pi, workspace, archived: step.archived },
                  ctx,
                );
                if (model !== step.archived) {
                  expected.push(`/agents/${agent}/${step.archived ? "archive" : "restore"}`);
                  if (!step.archived || !busy) {
                    model = step.archived;
                  }
                  await vi.waitFor(() => agreed(model), { interval: 0 });
                }
              } finally {
                delay = undefined;
                answer.resolve();
                await pending;
              }
            }
            await agreed(model);
            expect(posts).toEqual(expected);
          }
        }),
      );
    }, context);
  } finally {
    await pi.close();
  }
});

const family = fc.record({
  restore: fc.constantFrom("local", "cloud", "runner"),
  parent: fc.constantFrom("none", "self", "active", "missing"),
  kept: fc.boolean(),
  at: fc.nat(5),
  children: fc.array(fc.nat(5), { maxLength: 4 }),
});

const local = (id: string, at: number) => ({
  kind: ids.kind("pi.session"),
  name: id,
  workspace: ids.workspace(`s-${id}`),
  parent: ids.workspace("pi"),
  archivedAt: ids.epochMs(at),
});
const agent = (id: string) => ({
  id,
  name: id,
  task: "",
  model: "chat",
  pendingApprovals: 0,
  usageCost: 0,
  status: "idle",
  createdAt: 0,
  updatedAt: 0,
});

it("Pi's archive has one entry per restorable family, however many of its agents also have Pi sessions", async () => {
  await fc.assert(
    fc.property(fc.array(family), (families) => {
      const locals = families.flatMap(({ at, children, kept, restore }, i) =>
        !kept && restore !== "local"
          ? []
          : [local(`a${i}`, at), ...children.map((t, j) => local(`a${i}-${j}`, t))],
      );
      const sessions = locals.map(({ workspace, name }) => ({ session: workspace, agent: name }));
      const agents = families.flatMap(({ restore, parent, at, children }, i) => {
        const id = `a${i}`;
        const parentId = parent === "none" ? undefined : parent === "self" ? id : `parent-${id}`;
        if (restore === "local") {
          return [agent(id)];
        }
        return [
          ...(parent === "active" ? [agent(`parent-${id}`)] : []),
          {
            ...agent(id),
            parentId,
            archivedAt: at,
            target: restore === "runner" ? "runner:mac" : "sandbox",
          },
          ...children.map((t, j) => ({ ...agent(`${id}-${j}`), parentId: id, archivedAt: t })),
        ];
      });
      const rows = archiveOf(locals, agents.toReversed(), sessions);
      const expected = families.flatMap(({ restore, children }, i) => {
        if (restore === "runner") {
          return [];
        }
        if (restore === "cloud") {
          return [`cloud:a${i}`];
        }
        return [`local:s-a${i}`, ...children.map((_, j) => `local:s-a${i}-${j}`)];
      });
      expect(rows.map((row) => `${row.kind}:${row.id}`).sort()).toEqual(expected.sort());
      const times = rows.map((row) => row.at);
      expect(times).toEqual(times.toSorted((a, b) => b - a));
      expect(archiveOf(locals, [], sessions)).toHaveLength(locals.length);
    }),
  );
});

const snapshot = fc.uniqueArray(
  fc.record({
    session: fc.constantFrom(...sessions),
    activity: fc.constantFrom("idle", "running", "waiting_approval", "pending", "failed"),
    archived: fc.boolean(),
  }),
  { selector: (row) => row.session, maxLength: sessions.length },
);

it("Pi keeps the sessions of working or waiting agents connected, dropping missing, archived and idle ones", async () => {
  let rows: Array<{ id: string; status: string; pendingApprovals: number; archivedAt?: number }> =
    [];
  const pi = await piHost(async () => Response.json({ agents: rows, approvals: [] }));
  try {
    const { connection } = await configurePi(pi);
    await pi.host.root(async (ctx) => {
      const store = await ctx.get(PlacementStore, {});
      const list = await ctx.get(SessionList, { connection });
      for (const session of sessions) {
        await store.set(
          {
            session,
            placement: { at: "cloud", connection, agent: `worker-${session}`, archived: false },
          },
          ctx,
        );
      }
      await fc.assert(
        fc.asyncProperty(fc.array(snapshot, { minLength: 1, maxLength: 4 }), async (polls) => {
          for (const poll of polls) {
            rows = poll.map(({ session, activity, archived }) => ({
              id: `worker-${session}`,
              status: activity === "pending" ? "idle" : activity,
              pendingApprovals: activity === "pending" ? 1 : 0,
              ...(archived && { archivedAt: 1 }),
            }));
            const wanted = poll
              .filter(
                ({ archived, activity }) =>
                  !archived && activity !== "idle" && activity !== "failed",
              )
              .map((row) => row.session);
            expect((await list.look(ctx)).working.toSorted()).toEqual(wanted.sort());
          }
        }),
      );
    }, context);
  } finally {
    await pi.close();
  }
});
