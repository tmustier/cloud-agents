import { expect, it, vi } from "vite-plus/test";
import {
  configurePi,
  context,
  ids,
  piHost,
  sessionOf,
  Things,
} from "../clients/pi-roam/test/property-host.ts";
import { ArchiveSync } from "../clients/pi-roam/cloud-archive.ts";
import { SessionList } from "../clients/pi-roam/session-list.ts";
import { HERE, PlacementStore } from "../clients/pi-roam/placements.ts";
import type { Placement } from "../clients/pi-roam/placements.ts";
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
