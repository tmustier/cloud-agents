import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseJobSpec } from "../src/job-spec.ts";
import { fake, nodeState, objects } from "./node-worker.ts";
import type { Control } from "./node-worker.ts";
import { answerJobs } from "../src/jobs-api.ts";
import { Job } from "../src/job.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const minute = 60_000;
const hour = 60 * minute;
const origin = Date.UTC(2026, 5, 15);
const spec = parseJobSpec("example", {
  command: "echo ok",
  enabled: true,
  schedule: { everyMinutes: 60 },
  size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
  maxMinutes: 5,
  maxHoursPerMonth: 24,
  allowedDomains: [],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("console", { ...console, log() {} });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(files?: unknown) {
  vi.setSystemTime(origin);
  Object.assign(objects, { JobEgress: () => ({}) });
  const database = new DatabaseSync(":memory:");
  const ctx = nodeState("example", nodeSql(database));
  const query = ctx.storage.sql.exec.bind(ctx.storage.sql);
  Object.assign(ctx.storage.sql, {
    exec: (statement: string, ...bindings: Array<string | number | null>) => {
      const cursor = query(statement, ...bindings);
      return Object.assign(cursor, { one: () => cursor.toArray()[0] });
    },
  });
  let alarm: number | undefined;
  ctx.storage.setAlarm = async (at) => {
    alarm = Number(at);
  };
  ctx.storage.deleteAlarm = async () => {
    alarm = undefined;
  };
  const container = {
    running: false,
    starts: 0,
    exit: "",
    marker: "",
    failRead: false,
    failStart: false,
    destroyError: "none" as "none" | "before" | "after",
    images: { jobs: "registry.example/jobs" },
    start() {
      if (container.failStart) {
        throw new Error("could not start");
      }
      container.running = true;
      container.starts++;
    },
    monitor: () => new Promise<void>(() => {}),
    async setInactivityTimeout() {},
    async interceptAllOutboundHttp() {},
    async interceptOutboundHttps() {},
    async destroy() {
      if (container.destroyError !== "before") {
        container.running = false;
      }
      if (container.destroyError !== "none") {
        throw new Error("destroy failed");
      }
    },
    async exec(command: Array<string>) {
      const text = command.join(" ");
      if (container.failRead) {
        throw new Error("read failed");
      }
      const output = text.includes("/run/job/exit")
        ? container.exit
        : text.includes("retry-at-ms")
          ? container.marker
          : text.includes("tail -c")
            ? "last line"
            : "";
      return { output: async () => ({ stdout: new TextEncoder().encode(output) }) };
    },
  };
  Object.assign(ctx, { container });
  const open = () => new Job(ctx, fake<Env>({ OWNER: "ada", FILES: files }));
  let job = open();
  return {
    [Symbol.dispose]() {
      database.close();
    },
    get job() {
      return job;
    },
    get alarm() {
      return alarm;
    },
    container,
    restart() {
      job = open();
    },
    async fire(at: number) {
      vi.setSystemTime(at);
      alarm = undefined;
      await job.alarm();
    },
    async deliver(late = 0) {
      if (alarm === undefined) {
        throw new Error("no next alarm");
      }
      await this.fire(Math.max(Date.now(), Math.trunc(alarm)) + late);
    },
  };
}

const jump = fc.oneof(fc.constant(0), fc.integer({ min: -minute, max: minute }));
it("every manual start has its own receipt, newest first, even if the clock repeats or goes backwards", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(jump, jump, fc.boolean()), { minLength: 1, maxLength: 8 }),
      async (runs) => {
        using f = fixture();
        await f.job.configure("ada", { ...spec, enabled: false });
        const receipts: Array<string> = [];
        let elapsed = 0;
        for (const [offset, duration, restart] of runs) {
          const start = origin + offset;
          vi.setSystemTime(start);
          const { id } = await f.job.runNow();
          if (id === undefined) {
            throw new Error("run refused");
          }
          expect(receipts).not.toContain(id);
          receipts.unshift(id);
          if (restart) {
            f.restart();
          }
          vi.setSystemTime(start + duration);
          await f.job.stopRun();
          elapsed += Math.max(0, duration);
          const status = f.job.status();
          expect(status?.runs.map((run) => run.id)).toEqual(receipts);
          expect(status?.hoursThisMonth).toBe(elapsed / 3_600_000);
          expect(f.job.review({ since: 0 })?.last?.id).toBe(id);
          expect(f.alarm).toBeUndefined();
        }
      },
    ),
  );
});

