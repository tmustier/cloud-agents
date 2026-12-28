import type { LifecycleJobContext } from "agents/lifecycle";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SandboxRest } from "../src/sandbox-rest";

const rearm = vi.hoisted(() => vi.fn());
const jobs = vi.hoisted(() => new Map<string, { id: string; time: number }>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      storage: { getAlarm: async () => null },
      jobs: {
        rearm,
        push: async (job: { id: string; time: number }) => void jobs.set(job.id, job),
        get: (id: string) => jobs.get(id),
      },
    };
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  jobs.clear();
});

it("repairs a lost idle job after another alarm without replacing a live check", async () => {
  let running = true;
  const rest = new SandboxRest(
    async () => undefined,
    () => running,
  );
  await rest.arm();
  const job = jobs.get("sandbox-rest");
  expect(job).toMatchObject({ singleflight: true });
  await rest.repair();
  expect(jobs.get("sandbox-rest")).toBe(job);
  jobs.clear();
  await rest.repair();
  expect(jobs.size).toBe(1);
  await rest.recover();
  expect(rearm).toHaveBeenCalledOnce();
  running = false;
  jobs.clear();
  await rest.repair();
  expect(jobs.size).toBe(0);
});

it("keeps the durable check after job retry exhaustion while the container runs", () => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  let running = true;
  const rest = new SandboxRest(
    async () => undefined,
    () => running,
  );
  const context: LifecycleJobContext = {
    attempt: 3,
    job: {
      id: "sandbox-rest",
      capability: "cloud-agent-sandbox-rest",
      fn: "rest",
      time: Date.now(),
      singleflight: true,
      payload: undefined,
      retry: undefined,
      exclusive: false,
      recoveryLoop: false,
      createdAt: Date.now() / 1000,
    },
  };
  expect(rest.onJobError(context, new Error("destroy failed"))).toEqual({
    rescheduleAt: Date.now() + 60_000,
  });
  running = false;
  expect(rest.onJobError(context, new Error("stopped"))).toBeUndefined();
});
