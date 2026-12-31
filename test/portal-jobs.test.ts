import type { LifecycleJobContext } from "agents/lifecycle";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { PortalJobs } from "../src/portal-jobs.ts";

const pushed = vi.hoisted(() => new Array<{ id: string; time: number }>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      jobs: { push: async (job: { id: string; time: number }) => void pushed.push(job) },
    };
  },
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  pushed.length = 0;
});

const due = (id: string): LifecycleJobContext => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the id counts here.
  job: { id } as LifecycleJobContext["job"],
  attempt: 1,
});

it("saves on time however long a portal is in use, and once more when it is quiet", async () => {
  const saves = new Array<boolean>();
  const jobs = new PortalJobs({
    save: async (isQuiet) => void saves.push(isQuiet),
    publish: async () => {},
  });
  const begun = Date.now();
  for (let second = 0; second < 85; second += 5) {
    await jobs.used();
    vi.advanceTimersByTime(5000);
  }
  expect(pushed).toMatchObject([{ id: "save", time: begun + 90_000 }]);
  vi.setSystemTime(begun + 90_000);
  expect(await jobs.onJob(due("save"))).toEqual({ rescheduleAt: begun + 180_000 });
  vi.setSystemTime(begun + 180_000);
  expect(await jobs.onJob(due("save"))).toBeUndefined();
  expect(saves).toEqual([false, true]);

  await jobs.used();
  expect(pushed).toHaveLength(2);
});

it("tries a save that failed again", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  let isFailing = true;
  const jobs = new PortalJobs({
    save: async () => {
      if (isFailing) {
        throw new Error("R2 is away");
      }
    },
    publish: async () => {},
  });
  await jobs.used();
  vi.advanceTimersByTime(90_000);
  expect(await jobs.onJob(due("save"))).toEqual({ rescheduleAt: Date.now() + 90_000 });
  isFailing = false;
  expect(await jobs.onJob(due("save"))).toBeUndefined();
});

function makeKv() {
  const store = new Map<string, unknown>();
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for the object's storage.
    get: <T>(key: string) => store.get(key) as T | undefined,
    put: (key: string, value: unknown) => void store.set(key, value),
    delete: (key: string) => store.delete(key),
  };
}

it("does not treat an active portal as immediately quiet after a DO restart", async () => {
  const kv = makeKv();
  const saves = new Array<boolean>();
  const make = () =>
    new PortalJobs({
      save: async (isQuiet) => void saves.push(isQuiet),
      publish: async () => {},
      kv,
    });

  const begun = Date.now();
  const beforeRestart = make();
  await beforeRestart.used();
  vi.setSystemTime(begun + 80_000);
  await beforeRestart.used();

  // Simulate DO eviction and restart before the scheduled save job fires at begun + 90_000.
  const afterRestart = make();
  vi.setSystemTime(begun + 90_000);
  expect(await afterRestart.onJob(due("save"))).toEqual({ rescheduleAt: begun + 180_000 });
  expect(saves).toEqual([false]);
  expect(afterRestart.state).toEqual({ kind: "active", usedAt: begun + 80_000 });

  // Once quiet for 90s, the next save reports quiet and transitions back to idle.
  vi.setSystemTime(begun + 180_000);
  expect(await afterRestart.onJob(due("save"))).toBeUndefined();
  expect(saves).toEqual([false, true]);
  expect(afterRestart.state).toEqual({ kind: "idle" });
});

it("reschedules if activity arrives while a quiet save is in flight", async () => {
  const kv = makeKv();
  const gate = Promise.withResolvers<void>();
  const jobs = new PortalJobs({
    save: async () => gate.promise,
    publish: async () => {},
    kv,
  });
  const begun = Date.now();
  await jobs.used();
  vi.setSystemTime(begun + 90_000);
  const running = jobs.onJob(due("save"));
  vi.setSystemTime(begun + 91_000);
  await jobs.used();
  gate.resolve();
  expect(await running).toEqual({ rescheduleAt: begun + 181_000 });
  expect(jobs.state).toEqual({ kind: "active", usedAt: begun + 91_000 });
});