const late = fc.oneof(fc.constantFrom(0, hour - 1, hour), fc.nat(6 * hour));
it("a failed launch gets a minute to appear and a lost run one retry, even after eviction", async () => {
  await fc.assert(
    fc.asyncProperty(
      late,
      fc.nat(minute - 1),
      late,
      fc.boolean(),
      async (delay, age, retryDelay, failStart) => {
        using f = fixture();
        await f.job.configure("ada", spec);
        f.container.failStart = failStart;
        await f.deliver(delay);
        const start = Date.now();
        expect(f.alarm).toBeGreaterThan(start);
        f.container.running = false;
        f.restart();
        await f.fire(start + age);
        expect(f.job.status()?.running).toBeDefined();
        expect(f.alarm).toBeGreaterThan(Date.now());
        await f.fire(start + minute);
        expect(f.job.status()?.runs[0]?.outcome).toBe("lost");
        expect(f.alarm).toBe(Date.now() + 5 * minute);
        f.container.failStart = false;
        await f.deliver(retryDelay);
        const next = f.job.status()?.nextRunAt;
        f.container.running = false;
        f.restart();
        await f.deliver(minute);
        expect(f.job.status()?.runs.map(({ outcome }) => outcome)).toEqual(["lost", "lost"]);
        expect(f.alarm).toBe(next);
        expect(f.container.starts).toBe(failStart ? 1 : 2);
      },
    ),
  );
});

it("a checkpoint survives reconfiguration and restart until the requested retry or cancellation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 2 * 60 * minute }),
      fc.nat(10 * minute),
      fc.constantFrom("retry", "stop", "disable"),
      async (offset, delay, action) => {
        using f = fixture();
        await f.job.configure("ada", spec);
        await f.job.runNow();
        const retry = origin + offset;
        f.container.exit = "79";
        f.container.marker = `${retry}\n`;
        await f.deliver(delay);
        expect(f.job.status()?.runs[0]?.outcome).toBe("deferred");
        f.restart();
        const updated = { ...spec, schedule: { everyMinutes: 30, offsetMinutes: 0 } };
        await f.job.configure("ada", updated);
        expect(f.alarm).toBe(retry);
        expect((await f.job.runNow()).error).toBeDefined();
        if (action === "stop") {
          expect(await f.job.stopRun()).toBe(true);
          expect(f.alarm).toBe(origin + 30 * minute);
        } else if (action === "disable") {
          await f.job.configure("ada", { ...updated, enabled: false });
          await f.fire(retry);
          expect(f.alarm).toBeUndefined();
          expect(f.container.starts).toBe(1);
        } else {
          if (retry > Date.now()) {
            await f.fire(retry - 1);
          }
          expect(f.container.starts).toBe(1);
          await f.deliver();
          expect(f.container.starts).toBe(2);
          expect(f.alarm).toBeGreaterThan(Date.now());
        }
      },
    ),
  );
});

