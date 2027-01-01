import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import { ProjectImageStore } from "../src/project-images.ts";
import type { KeptProjectImage } from "../src/project-images.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const HOUR = 3_600_000;
const operation = fc.record({
  action: fc.constantFrom(
    "start",
    "start",
    "finish",
    "finish",
    "release",
    "reset",
    "advance",
    "sweep",
    "restart",
  ),
  agent: fc.constantFrom("a", "b", "c"),
  repo: fc.constantFrom("me/one", "me/two"),
  branch: fc.constantFrom("main", "Main", "topic/🚀"),
  provider: fc.constantFrom("cloudflare" as const, "e2b" as const),
  slot: fc.nat(3),
  hours: fc.constantFrom(0, 1, 71, 72, 73),
});

type Modelled = { image: KeptProjectImage; isForgotten: boolean; users: Set<string> };

it("offers only current images, fences off unfinished setups on reset and never lets go of one in use", async () => {
  const clock = vi.spyOn(Date, "now");
  try {
    await fc.assert(
      fc.property(fc.array(operation, { size: "max", maxLength: 45 }), (ops) => {
        const db = new DatabaseSync(":memory:");
        try {
          let now = 0;
          clock.mockImplementation(() => now);
          const sql = nodeSql(db);
          let store = new ProjectImageStore(sql);
          const running: Array<{
            agent: string;
            image: KeptProjectImage;
            generation: number;
            isValid: boolean;
          }> = [];
          const all: Array<Modelled> = [];
          const current = () =>
            all.filter(
              ({ image, isForgotten }, index) =>
                !isForgotten &&
                now - image.begunAt < 72 * HOUR &&
                !all
                  .slice(index + 1)
                  .some(
                    (later) =>
                      !later.isForgotten &&
                      later.image.repo === image.repo &&
                      later.image.branch === image.branch &&
                      later.image.provider === image.provider,
                  ),
            );
          for (const [index, operation] of ops.entries()) {
            const { action, agent, repo, branch, provider, slot, hours } = operation;
            now++;
            switch (action) {
              case "start": {
                const { generation, image } = store.take(agent, repo, branch, provider);
                const fitting = current().filter(
                  (one) => one.image.repo === repo && one.image.provider === provider,
                );
                const expected =
                  fitting.findLast((one) => one.image.branch === branch) ?? fitting.at(-1);
                expect(image).toEqual(expected?.image);
                expected?.users.add(agent);
                running.push({
                  agent,
                  generation,
                  isValid: true,
                  image: {
                    id: String(index),
                    size: 1,
                    commit: "abc",
                    platform: "one",
                    repo,
                    branch,
                    provider,
                    begunAt: image?.begunAt ?? now,
                    savedAt: now,
                  },
                });
                break;
              }
              case "finish": {
                const [setup] = running.splice(-1 - slot, 1);
                if (setup) {
                  expect(store.keep(setup.agent, setup.image, setup.generation)).toBe(
                    setup.isValid,
                  );
                  if (setup.isValid) {
                    const users = new Set([setup.agent]);
                    all.push({ image: setup.image, isForgotten: false, users });
                  }
                }
                break;
              }
              case "release":
                store.release(agent, now);
                for (const { users } of all) {
                  users.delete(agent);
                }
                break;
              case "reset": {
                const target = slot === 0 ? undefined : repo;
                const isMeant = (image: KeptProjectImage) =>
                  target === undefined || image.repo === target;
                expect(store.forget(target?.toUpperCase())).toBe(
                  current().filter(({ image }) => isMeant(image)).length,
                );
                for (const setup of running) {
                  setup.isValid &&= !isMeant(setup.image);
                }
                for (const one of all) {
                  one.isForgotten ||= isMeant(one.image);
                }
                break;
              }
              case "advance":
                now += hours * HOUR;
                break;
              case "sweep": {
                const kept = new Set(current());
                const going = all.filter((one) => !kept.has(one) && one.users.size === 0);
                const ids = store.unused();
                expect(new Set(ids)).toEqual(new Set(going.map(({ image }) => image.id)));
                store.drop(ids);
                for (const one of going) {
                  all.splice(all.indexOf(one), 1);
                }
                break;
              }
              case "restart":
                store = new ProjectImageStore(sql);
                break;
            }
            expect(new Set(store.list())).toEqual(new Set(current().map(({ image }) => image)));
          }
        } finally {
          db.close();
        }
      }),
    );
  } finally {
    clock.mockRestore();
  }
});
