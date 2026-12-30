import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import { ImagePacking } from "../src/image-packing";
import { nodeSql } from "./node-sql";
import { fc } from "./property";

vi.mock("agents/lifecycle", () => ({ LifecycleCapability: class {} }));

it("resumes packing after every batch without handing a vanished agent’s cursor to the next", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({ pages: fc.integer({ min: 1, max: 5 }), removeAt: fc.option(fc.nat(4)) }),
        { maxLength: 8 },
      ),
      fc.nat(4),
      async (agents, delay) => {
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY)");
          const expected: Array<string> = [];
          for (const [id, { pages, removeAt }] of agents.entries()) {
            sql.exec("INSERT INTO agents VALUES (?)", String(id));
            for (let page = 0; page < pages; page++) {
              expected.push(`${id}:${page}`);
              if (page === removeAt) {
                break;
              }
            }
          }
          const progress = new Map<string, unknown>();
          const kv = {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
            get: <T>(key: string) => progress.get(key) as T | undefined,
            put: (key: string, value: unknown) => {
              progress.set(key, structuredClone(value));
            },
          };
          const calls: Array<string> = [];
          for (let step = 0; step <= delay + expected.length + 1; step++) {
            const packing = new ImagePacking(
              sql,
              kv,
              {
                async pack(id, _limit, after) {
                  const page = after?.seq ?? 0;
                  calls.push(`${id}:${page}`);
                  const agent = agents[Number(id)];
                  if (page === agent?.removeAt) {
                    sql.exec("DELETE FROM agents WHERE id=?", id);
                  }
                  return page + 1 === agent?.pages ? null : { imageId: id, seq: page + 1 };
                },
              },
              () => step >= delay,
            );
            const result = await packing.onJob();
            if (step < delay) {
              expect(result).toHaveProperty("rescheduleAt");
              expect(calls).toHaveLength(0);
            } else if (step >= delay + expected.length) {
              expect(result).toBeUndefined();
            }
          }
          expect(calls).toEqual(expected);
        } finally {
          db.close();
        }
      },
    ),
  );
});