const ending = fc.constantFrom(
  [0, "done"] as const,
  [42, "failed"] as const,
  [124, "timed out"] as const,
  [137, "timed out"] as const,
);
it("a late or repeated alarm starts once, polls through errors and keeps the result across interrupted destruction", async () => {
  await fc.assert(
    fc.asyncProperty(
      late,
      ending,
      fc.array(fc.nat(20_000), { maxLength: 6 }),
      fc.constantFrom("none", "before", "after"),
      fc.boolean(),
      async (delay, [code, outcome], failures, destroyError, restart) => {
        using f = fixture();
        const c = f.container;
        await f.job.configure("ada", spec);
        expect(f.alarm).toBe(origin + hour);
        await f.fire(origin + hour - 1);
        expect(c.starts).toBe(0);
        await f.deliver(delay);
        const start = Date.now();
        const next = origin + (2 + Math.floor(delay / hour)) * hour;
        const id = f.job.status()?.running?.id;
        expect(id).toBeDefined();
        expect(f.alarm).toBe(start + 2000);
        expect((await f.job.runNow()).error).toBeDefined();
        await f.fire(start);
        c.failRead = true;
        for (const extra of failures) {
          if (restart) {
            f.restart();
          }
          await f.deliver(extra);
          expect(f.alarm).toBeGreaterThan(Date.now());
          expect(f.alarm).toBeLessThanOrEqual(Date.now() + 15_000);
          expect(f.job.status()?.running?.id).toBe(id);
        }
        c.failRead = false;
        c.exit = String(code);
        c.destroyError = destroyError;
        await f.deliver();
        const destroyedAt = Date.now();
        if (destroyError !== "none") {
          c.destroyError = "none";
          if (restart) {
            f.restart();
          }
          await f.deliver(minute);
        }
        expect(c.starts).toBe(1);
        expect(c.running).toBe(false);
        expect(f.job.status()?.runs).toMatchObject([
          {
            id,
            outcome,
            exitCode: code,
            tail: "last line",
            endedAt: destroyError === "before" ? Date.now() : destroyedAt,
          },
        ]);
        expect(f.alarm).toBe(next);
        if (next <= Date.now()) {
          await f.deliver();
          expect(c.starts).toBe(2);
          expect(f.alarm).toBeGreaterThan(Date.now());
        }
      },
    ),
  );
});

it("only runs started in the current UTC month consume its budget, across forward and backward jumps", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 11 }),
      fc.integer({ min: 1, max: hour }),
      fc.boolean(),
      async (month, duration, backwards) => {
        using f = fixture();
        const at = (offset: number) => Date.UTC(2026, month + offset, 15);
        vi.setSystemTime(at(0));
        await f.job.configure("ada", { ...spec, maxMinutes: 60, maxHoursPerMonth: 1 });
        for (const span of [duration, hour - duration]) {
          if (span === 0) {
            continue;
          }
          expect((await f.job.runNow()).id).toBeDefined();
          vi.setSystemTime(Date.now() + span);
          await f.job.stopRun();
        }
        expect(f.job.status()?.hoursThisMonth).toBe(1);
        const starts = f.container.starts;
        await f.deliver();
        expect(f.job.status()?.runs[0]?.outcome).toBe("over budget");
        expect(f.container.starts).toBe(starts);
        expect(f.alarm).toBeGreaterThan(Date.now());
        f.restart();
        vi.setSystemTime(at(backwards ? -1 : 1));
        expect(f.job.status()?.hoursThisMonth).toBe(0);
        expect((await f.job.runNow()).id).toBeDefined();
        expect(f.container.starts).toBe(starts + 1);
      },
    ),
  );
});

