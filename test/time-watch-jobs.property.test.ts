import { rejects } from "node:assert/strict";
import type { LifecycleJobContext } from "agents/lifecycle";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Finished } from "../src/job-watch.ts";
import { watchReport } from "../src/job-watch.ts";
import { JobWatches } from "../src/job-watches.ts";
import { RunnerWatches } from "../src/runner-watches.ts";
import { SLACK_MAX_CHUNK_CHARS } from "../src/slack.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const queued = vi.hoisted(() => new Set<string>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycle = {
      jobs: {
        push: async ({ id }: { id: string }) => void queued.add(id),
        get: (id: string) => (queued.has(id) ? id : undefined),
        cancel: async (id: string) => void queued.delete(id),
      },
    };
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
});

function due(id: string): LifecycleJobContext {
  const runner = !id.startsWith("watch-job:");
  return {
    job: {
      id,
      capability: runner ? "runner-watches" : "job-watches",
      fn: runner ? "wake" : "check",
      time: 0,
      payload: null,
      retry: undefined,
      singleflight: true,
      exclusive: false,
      recoveryLoop: false,
      createdAt: 0,
    },
    attempt: 1,
  };
}

const agent = fc.constantFrom("amy", "ben", "cal");
const runner = fc.constantFrom("studio", "laptop");
const command = fc.record({
  agent,
  runner,
  action: fc.constantFrom("watch", "watch", "end", "end-all", "connect", "offline", "lose-receipt"),
  message: fc.string({ unit: "grapheme", maxLength: 6 }),
});

it("a runner wakes just its current waiters once, with their latest request, across stale jobs and retries", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 25 }), async (steps) => {
      queued.clear();
      const sql = nodeSql();
      const actual: Array<string> = [];
      const expected: Array<string> = [];
      const model = new Map<
        string,
        { agent: string; runner: string; id: string; message: string }
      >();
      let online = false;
      let lost = false;
      const open = () =>
        new RunnerWatches(
          sql,
          async () => online,
          async (who, id, message) => {
            actual.push(`${who}:${id}:${message}`);
            if (lost) {
              throw new Error("lost receipt");
            }
          },
        );
      const retired = new Set<string>();
      for (const [i, { agent: who, runner: name, action, message }] of steps.entries()) {
        const book = open();
        const key = `${who}:${name}`;
        if (action === "watch") {
          const id = `wake-${i}`;
          const kept = model.get(key)?.id ?? id;
          model.set(key, { agent: who, runner: name, id: kept, message });
          await book.add(who, name, id, message);
          expect([...queued]).toEqual([kept]);
        } else if (action === "end" || action === "end-all") {
          book.remove(who, action === "end" ? `runner:${name}` : undefined);
          for (const [k, row] of model) {
            if (row.agent === who && (action === "end-all" || row.runner === name)) {
              model.delete(k);
              retired.add(row.id);
            }
          }
        } else {
          await book.check(name);
          const waiting = [...model].filter(([, row]) => row.runner === name);
          expect([...queued]).toEqual(waiting.map(([, row]) => row.id));
          for (const [k, row] of waiting) {
            online = action !== "offline";
            lost = action === "lose-receipt";
            const text =
              `${row.agent}:${row.id}:Runner ${name} is online and its helper answers.\n${row.message}`.trimEnd();
            if (lost) {
              await rejects(book.onJob(due(row.id)), /lost receipt/);
              expected.push(text);
              lost = false;
            }
            await open().onJob(due(row.id));
            if (online) {
              expected.push(text);
              retired.add(row.id);
              model.delete(k);
            }
          }
        }
        queued.clear();
        online = true;
        for (const id of retired) {
          await open().onJob(due(id));
        }
        expect(
          open()
            .all()
            .map(({ agentId, runner, id }) => [agentId, runner, id]),
        ).toEqual([...model.values()].map(({ agent, runner, id }) => [agent, runner, id]));
        expect(actual).toEqual(expected);
      }
    }),
  );
});

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Just the SQLite and synchronous KV used by JobWatches.
  return parts as T;
}

function storageForJob() {
  const data = new Map<string, unknown>();
  return fake<DurableObjectStorage>({
    sql: nodeSql(),
    kv: {
      get: (id: string) => structuredClone(data.get(id)),
      put: (id: string, value: unknown) => data.set(id, structuredClone(value)),
      delete: (id: string) => data.delete(id),
      list: ({ prefix }: { prefix: string }) => [...data].filter(([id]) => id.startsWith(prefix)),
    },
    transactionSync: (work: () => void) => work(),
  });
}

const batch = fc.record({
  outcomes: fc.array(
    fc.constantFrom("failed", "over budget", "lost", "timed out", "done", "stopped", "deferred"),
  ),
  unreadable: fc.boolean(),
  unavailable: fc.boolean(),
  tick: fc.constantFrom(-1, 0, 1, 60_000),
});

