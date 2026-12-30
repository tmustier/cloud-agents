import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { parseAppBatch } from "../src/app-events.ts";
import { SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const envelope = { visit: "phone", n: 0, device: "ios-1", build: "page.js" };
const batch = fc.record({
  visit: fc.constantFrom("phone", "tab", "other"),
  n: fc.integer({ min: 0, max: 5 }),
  times: fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 1, maxLength: 6 }),
});

it("keeps the first copy of each visit's batch, in capture order even for tied or reversed clocks and late retries", async () => {
  await fc.assert(
    fc.property(
      fc.array(batch, { minLength: 1, maxLength: 20 }),
      fc.oneof(fc.constant(0), fc.integer({ min: 90, max: 130 })),
      (attempts, gap) => {
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          const store = new SessionStore(sql);
          const expected = new Map<
            string,
            Array<{ visit: string; at: number; step: number; i: number; release: string }>
          >();
          for (const [step, { visit, n, times }] of attempts.entries()) {
            const key = `${visit}:${n}`;
            const release = `r${step}`;
            const events = times.map((at, i) => [at, "room", "/", { step, i }]);
            const parsed = parseAppBatch(JSON.stringify({ ...envelope, visit, n, events }));
            if (!parsed) {
              throw new Error("Dropped a well-formed batch");
            }
            store.addAppBatch(parsed, release, step);
            if (!expected.has(key)) {
              expected.set(
                key,
                times.map((at, i) => ({ visit, at, step, i, release })),
              );
            }
          }
          for (let n = 0; n < gap; n++) {
            store.addAppBatch({ ...envelope, visit: "away", n, events: [] }, "away", 100 + n);
          }
          const restarted = new SessionStore(sql);
          for (const { visit, n, times } of attempts.toReversed()) {
            restarted.addAppBatch(
              { ...envelope, visit, n, events: times.map((at) => [at, "room", "/"]) },
              "retried",
              300,
            );
          }
          expect(
            sql
              .exec(
                `SELECT visit, at, details ->> 'step' AS step, details ->> 'i' AS i, release FROM app_events ORDER BY received_at, i`,
              )
              .toArray(),
          ).toEqual([...expected.values()].flat());
          expect(
            sql
              .exec(
                `SELECT json_extract(e.value, '$[3].i') AS i FROM app_batches b JOIN json_each(b.events) e ORDER BY b.id, e.key`,
              )
              .toArray(),
          ).toEqual([...expected.values()].flat().map(({ i }) => ({ i })));
        } finally {
          db.close();
        }
      },
    ),
  );
});
