import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import { ProjectSnapshots } from "../src/project-snapshots.ts";
import type { ProjectSnapshot } from "../src/project-snapshots.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const hour = 3_600_000;
const operation = fc.record({
  action: fc.constantFrom(
    "start",
    "start",
    "finish",
    "finish",
    "drop",
    "reset",
    "advance",
    "restart",
  ),
  repo: fc.constantFrom("me/one", "me/two"),
  branch: fc.constantFrom("main", "Main", "topic/🚀"),
  image: fc.constantFrom("v1", "v2"),
  slot: fc.nat(3),
  hours: fc.constantFrom(0, 1, 71, 72, 73),
});

it("only reuses matching, unexpired setups and fences off every unfinished setup on reset", async () => {
  const clock = vi.spyOn(Date, "now");
  try {
    await fc.assert(
      fc.property(fc.array(operation, { size: "max", maxLength: 45 }), (ops) => {
        const db = new DatabaseSync(":memory:");
        try {
          let now = 0;
          clock.mockImplementation(() => now);
          const sql = nodeSql(db);
          let store = new ProjectSnapshots(sql);
          const running: Array<{ snapshot: ProjectSnapshot; generation: number; valid: boolean }> =
            [];
          const kept = new Map<string, ProjectSnapshot>();
          for (const [index, { action, repo, branch, image, slot, hours }] of ops.entries()) {
            const { generation, snapshot } = store.find(repo, branch, image);
            const found = kept.get(`${repo}@${branch}`);
            expect(snapshot).toEqual(found?.image === image ? found : undefined);
            const setup = running.at(-1 - slot);
            switch (action) {
              case "start":
                running.push({
                  generation,
                  valid: true,
                  snapshot: {
                    repo,
                    branch,
                    image,
                    snapshotId: String(index),
                    commit: "abc",
                    begunAt: snapshot?.begunAt ?? now,
                    savedAt: now,
                  },
                });
                break;
              case "finish":
                if (setup) {
                  const one = { ...setup.snapshot, savedAt: now };
                  expect(store.keep(one, setup.generation)).toBe(setup.valid);
                  if (setup.valid) {
                    kept.set(`${one.repo}@${one.branch}`, one);
                  }
                }
                break;
              case "reset": {
                const target = slot === 0 ? undefined : repo.toUpperCase();
                store.forget(target);
                for (const item of running) {
                  if (!target || item.snapshot.repo === repo) {
                    item.valid = false;
                  }
                }
                for (const [key, one] of kept) {
                  if (!target || one.repo === repo) {
                    kept.delete(key);
                  }
                }
                break;
              }
              case "drop":
                if (setup) {
                  const one = setup.snapshot;
                  store.drop(one);
                  const key = `${one.repo}@${one.branch}`;
                  if (kept.get(key)?.snapshotId === one.snapshotId) {
                    kept.delete(key);
                  }
                }
                break;
              case "advance":
                now += hours * hour;
                break;
              case "restart":
                store = new ProjectSnapshots(sql);
                break;
            }
            for (const [key, one] of kept) {
              if (now - one.begunAt >= 72 * hour) {
                kept.delete(key);
              }
            }
            expect(new Set(store.list())).toEqual(new Set(kept.values()));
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
