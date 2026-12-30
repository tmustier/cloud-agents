import { expect, it } from "vite-plus/test";
import { CloudflareLedger, splitBy } from "../src/cloudflare-costs.ts";
import type { CloudflareRow } from "../src/cloudflare-costs.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const day = 86_400_000;
const date = (at: number) => new Date(at).toISOString().slice(0, 10);
const copy = "cloud-agents-test-demo";
const agents = new Set(["a", "b", "other"]);
const reading = fc.record({
  offset: fc.constantFrom(-1, 0, 1),
  name: fc.constantFrom("a", "b", "other", "ada:job", "ada:copy"),
  cpu: fc.oneof(fc.constant(22_500), fc.nat(60_000)),
  duration: fc.nat(800_000),
  requests: fc.nat(20_000_000),
  tail: fc.boolean(),
  gb: fc.integer({ min: 1, max: 600 }),
  buildMinutes: fc.nat(8000),
  pushSeconds: fc.nat(480_000),
  corrected: fc.boolean(),
});
const sum = (amounts: Array<number>) => amounts.reduce((total, amount) => total + amount, 0);
const costOf = (rows: Array<CloudflareRow>, matches: (row: CloudflareRow) => boolean) =>
  rows.reduce((total, row) => total + (matches(row) ? row.cost : 0), 0);
const dates = fc.constantFrom("2027-01-01", "2027-03-01", "2028-03-01", "2028-05-01");

