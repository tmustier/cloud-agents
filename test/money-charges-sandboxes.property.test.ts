import { expect, it } from "vite-plus/test";
import { allocationUsd, containerUsd } from "../src/cloudflare-costs.ts";
import { parseUsage } from "../src/sandbox-usage.ts";
import { SessionStore } from "../src/sessions.ts";
import { trialMeters } from "../src/trial-meters.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const day = 86_400_000;
const midnight = fc.constantFrom(Date.parse("2027-01-01"), Date.parse("2028-03-01"));
const agent = fc.constantFrom("a", "b");
const iso = (ms: number) => new Date(ms).toISOString();
const sample = fc.record({
  agentId: agent,
  start: fc.nat(2),
  offset: fc.constantFrom(-day - 1, -day, -1, 0, 1, day),
  amount: fc.nat(256),
  stopped: fc.boolean(),
  instance: fc.constantFrom("e2b", "e2b", "small"),
});

it("charges increases of each E2B run's high-water mark once across midnight and month end", async () => {
  await fc.assert(
    fc.property(midnight, fc.array(sample), (boundary, samples) => {
      const store = new SessionStore(nodeSql());
      for (const { agentId, start, offset, amount, stopped, instance } of [
        ...samples,
        ...samples.toReversed(),
      ]) {
        const run = {
          instance,
          startedAt: boundary - 2 * day + start,
          allocationUsd: amount / 1024,
        };
        store.addSandboxEvent(
          agentId,
          boundary + offset,
          stopped
            ? { ...run, event: "sandbox_stopped", why: "idle" }
            : {
                ...run,
                event: "sandbox_usage",
                peakAnon: 0,
                anon: 0,
                file: 0,
                oomKills: 0,
                diskUsed: 0,
              },
        );
      }
      const known = new Map<string, number>();
      const charged = new Map<string, number>();
      for (const { agentId, start, offset, amount, instance } of samples.toSorted(
        (a, b) => a.offset - b.offset,
      )) {
        if (instance !== "e2b") {
          continue;
        }
        const run = `${agentId}/${start}`;
        const previous = known.get(run) ?? 0;
        if (amount > previous) {
          const key = `${iso(boundary + offset).slice(0, 10)}/${agentId}`;
          charged.set(key, (charged.get(key) ?? 0) + (amount - previous) / 1024);
          known.set(run, amount);
        }
      }
      const rows = [boundary - 1, boundary].flatMap(
        (at) => store.e2bCosts(iso(at).slice(0, 7)).rows,
      );
      expect(rows).toHaveLength(charged.size);
      expect(new Map(rows.map((r) => [`${r.day}/${r.agentId}`, r.cost]))).toEqual(charged);
    }),
  );
});

const run = fc.record({
  agentId: agent,
  vm: fc.nat(1),
  start: fc.integer({ min: -120_000, max: 120_000 }),
  duration: fc.nat(180_000),
  cpu: fc.integer({ min: 1, max: 4 }),
  gib: fc.integer({ min: 2, max: 6 }),
  resumed: fc.boolean(),
  killed: fc.boolean(),
});

it("counts each E2B execution once, and joining adjacent windows recovers its metered cost", async () => {
  await fc.assert(
    fc.asyncProperty(
      midnight,
      fc.array(run, { minLength: 1 }),
      fc.boolean(),
      async (boundary, runs, reverse) => {
        const events = runs.flatMap(
          ({ agentId, vm, start, duration, cpu, gib, resumed, killed }, id) => {
            const execution = {
              started_at: iso(boundary + start),
              execution_time: duration,
              vcpu_count: cpu,
              memory_mb: gib * 1024,
            };
            const common = { sandboxId: `${agentId}-${vm}`, sandboxExecutionId: String(id) };
            const begun = {
              ...common,
              type: resumed ? "sandbox.lifecycle.resumed" : "sandbox.lifecycle.created",
              timestamp: execution.started_at,
            };
            const ended = {
              ...common,
              type: killed ? "sandbox.lifecycle.killed" : "sandbox.lifecycle.paused",
              eventData: { execution },
            };
            return [begun, ended, ended];
          },
        );
        const byAgent = Map.groupBy(runs, (r): string => r.agentId);
        const agents = Array.from(byAgent, ([agentId, own]) => ({
          provider: "e2b" as const,
          agentId,
          sandboxIds: own.map((r) => `${agentId}-${r.vm}`),
        }));
        const read = async (from: number, to: number, records: typeof events) =>
          trialMeters(
            { agents, from, to },
            { account: "account", e2b: "key" },
            async () => Response.json(records),
            boundary + 60_000,
          );
        const first = await read(boundary - 60_000, boundary, events);
        const second = await read(boundary, boundary + 60_000, events.toReversed());
        const whole = await read(
          boundary - 60_000,
          boundary + 60_000,
          reverse ? events.toReversed() : events,
        );
        expect(whole).toHaveLength(agents.length);
        for (const { agentId, cost, complete } of whole) {
          const own = byAgent.get(agentId) ?? [];
          const price = (left: number, right: number) =>
            own.reduce((total, r) => {
              const before = Math.max(left - r.start, 0);
              const after = Math.max(r.start + r.duration - right, 0);
              return (
                total + Math.max(0, r.duration - before - after) * (14 * r.cpu + 4.5 * r.gib) * 1e-9
              );
            }, 0);
          expect(complete).toBe(true);
          expect(cost).toBeCloseTo(price(-60_000, 60_000), 12);
          expect(first.find((r) => r.agentId === agentId)?.cost).toBeCloseTo(price(-60_000, 0), 12);
          expect(second.find((r) => r.agentId === agentId)?.cost).toBeCloseTo(price(0, 60_000), 12);
        }
      },
    ),
  );
});

it("agrees on Cloudflare memory and disk charges from reservations and byte-seconds", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 2048, max: 6144 }),
      fc.integer({ min: 1000, max: 20_000 }),
      fc.nat(day),
      fc.nat(day),
      (memoryMib, diskMb, a, b) => {
        const size = { memoryMib, diskMb };
        const seconds = (a + b) / 1000;
        const amount = containerUsd({
          cpuTimeSec: 0,
          txBytes: 0,
          allocatedMemory: memoryMib * 2 ** 20 * seconds,
          allocatedDisk: diskMb * 1e6 * seconds,
        });
        expect(amount).toBeCloseTo(allocationUsd(size, a) + allocationUsd(size, b), 12);
      },
    ),
  );
});

it("reports at least live anonymous RAM as peak regardless of cache size and counter order", async () => {
  const counters = fc.record({
    anon: fc.nat(2 ** 34),
    peak: fc.nat(2 ** 34),
    file: fc.nat(2 ** 34),
    oom: fc.nat(10),
    disk: fc.nat(2 ** 36),
  });
  await fc.assert(
    fc.property(
      counters,
      fc.shuffledSubarray(["anon", "peak", "file", "oom", "disk"] as const, { minLength: 5 }),
      (values, order) => {
        const lines = order.map((key) => ` ${key}\t  ${values[key]}`);
        expect(
          parseUsage(["peak unavailable", ...lines, "disk NaN", "anon Infinity", ""].join("\n")),
        ).toEqual({
          anon: values.anon,
          peakAnon: Math.max(values.anon, values.peak),
          file: values.file,
          oomKills: values.oom,
          diskUsed: values.disk,
        });
      },
    ),
  );
});
