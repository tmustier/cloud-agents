import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { daysOf } from "../src/bills.ts";
import { UsageLedger } from "../src/usage.ts";
import type { ModelUsage, UsageRow } from "../src/usage.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const boundary = fc.constantFrom(
  "2024-03-01",
  "2026-03-29",
  "2026-04-01",
  "2026-10-25",
  "2026-11-01",
  "2027-01-01",
);
const zone = fc.constantFrom(
  "UTC",
  "Europe/London",
  "America/New_York",
  "Asia/Kathmandu",
  "Pacific/Kiritimati",
);
const expense = fc.record({
  input: fc.nat(1000),
  output: fc.nat(1000),
  cacheRead: fc.nat(10_000),
  cacheWrite: fc.nat(100),
  cost: fc.nat(1024).map((amount) => amount / 1024),
});
type Purchase = {
  agentId: string;
  model: string;
  delta: ModelUsage;
  minutes: number;
  restart: boolean;
};
const event = fc.record({
  agentId: fc.constantFrom("new", "old", "other"),
  model: fc.constantFrom("blue/small", "blue/large", "green/sub/model"),
  delta: expense,
  minutes: fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ min: -1440, max: 1440 })),
  restart: fc.boolean(),
});

function add(a: ModelUsage, b: ModelUsage): ModelUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
  };
}

function dateAt(ms: number, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate();
}

/** A report is a snapshot of a prefix of one agent's work, not a new purchase. */
function snapshots(events: Array<Purchase>) {
  return events.map(({ agentId, minutes, restart }, at) => {
    const work = events.slice(0, at + 1).filter((one) => one.agentId === agentId);
    const totals = Object.fromEntries(
      Array.from(
        Map.groupBy(work, (one) => one.model),
        ([model, entries]) => [model, entries.map(({ delta }) => delta).reduce(add)],
      ),
    );
    return { agentId, minutes, restart, work, totals };
  });
}

it("books each purchase at its first delivery, on local Models days and UTC Cost days, across late reports, replays and restarts", async () => {
  await fc.assert(
    fc.property(
      boundary,
      zone,
      fc.array(event, { minLength: 1, maxLength: 20 }),
      fc.boolean(),
      (date, timeZone, events, quiet) => {
        const start = Date.parse(date);
        const since = start - 2 * 86_400_000;
        const now = start + 2 * 86_400_000;
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT, model TEXT)");
          sql.exec(
            "INSERT INTO agents (id, owner) VALUES ('new', 'one'), ('old', 'one'), ('other', 'two')",
          );
          let ledger = new UsageLedger(sql, since, timeZone);
          const old = { id: "old", createdAt: since - 1 };
          ledger.record(old, undefined, since);
          if (quiet) {
            ledger.record(old, {}, since);
          }
          const seen = new Set<Purchase>();
          let baseline = !quiet;
          const purchases: Array<Omit<UsageRow, "day"> & { at: number }> = [];
          for (const { agentId, minutes, restart, work, totals } of snapshots(events).sort(
            (a, b) => a.minutes - b.minutes,
          )) {
            const at = start + minutes * 60_000;
            const agent = agentId === "old" ? old : { id: agentId, createdAt: since };
            ledger.record(agent, totals, at);
            if (restart) {
              ledger = new UsageLedger(sql, since, timeZone);
            }
            ledger.record(agent, totals, now);
            for (const purchase of work) {
              if (
                !seen.has(purchase) &&
                !(agentId === "old" && baseline) &&
                Object.values(purchase.delta).some((n) => n > 0)
              ) {
                purchases.push({ at, agentId, model: purchase.model, ...purchase.delta });
              }
              seen.add(purchase);
            }
            if (agentId === "old") {
              baseline = false;
            }
          }
          for (const owner of ["one", "two"]) {
            const check = (rows: Array<UsageRow>, days: Array<string>, tz: string) => {
              const expected: Array<UsageRow> = [];
              for (const { at, agentId, model, ...delta } of purchases) {
                const day = dateAt(at, tz).toString();
                if (!days.includes(day) || (agentId === "other") !== (owner === "two")) {
                  continue;
                }
                const previous = expected.find(
                  (row) => row.day === day && row.agentId === agentId && row.model === model,
                );
                if (previous) {
                  Object.assign(previous, add(previous, delta));
                } else {
                  expected.push({ day, agentId, model, ...delta });
                }
              }
              expect(rows).toHaveLength(expected.length);
              expect(rows).toEqual(expect.arrayContaining(expected));
            };
            const report = ledger.report(owner, 5, now);
            const today = dateAt(now, timeZone);
            expect(report.days).toEqual(
              [4, 3, 2, 1, 0].map((days) => today.subtract({ days }).toString()),
            );
            check(report.rows, report.days, timeZone);
            const utc = dateAt(now, "UTC");
            for (const month of [utc.subtract({ months: 1 }), utc]) {
              const days = daysOf(month.toString().slice(0, 7), utc.toString());
              check(ledger.rowsOn(owner, days, "utc"), days, "UTC");
            }
          }
        } finally {
          db.close();
        }
      },
    ),
  );
});

it("includes every calendar day through today, across leap days and year changes", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(fc.constantFrom(2000, 2024, 2100), fc.integer({ min: 1970, max: 2200 })),
      fc.oneof(fc.constantFrom(1, 2, 12), fc.integer({ min: 1, max: 12 })),
      fc.integer({ min: -2, max: 35 }),
      (year, month, offset) => {
        const first = Temporal.PlainDate.from({ year, month, day: 1 });
        const today = first.add({ days: offset });
        const expected = Array.from(
          { length: Math.max(0, Math.min(offset + 1, first.daysInMonth)) },
          (_, days) => first.add({ days }).toString(),
        );
        expect(daysOf(first.toString().slice(0, 7), today.toString())).toEqual(expected);
      },
    ),
  );
});
