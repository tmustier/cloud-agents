import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseJobSpec } from "../src/job-spec.ts";
import { fake, nodeState, objects } from "./node-worker.ts";
import { Job } from "../src/job.ts";
import { fc } from "./property.ts";

const minute = 60_000;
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

function fixture() {
  vi.setSystemTime(origin);
  Object.assign(objects, { JobEgress: () => ({}) });
  const ctx = nodeState("example");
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
  const open = () => new Job(ctx, fake<Env>({}));
  let job = open();
  return {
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
        const f = fixture();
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

const late = fc.oneof(fc.constant(0), fc.nat(6 * 60 * minute));
it("a failed launch gets a minute to appear and a lost run one retry, even after eviction", async () => {
  await fc.assert(
    fc.asyncProperty(
      late,
      fc.nat(minute - 1),
      late,
      fc.boolean(),
      async (delay, age, retryDelay, failStart) => {
        const f = fixture();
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
        const f = fixture();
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
