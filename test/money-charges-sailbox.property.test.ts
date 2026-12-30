import { expect, it } from "vite-plus/test";
import { SailboxLedger } from "../src/sailbox-costs.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const boundary = Date.parse("2028-03-01");
const now = boundary + 90_123;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const spend = fc.record({
  at: fc.constantFrom(boundary - 60_000, boundary, boundary + 60_000),
  name: fc.constantFrom("trial", "regular", "someone-else", "different-provider"),
  nanos: fc.integer({ min: 1, max: 2_000_000_000 }),
});

type Spend = { at: number; name: string; nanos: number };

function provider(events: Array<Spend>, pageSize: number): typeof fetch {
  return async (input) => {
    const params = new URL(String(input)).searchParams;
    const from = Date.parse(params.get("from") ?? "");
    const to = Date.parse(params.get("to") ?? "");
    const records = events.filter(({ at }) => at >= from && at < to);
    const by = params.get("group_by");
    const all =
      by === "day"
        ? Array.from(
            Map.groupBy(records, ({ at }) => dayOf(at)),
            ([day, items]) => ({
              start_at: day,
              cost_usd_nanos: items.reduce((sum, r) => sum + r.nanos, 0),
            }),
          )
        : records.map(({ name, nanos }) => ({ name, cost_usd_nanos: nanos }));
    const start = Number(params.get("starting_after"));
    return Response.json({
      group_by: by,
      pricing_configured: true,
      has_more: start + pageSize < all.length,
      groups: all
        .slice(start, start + pageSize)
        .map((group, i) => ({ ...group, key: String(start + i + 1) })),
    });
  };
}

it("keeps Sailbox spend through a move to Cloudflare, even when a cached day omitted that trial", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(spend),
      fc.integer({ min: 1, max: 4 }),
      fc.boolean(),
      fc.boolean(),
      async (events, size, switched, cached) => {
        const sql = nodeSql();
        sql.exec(
          "CREATE TABLE agents (owner TEXT, id TEXT, sandbox_provider TEXT, sandbox_trial TEXT, created_at INTEGER)",
        );
        sql.exec(
          `INSERT INTO agents VALUES ('ada','trial',?,'sailbox',?), ('ada','regular','sailbox',NULL,?),
      ('eve','someone-else','cloudflare','sailbox',?), ('ada','different-provider','e2b',NULL,?)`,
          switched ? "cloudflare" : "sailbox",
          boundary - 60_000,
          boundary - 60_000,
          boundary - 60_000,
          boundary - 60_000,
        );
        const ledger = new SailboxLedger(sql);
        const completed = events.filter(({ at }) => at < boundary + 60_000);
        if (cached && switched) {
          for (const [day, list] of Map.groupBy(completed, ({ at }) => dayOf(at))) {
            const sum = list.reduce((total, item) => total + item.nanos, 0);
            const regular = list.reduce(
              (total, item) => total + (item.name === "regular" ? item.nanos : 0),
              0,
            );
            sql.exec(
              "INSERT INTO sailbox_days VALUES ('ada',?,'app',?,?)",
              day,
              sum,
              JSON.stringify(regular ? { regular } : {}),
            );
          }
        }
        for (const month of ["2028-02", "2028-03"]) {
          const ours = completed.filter(
            ({ at, name }) => dayOf(at).startsWith(month) && ["trial", "regular"].includes(name),
          );
          const expected = Array.from(
            Map.groupBy(ours, (item) => item.name),
            ([agentId, items]) => ({
              day: month === "2028-02" ? "2028-02-29" : "2028-03-01",
              agentId,
              cost: items.reduce((sum, item) => sum + item.nanos, 0) / 1e9,
            }),
          );
          for (const records of [events, events.toReversed()]) {
            const { months, sailbox } = await ledger.bill(
              "ada",
              month,
              now,
              0,
              false,
              "key",
              async () => "app",
              provider(records, size),
            );
            expect(months).toEqual(["2028-02", "2028-03"]);
            expect(sailbox?.failed).toBeUndefined();
            expect(sailbox?.rows).toEqual(expect.arrayContaining(expected));
            expect(sailbox?.rows).toHaveLength(expected.length);
          }
        }
      },
    ),
  );
});