it("the job outbox preserves every failed run in completion order through read and send outages", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(batch), fc.boolean(), async (batches, flood) => {
      queued.clear();
      let now = 1_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const storage = storageForJob();
      const runs: Array<Finished> = [];
      const received: Array<string> = [];
      const failed: Array<string> = [];
      let unreadable = false;
      let sends = Infinity;
      let complete: boolean | undefined;
      const open = () =>
        new JobWatches({
          storage,
          read: async (_name, cursor) => {
            if (unreadable) {
              throw new Error("reading failed");
            }
            return watchReport({ enabled: true, runs, nextRunAt: now + 60_000 }, cursor);
          },
          send: async (text) => {
            if (sends-- <= 0) {
              throw new Error("send failed");
            }
            received.push(text);
          },
          report: (_name, ok) => {
            complete = ok;
          },
        });
      const add = (outcome: Finished["outcome"]) => {
        const id = `r${runs.length}`;
        runs.push({ id, endedAt: now, outcome, exitCode: null });
        if (["failed", "over budget", "lost", "timed out"].includes(outcome)) {
          failed.push(`${id} ${outcome}`);
        }
      };
      await open().add("catalog");
      const job = due("watch-job:catalog");
      const review = async () => {
        const book = open();
        await book.onStart();
        expect(queued.has(job.job.id)).toBe(true);
        expect(await book.onJob(job)).toEqual({ rescheduleAt: now + 600_000 });
        const state = open().list()[0];
        expect(complete).toBe(!unreadable && !state?.awaitingDelivery);
        if (!unreadable) {
          expect(state?.lastRun).toBe(runs.at(-1)?.id);
        }
      };
      now += 60_000;
      if (flood) {
        for (let i = 0; i < 100; i++) {
          add("failed");
        }
        sends = 1;
        await review();
        expect(open().list()[0]?.awaitingDelivery).toBe(true);
      }
      for (const step of batches) {
        now += step.tick;
        step.outcomes.forEach(add);
        unreadable = step.unreadable;
        sends = step.unavailable ? 0 : Infinity;
        await review();
      }
      unreadable = false;
      sends = Infinity;
      await review();
      await review();
      expect(complete).toBe(true);
      expect(received.every((text) => text.length <= SLACK_MAX_CHUNK_CHARS)).toBe(true);
      const notices = received
        .join("\n")
        .split("\n")
        .flatMap((line) => line.split("catalog run ").slice(1));
      expect(notices).toEqual(failed);
    }),
  );
});

it("a runner probe in flight respects edits, cancellation and replacement", async () => {
  await fc.assert(
    fc.asyncProperty(
      agent,
      runner,
      fc.constantFrom("edit", "cancel", "replace"),
      fc.boolean(),
      async (who, name, change, connected) => {
        queued.clear();
        const probe = Promise.withResolvers<boolean>();
        const heard: Array<[string, string]> = [];
        const book = new RunnerWatches(
          nodeSql(),
          () => probe.promise,
          async (_who, id, text) => {
            heard.push([id, text]);
          },
        );
        await book.add(who, name, "old", "first");
        const checking = book.onJob(due("old"));
        if (change !== "edit") {
          book.remove(who);
        }
        if (change !== "cancel") {
          await book.add(who, name, "new", "second");
        }
        probe.resolve(connected);
        await checking;
        expect(heard).toEqual(
          change === "edit" && connected
            ? [["old", `Runner ${name} is online and its helper answers.\nsecond`]]
            : [],
        );
        expect(book.all().map(({ id }) => id)).toEqual(
          change === "replace" ? ["new"] : change === "edit" && !connected ? ["old"] : [],
        );
      },
    ),
  );
});

it("removing and recreating a job watch during a read or send makes old work inert", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.nat(20),
      async (stopAtSend, restart, elapsed) => {
        queued.clear();
        let now = 1_000_000;
        vi.spyOn(Date, "now").mockImplementation(() => now);
        const storage = storageForJob();
        const sent: Array<string> = [];
        const reports: Array<boolean> = [];
        const name = "catalog";
        const replace = async () => {
          await book.remove(name);
          now += elapsed;
          if (restart) {
            await book.add(name);
          }
        };
        const book = new JobWatches({
          storage,
          read: async () => {
            if (!stopAtSend) {
              await replace();
            }
            return undefined;
          },
          send: async (text, _signal, active) => {
            await replace();
            if (active()) {
              sent.push(text);
            }
          },
          report: (_name, ok) => {
            reports.push(ok);
          },
        });
        await book.add(name);
        expect(await book.onJob(due(`watch-job:${name}`))).toBeUndefined();
        expect(sent).toEqual([]);
        expect(reports).toEqual([]);
        expect(book.list()).toMatchObject(
          restart ? [{ name, checkedAt: undefined, awaitingDelivery: false }] : [],
        );
        expect(storage.sql.exec("SELECT * FROM job_notices").toArray()).toEqual([]);
      },
    ),
  );
});
