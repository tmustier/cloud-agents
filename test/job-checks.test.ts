import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { nodeSql } from "./node-sql.ts";
import { parseJobSpec } from "../src/job-spec.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  exports: { JobEgress: () => ({}) },
}));
const { Job } = await import("../src/job.ts");

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for the parts of the platform used by the test.
  return parts as T;
}

/** A job's object with a container that starts when told to, and a command that has ended with `exit`. */
function job() {
  const kv = new Map<string, unknown>();
  const sql = nodeSql();
  const alarms: Array<number> = [];
  const stops = Promise.withResolvers<void>();
  const container = {
    running: false,
    exit: "",
    images: { jobs: "registry.example/jobs@sha256:1" },
    start: vi.fn(),
    snapshotContainer: vi.fn(async ({ name }: { name: string }) => ({
      id: `snap-${name}`,
      size: 1,
    })),
    destroy: vi.fn(async () => {
      container.running = false;
    }),
    monitor: () => stops.promise,
    setInactivityTimeout: async () => {},
    interceptAllOutboundHttp: async () => {},
    interceptOutboundHttps: async () => {},
    exec: async (command: Array<string>) => {
      const text = command.join(" ").includes("/run/job/exit") ? container.exit : "";
      return {
        stdout: null,
        exitCode: Promise.resolve(0),
        output: async () => ({ stdout: new TextEncoder().encode(text) }),
      };
    },
  };
  const ctx = {
    container,
    waitUntil: (work: Promise<unknown>) => {
      void work.catch(() => {});
    },
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      kv: { get: kv.get.bind(kv), put: kv.set.bind(kv), delete: kv.delete.bind(kv) },
      sql: {
        exec: (query: string, ...bindings: Array<string | number | null>) => {
          const rows = sql.exec(query, ...bindings).toArray();
          return { toArray: () => rows, one: () => rows[0] };
        },
      },
      setAlarm: async (at: number) => {
        alarms.push(at);
      },
      deleteAlarm: async () => {},
    },
  };
  const env = { FILES: { put: async () => null, get: async () => null, delete: async () => {} } };
  const object = new Job(fake<DurableObjectState>(ctx), fake<Env>(env));
  const spec = parseJobSpec("probe", {
    command: "echo ok",
    keepDisk: true,
    schedule: { everyMinutes: 10_000 },
    size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
    maxMinutes: 5,
    maxHoursPerMonth: 1,
    allowedDomains: [],
  });
  return {
    object,
    container,
    stop: () => stops.resolve(),
    nextLook: () => (alarms.at(-1) ?? 0) - Date.now(),
    configure: () => object.configure("owner", spec),
    disk: () => kv.get("disk"),
  };
}

/** Starts a run and has it end with `exit`. */
async function runToEnd(
  { object, container }: ReturnType<typeof job>,
  exit: string,
  look: () => Promise<void> = () => object.alarm(),
) {
  await object.runNow();
  container.running = true;
  container.exit = exit;
  vi.advanceTimersByTime(2000);
  await look();
}

describe("looking at a job's run", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_800_000_000_000);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sees a run end within seconds rather than at the next 15 s", async () => {
    const { object, container, nextLook, configure } = job();
    await configure();
    expect(await object.runNow()).toMatchObject({ id: expect.any(String) });
    expect(nextLook()).toBe(2000);
    container.running = true;
    vi.advanceTimersByTime(2000);
    await object.alarm();
    expect(object.status()?.running).toBeDefined();
    container.exit = "0\n";
    vi.advanceTimersByTime(2000);
    await object.alarm();
    expect(object.status()?.running).toBeUndefined();
    expect(object.status()?.runs[0]).toMatchObject({ outcome: "done", exitCode: 0 });
  });

  it("waits for a container that is still starting, and calls it lost after a minute", async () => {
    const { object, nextLook, configure } = job();
    await configure();
    await object.runNow();
    for (const after of [2000, 2000, 4000, 10_000]) {
      vi.advanceTimersByTime(after);
      await object.alarm();
      expect(object.status()?.runs).toEqual([]);
    }
    expect(nextLook()).toBe(4500);
    vi.advanceTimersByTime(45_000);
    await object.alarm();
    expect(object.status()?.runs[0]).toMatchObject({ outcome: "lost" });
  });

  it("calls a run lost at once when its container was seen to stop", async () => {
    const { object, container, stop, configure } = job();
    await configure();
    await object.runNow();
    container.running = true;
    stop();
    await vi.waitFor(() => {
      container.running = false;
      expect(object.status()).toBeDefined();
    });
    await Promise.resolve();
    vi.advanceTimersByTime(2000);
    await object.alarm();
    expect(object.status()?.runs[0]).toMatchObject({ outcome: "lost" });
  });
});

describe("keeping a job's disk", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    vi.setSystemTime(1_800_000_000_000);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits for Cloudflare to finish saving the last disk before saving the next", async () => {
    const it = job();
    await it.configure();
    await runToEnd(it, "0\n");
    expect(it.disk()).toMatchObject({ snapshot: expect.stringMatching(/^snap-/) });
    it.container.snapshotContainer.mockRejectedValueOnce(
      new Error(
        "A snapshot is already in progress for this container. Wait for it to finish before starting another.",
      ),
    );
    await runToEnd(it, "0\n", async () => {
      const looked = it.object.alarm();
      await vi.advanceTimersByTimeAsync(2000);
      await looked;
    });
    expect(it.container.snapshotContainer).toHaveBeenCalledTimes(3);
    expect(it.object.status()?.runs[0]).toMatchObject({ outcome: "done" });
    const second = it.container.snapshotContainer.mock.results[2]?.value;
    expect(it.disk()).toMatchObject({ snapshot: (await second)?.id });
  });

  it("starts the next run empty, not from an older disk, when its disk could not be saved", async () => {
    const it = job();
    await it.configure();
    await runToEnd(it, "0\n");
    expect(it.disk()).toBeDefined();
    it.container.snapshotContainer.mockRejectedValueOnce(new Error("out of space"));
    await runToEnd(it, "0\n");
    expect(it.object.status()?.runs[0]).toMatchObject({ outcome: "done" });
    expect(it.disk()).toBeUndefined();
  });
});