it("reconciles every day's Cloudflare charges after allowances, replays and in-flight test deployments", async () => {
  await fc.assert(
    fc.asyncProperty(dates, fc.array(reading, { minLength: 1 }), async (start, samples) => {
      const sql = nodeSql();
      sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
      sql.exec("INSERT INTO agents VALUES ('a','ada'), ('b','ada'), ('other','eve')");
      const ledger = new CloudflareLedger(sql);
      const boundary = Date.parse(start);
      const on = (offset: number) => date(boundary + offset * day);
      const builds = new Map<string, Map<string, number>>();
      for (const [offset, records] of Map.groupBy(samples, (r) => r.offset)) {
        builds.set(
          on(offset),
          new Map(
            Array.from(agents, (id) => [
              id,
              sum(records.map((r) => (r.name === id ? r.pushSeconds : 0))) / 60,
            ]),
          ),
        );
      }
      const reload = async (records: typeof samples) => {
        const result = {
          durableObjectsPeriodicGroups: records.map(({ offset, name, duration }) => ({
            dimensions: {
              date: on(offset),
              objectId: `object-${name}`,
              name,
              namespaceId: name === "ada:copy" ? "copy" : "live",
            },
            sum: { duration },
          })),
          containersUsageAdaptiveGroups: records.map(({ offset, name, cpu }) => ({
            dimensions: {
              date: on(offset),
              instanceId: `object-${name}`,
              applicationId: name === "ada:copy" ? "copy" : "live",
            },
            sum: { cpuTimeSec: cpu },
          })),
          workersInvocationsAdaptive: records.map(({ offset, requests, tail }) => ({
            dimensions: {
              date: on(offset),
              eventType: tail ? "tail" : "fetch",
              scriptName: "site",
            },
            sum: { requests },
          })),
          workersBuildsBuildMinutesAdaptiveGroups: records.map(({ offset, buildMinutes }) => ({
            dimensions: { date: on(offset) },
            sum: { buildMinutes },
          })),
          r2StorageAdaptiveGroups: records.map(({ offset, gb }, i) => ({
            dimensions: { date: on(offset), bucketName: `storage-${i}` },
            max: { payloadSize: gb * 1e9 },
          })),
        };
        await ledger.read(
          async ({ query }) => {
            if (query.includes("containersUsageAdaptiveGroups")) {
              ledger.resources.noteDeploy("b", copy, boundary);
              ledger.resources.own("namespace:copy", copy);
            }
            return { data: { viewer: { accounts: [result] } } };
          },
          "account",
          agents,
          boundary + day,
        );
      };
      function auditMonth(month: string, rows: Array<CloudflareRow>, records: typeof samples) {
        const inMonth = records.filter((r) => on(r.offset).startsWith(month));
        const lastDay = new Date(Date.parse(`${month}-01`) + 31 * day);
        lastDay.setUTCDate(0);
        const through = Math.max(0, ...inMonth.map((r) => Number(on(r.offset).slice(-2))));
        const offsets = [-1, 0, 1].filter((i) => on(i).startsWith(month));
        for (const offset of offsets) {
          const today = inMonth.filter((r) => r.offset === offset);
          const earlier = inMonth.filter((r) => r.offset < offset);
          const charged = rows.filter((r) => r.day === on(offset));
          const total = (product: CloudflareRow["product"]) =>
            costOf(charged, (r) => r.product === product);
          const over = (amount: (r: (typeof samples)[number]) => number, allowance: number) =>
            Math.max(0, sum(today.map(amount)) - Math.max(0, allowance - sum(earlier.map(amount))));
          const cpu = over((r) => r.cpu, 22_500) * 0.00002;
          expect(total("sandboxes") + total("jobs") + total("testCopies")).toBeCloseTo(cpu, 10);
          expect(total("workers")).toBeCloseTo(
            (over((r) => (r.tail ? 0 : r.requests), 1e7) * 0.3) / 1e6,
            10,
          );
          expect(total("durableObjects")).toBeCloseTo(
            (over((r) => r.duration, 400_000) * 12.5) / 1e6,
            10,
          );
          const cpuFor = (name: string) =>
            (cpu * sum(today.map((r) => (r.name === name ? r.cpu : 0)))) /
            Math.max(1, sum(today.map((r) => r.cpu)));
          expect(total("jobs")).toBeCloseTo(cpuFor("ada:job"), 10);
          expect(total("testCopies")).toBeCloseTo(cpuFor("ada:copy"), 10);
          for (const id of agents) {
            const share = costOf(
              charged,
              (r) =>
                r.product === "sandboxes" &&
                (id === "other" ? r.source === "members" : r.agentId === id),
            );
            expect(share).toBeCloseTo(cpuFor(id), 10);
          }
          const buildsCost = over((r) => r.buildMinutes, 6000) * 0.005;
          expect(total("builds")).toBeCloseTo(buildsCost, 10);
          const jobs = builds.get(on(offset)) ?? new Map<string, number>();
          const measured = sum(today.map((r) => r.buildMinutes));
          const attributed = Math.max(measured, sum([...jobs.values()]));
          for (const id of ["a", "b"]) {
            const share = costOf(charged, (r) => r.product === "builds" && r.agentId === id);
            expect(share).toBeCloseTo(
              attributed === 0 ? 0 : (buildsCost * (jobs.get(id) ?? 0)) / attributed,
              10,
            );
          }
          const prefix = inMonth.filter((r) => r.offset <= offset);
          const days = Math.min(through, Number(on(offset).slice(-2)));
          const storage = costOf(rows, (r) => r.product === "r2" && r.day <= on(offset));
          expect(storage).toBeCloseTo(
            (Math.max(0, sum(prefix.map((r) => r.gb)) - 10 * days) * 0.015) / lastDay.getUTCDate(),
            10,
          );
        }
      }
      const audit = (records: typeof samples) => {
        const costs = new Map<string, number>();
        for (const month of [on(-1).slice(0, 7), start.slice(0, 7)]) {
          const rows: Array<CloudflareRow> = [];
          for (const [owner, ids] of [
            ["ada", ["a", "b"]],
            ["eve", ["other"]],
          ] as const) {
            const bill = ledger.bill(owner, month, builds);
            expect(bill.problem).toBeUndefined();
            expect(bill.plan).toBe(5);
            expect(
              bill.rows.every(
                (r) =>
                  r.day.startsWith(month) && (!r.agentId || ids.some((id) => id === r.agentId)),
              ),
            ).toBe(true);
            if (owner === "ada") {
              rows.push(...bill.rows);
            }
            for (const id of ids) {
              const own = costOf(bill.rows, (r) => r.agentId === id);
              costs.set(id, (costs.get(id) ?? 0) + own);
            }
          }
          auditMonth(month, rows, records);
        }
        const actual = ledger.spentByAgent(() => builds);
        for (const [id, cost] of costs) {
          expect(actual.get(id) ?? 0).toBeCloseTo(cost, 10);
        }
      };
      await reload(samples);
      audit(samples);
      const corrected = samples.filter((r) => !r.corrected).toReversed();
      await reload(corrected);
      await reload(corrected.toReversed());
      audit(corrected);
    }),
  );
});

it("allocates no more build minutes than measured and scales all pushes together", async () => {
  await fc.assert(
    fc.property(fc.nat(1_000_000), fc.array(fc.nat(1_000_000)), (totalMs, durations) => {
      const known = new Map(durations.map((ms, i) => [String(i), ms / 60_000]));
      const { parts, rest } = splitBy(totalMs / 60_000, known);
      const reported = sum(durations);
      expect(rest * 60_000).toBeCloseTo(Math.max(0, totalMs - reported), 6);
      expect(parts).toHaveLength(known.size);
      expect((sum(parts.map((p) => p.quantity)) + rest) * 60_000).toBeCloseTo(totalMs, 6);
      for (const { agentId, quantity } of parts) {
        const ms = durations[Number(agentId)] ?? 0;
        expect(quantity * 60_000).toBeCloseTo(
          reported > totalMs ? (ms * totalMs) / reported : ms,
          6,
        );
      }
    }),
  );
});
