import { expect, it } from "vite-plus/test";
import { context, ids, piHost } from "../clients/pi-roam/test/property-host.ts";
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