const logKey = (id: string) => `jobs/ada/example/${id}.log`;
const cleanup = fc.record({
  beforeFailure: fc.nat(5),
  restart: fc.boolean(),
  byAlarm: fc.boolean(),
  delay: late,
});
it("delete stops first, stays visible through failed cleanup, and resumes on another delete or alarm", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 5 }),
      fc.constantFrom("idle", "running", "deferred"),
      fc.array(cleanup, { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      async (count, state, attempts, repeat) => {
        const logs = new Set<string>();
        let budget = 0;
        let attempted = 0;
        let registered = true;
        let controlFails = false;
        using f = fixture({
          async delete(key: string) {
            attempted++;
            if (budget-- === 0) {
              throw new Error("R2 unavailable");
            }
            logs.delete(key);
          },
          get: async (key: string) => (logs.has(key) ? { body: key } : null),
        });
        const control = {
          jobNames: async () => (registered ? [spec.name] : []),
          registerJob() {
            registered = true;
          },
          async removeJob(name: string) {
            if (controlFails) {
              throw new Error("Control restarting");
            }
            if (name === spec.name) {
              registered = false;
            }
          },
        };
        objects.Control.getByName.mockClear().mockReturnValue(fake<Control>(control));
        Object.assign(objects, { Job: { getByName: () => f.job } });
        const call = (method: string, path = "") => {
          const url = new URL(`https://example.test/jobs/${spec.name}${path}`);
          return answerJobs(
            new Request(url, { method, body: method === "PUT" ? JSON.stringify(spec) : undefined }),
            url,
            "ada",
            fake<DurableObjectStub<Control>>(control),
          );
        };
        await f.job.configure("ada", spec);
        for (let i = 1; i <= count; i++) {
          vi.setSystemTime(origin + i);
          const { id } = await f.job.runNow();
          if (id === undefined) {
            throw new Error("run refused");
          }
          logs.add(logKey(id));
          if (i < count || state === "idle") {
            await f.job.stopRun();
          } else if (state === "deferred") {
            f.container.exit = "79";
            f.container.marker = String(origin + hour);
            await f.deliver();
          }
        }
        for (const [index, attempt] of attempts.entries()) {
          const before = logs.size;
          budget = attempt.beforeFailure % before;
          const expected = before - budget;
          const previous = attempted;
          if (attempt.restart) {
            f.restart();
          }
          if (index > 0 && attempt.byAlarm) {
            await f.deliver(attempt.delay);
          } else {
            expect((await call("DELETE")).status).toBe(202);
          }
          expect(attempted).toBeGreaterThan(previous);
          expect(logs.size).toBe(expected);
          expect(registered).toBe(true);
          expect(f.container.running).toBe(false);
          expect(f.alarm).toBeGreaterThan(Date.now());
          expect(await (await call("GET")).json()).toMatchObject({
            deleting: true,
            spec: { enabled: false },
          });
          const status = f.job.status();
          expect(status?.nextRunAt).toBeUndefined();
          expect(new Set(status?.runs.map(({ id }) => logKey(id)))).toEqual(logs);
          const recent = status?.runs[0];
          if (recent === undefined) {
            throw new Error("remaining log missing");
          }
          expect(await (await call("GET", `/log?run=${recent.id}`)).text()).toBe(logKey(recent.id));
          expect((await call("PUT")).status).toBe(409);
          expect((await call("POST", "/run")).status).toBe(409);
          expect(f.container.starts).toBe(count);
        }
        budget = logs.size;
        controlFails = true;
        await f.deliver();
        expect(logs.size).toBe(0);
        expect(f.alarm).toBeGreaterThan(Date.now());
        controlFails = false;
        f.restart();
        if (repeat) {
          expect((await call("DELETE")).status).toBe(200);
        } else {
          await f.deliver();
        }
        expect(registered).toBe(false);
        expect(f.job.status()).toBeUndefined();
        expect(f.alarm).toBeUndefined();
        expect((await call("GET")).status).toBe(404);
        await f.fire(Date.now() + hour);
        expect(f.container.starts).toBe(count);
        expect((await call("PUT")).status).toBe(200);
      },
    ),
  );
});

it("deletes racing completion wait for one shutdown and do not delete a log twice", async () => {
  await fc.assert(
    fc.asyncProperty(ending, fc.integer({ min: 1, max: 5 }), async ([code], copies) => {
      const steps: Array<string> = [];
      using f = fixture({
        async delete() {
          steps.push("delete");
        },
      });
      objects.Control.getByName.mockClear().mockReturnValue(
        fake<Control>({
          async removeJob() {
            steps.push("unregister");
          },
        }),
      );
      const release = Promise.withResolvers<void>();
      f.container.destroy = async () => {
        steps.push("destroy");
        await release.promise;
        f.container.running = false;
      };
      await f.job.configure("ada", spec);
      await f.job.runNow();
      f.container.exit = String(code);
      const poll = f.deliver();
      await setImmediate();
      const deleting = Array.from({ length: copies }, () => f.job.remove());
      await setImmediate();
      expect(steps).toEqual(["destroy"]);
      expect(f.job.status()).toMatchObject({ deleting: true, spec: { enabled: false } });
      release.resolve();
      await poll;
      expect(await Promise.all(deleting)).toEqual(deleting.map(() => true));
      expect(steps).toEqual(["destroy", "delete", "unregister"]);
      expect(f.alarm).toBeUndefined();
    }),
  );
});
