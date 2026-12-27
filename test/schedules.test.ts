import type { LifecycleJobContext } from "agents/lifecycle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ScriptEnd } from "../src/schedule.ts";
import { Schedules } from "../src/schedules.ts";
import { nodeSql } from "./node-sql.ts";

const jobs = vi.hoisted(() => new Map<string, number>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      jobs: {
        push: async ({ id, time }: { id: string; time: number }) => void jobs.set(id, time),
        cancel: async (id: string) => jobs.delete(id),
        get: (id: string) => jobs.get(id),
      },
    };
  },
}));

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 11, 27, 12);

beforeEach(() => void vi.useFakeTimers({ now: NOON }));
afterEach(() => {
  vi.useRealTimers();
  jobs.clear();
});

function setUp(end: () => ScriptEnd = () => ({ exitCode: 0, output: "", errors: "" })) {
  const told = new Array<string>();
  const schedules = new Schedules({
    sql: nodeSql(),
    machine: {
      start: async () => {},
      look: async () => end(),
      kill: async () => {},
      rest: async () => {},
    },
    wake: async (id) => void told.push(id),
    unanswered: async () => [],
    changed: async () => {},
  });
  const hourly = (script?: string) =>
    schedules.add({
      time: { everyMinutes: 60, offsetMinutes: 0 },
      message: "Look",
      nextAt: NOON + HOUR,
      maxMinutes: 10,
      ...(script !== undefined && { script }),
    });
  /** Runs what is due by now, as the platform would, until the schedule waits again. */
  const work = async (id: string) => {
    for (let at = jobs.get(id); at !== undefined && at <= Date.now(); at = jobs.get(id)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the id counts here.
      const job = { id } as LifecycleJobContext["job"];
      const outcome = await schedules.onJob({ job, attempt: 1 });
      if (jobs.get(id) !== at) {
        continue;
      }
      if (typeof outcome !== "object" || !("rescheduleAt" in outcome)) {
        jobs.delete(id);
      } else {
        jobs.set(id, outcome.rescheduleAt);
        if (outcome.rescheduleAt - Date.now() < HOUR / 2) {
          vi.setSystemTime(outcome.rescheduleAt);
        }
      }
    }
  };
  const one = () => schedules.list()[0];
  return { schedules, hourly, work, one, told };
}

describe("a schedule", () => {
  it("runs when it is told to, tells the agent each time, and keeps its hours", async () => {
    const { schedules, hourly, work, one, told } = setUp();
    const { id } = await hourly();
    for (const minutes of [5, 10]) {
      vi.setSystemTime(NOON + minutes * 60_000);
      expect(await schedules.run(id)).toBe(true);
      await work(id);
    }
    expect(new Set(told).size).toBe(2);
    expect(one()).toMatchObject({
      nextAt: NOON + HOUR,
      last: { result: "woke" },
      runs: { all: 2, woke: 2 },
    });
    expect(jobs.get(id)).toBe(NOON + HOUR);
    vi.setSystemTime(NOON + HOUR);
    await work(id);
    expect(told).toHaveLength(3);
    expect(await schedules.run("other")).toBe(false);
  });

  it("rests while it is paused, runs then only when it is told to, and goes on at its next hour", async () => {
    const { schedules, hourly, work, one } = setUp();
    const { id } = await hourly("true");
    expect(await schedules.pause(id, true)).toBe(true);
    expect(jobs.has(id)).toBe(false);
    await schedules.onStart();
    expect(jobs.has(id)).toBe(false);
    await schedules.run(id);
    await work(id);
    expect(one()).toMatchObject({ isPaused: true, last: { result: "quiet" }, runs: { all: 1 } });
    expect(jobs.has(id)).toBe(false);
    vi.setSystemTime(NOON + 5 * HOUR);
    expect(await schedules.pause(id, false)).toBe(true);
    expect(one()).not.toHaveProperty("isPaused");
    expect(jobs.get(id)).toBe(NOON + 6 * HOUR);
  });

  it("is paused once the run that has begun is over", async () => {
    const { schedules, hourly, one } = setUp();
    const { id } = await hourly("true");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the id counts here.
    const due = { job: { id } as LifecycleJobContext["job"], attempt: 1 };
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due);
    expect(await schedules.run(id)).toBe(false);
    await schedules.pause(id, true);
    expect(jobs.has(id)).toBe(true);
    expect(await schedules.onJob(due)).toBeUndefined();
    expect(one()).toMatchObject({ isPaused: true, last: { result: "quiet" } });
  });

  it("keeps why its script failed", async () => {
    const { schedules, hourly, work, one } = setUp(() => ({
      exitCode: 1,
      output: "",
      errors: "trying\nno route to host\n",
    }));
    const { id } = await hourly("false");
    await schedules.run(id);
    await work(id);
    expect(one()?.last).toMatchObject({ result: "failed", why: "no route to host" });
  });

  it("can't rest when it comes only once", async () => {
    const { schedules } = setUp();
    const { id } = await schedules.add({
      time: { once: NOON + HOUR },
      message: "Look",
      nextAt: NOON + HOUR,
      maxMinutes: 10,
    });
    expect(await schedules.pause(id, true)).toBe(false);
  });
});
