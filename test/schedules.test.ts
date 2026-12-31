import type { LifecycleJobContext } from "agents/lifecycle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Schedule, ScriptEnd } from "../src/schedule.ts";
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

const due = (id: string): LifecycleJobContext => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the id counts here.
  job: { id } as LifecycleJobContext["job"],
  attempt: 1,
});

function setUp(end: () => ScriptEnd = () => ({ exitCode: 0, output: "", errors: "" })) {
  const told = new Array<string>();
  const options = {
    sql: nodeSql(),
    machine: {
      start: vi.fn(async (_attempt: string) => {}),
      look: vi.fn(async (_attempt: string): Promise<ScriptEnd | "running" | "gone"> => end()),
      kill: vi.fn(async (_attempt: string) => {}),
      rest: vi.fn(async () => {}),
    },
    wake: vi.fn(async (id: string, _text: string) => void told.push(id)),
    unanswered: vi.fn(async (): Promise<Array<string>> => []),
    changed: vi.fn(async (_schedules: Array<Schedule>) => {}),
  };
  const schedules = new Schedules(options);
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
      const outcome = await schedules.onJob(due(id));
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
  return { schedules, hourly, work, one, told, options };
}

describe("a schedule", () => {
  it("runs when it is told to, tells the agent each time, and keeps its hours", async () => {
    const { schedules, hourly, work, one, told } = setUp();
    const { id } = await hourly();
    for (const minutes of [5, 10]) {
      vi.setSystemTime(NOON + minutes * 60_000);
      expect(await schedules.run(id)).toBe("started");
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
    expect(await schedules.run("other")).toBe("ended");
  });

  it("rests while it is paused, runs then only when it is told to, and goes on at its next hour", async () => {
    const { schedules, hourly, work, one } = setUp();
    const { id } = await hourly("true");
    expect(await schedules.pause(id, true)).toBe(true);
    expect(jobs.has(id)).toBe(false);
    await schedules.onStart();
    expect(jobs.has(id)).toBe(false);
    await schedules.run(id);
    jobs.clear();
    await schedules.onStart();
    await work(id);
    expect(one()).toMatchObject({ isPaused: true, last: { result: "quiet" }, runs: { all: 1 } });
    expect(jobs.has(id)).toBe(false);
    vi.setSystemTime(NOON + 5 * HOUR);
    expect(await schedules.pause(id, false)).toBe(true);
    expect(one()).not.toHaveProperty("isPaused");
    expect(jobs.get(id)).toBe(NOON + 6 * HOUR);
  });

  it("rests while its agent can't act, and comes due again once the agent runs", async () => {
    const { schedules, hourly, work, one, told, options } = setUp(() => ({
      exitCode: 0,
      output: "same news",
      errors: "",
    }));
    let canAct = false;
    const rested = vi.fn(async (_schedule: Schedule) => {});
    const held = new Schedules({ ...options, canAct: async () => canAct, rested });
    const { id } = await hourly("echo same news");
    vi.setSystemTime(NOON + HOUR);
    expect(await held.onJob(due(id))).toBeUndefined();
    jobs.delete(id);
    expect(rested).toHaveBeenCalledOnce();
    expect(rested).toHaveBeenCalledWith(expect.objectContaining({ id, message: "Look" }));
    await new Schedules({ ...options, canAct: async () => false, rested }).onStart();
    expect(await held.onJob(due(id))).toBeUndefined();
    jobs.delete(id);
    expect(rested).toHaveBeenCalledOnce();
    vi.setSystemTime(NOON + 5 * HOUR);
    expect(jobs.has(id)).toBe(false);
    expect(options.machine.start).not.toHaveBeenCalled();
    expect(told).toEqual([]);
    expect(one()).toMatchObject({ nextAt: NOON + HOUR });
    expect(one()).not.toHaveProperty("last");

    await held.resume();
    expect(jobs.get(id)).toBe(NOON + HOUR);
    expect(await held.onJob(due(id))).toBeUndefined();
    jobs.delete(id);
    canAct = true;
    await held.resume();
    await work(id);
    expect(options.machine.start).toHaveBeenCalledOnce();
    expect(told).toHaveLength(1);
    expect(one()).toMatchObject({ nextAt: NOON + 6 * HOUR, runs: { all: 1, woke: 1 } });
    canAct = false;
    vi.setSystemTime(NOON + 6 * HOUR);
    expect(await held.onJob(due(id))).toBeUndefined();
    expect(rested).toHaveBeenCalledTimes(2);
    expect(await schedules.run(id)).toBe("started");
  });

  it("runs when it is told to, also while its agent can't act", async () => {
    const { hourly, told, options } = setUp();
    const held = new Schedules({ ...options, canAct: async () => false });
    const { id } = await hourly();
    vi.setSystemTime(NOON + 10 * 60_000);
    expect(await held.run(id)).toBe("started");
    await held.onJob(due(id));
    expect(told).toHaveLength(1);
  });

  it("doesn't send the list again when nothing in it changed", async () => {
    const { schedules, hourly, options } = setUp();
    const { id } = await hourly();
    options.changed.mockClear();
    vi.setSystemTime(NOON + HOUR / 2);
    expect(await schedules.onJob(due(id))).toEqual({ rescheduleAt: NOON + HOUR });
    expect(await schedules.onJob(due(id))).toEqual({ rescheduleAt: NOON + HOUR });
    expect(options.changed).not.toHaveBeenCalled();
    await schedules.pause(id, true);
    expect(options.changed).toHaveBeenCalledOnce();
  });

  it("is paused once the run that has begun is over", async () => {
    const { schedules, hourly, one } = setUp();
    const { id } = await hourly("true");
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due(id));
    expect(await schedules.run(id)).toBe("running");
    await schedules.pause(id, true);
    expect(jobs.has(id)).toBe(true);
    expect(await schedules.onJob(due(id))).toBeUndefined();
    expect(one()).toMatchObject({ isPaused: true, last: { result: "quiet" } });
  });

  it.each(["pause", "stop", "run"])(
    "honours %s while checking for unanswered wakes",
    async (edit) => {
      const { schedules, hourly, options } = setUp();
      const { id } = await hourly("true");
      vi.setSystemTime(NOON + HOUR);
      options.unanswered.mockImplementationOnce(async () => {
        if (edit === "pause") {
          await schedules.pause(id, true);
        } else if (edit === "stop") {
          await schedules.remove(id);
        } else {
          await schedules.run(id);
        }
        return [];
      });
      await schedules.onJob(due(id));
      expect(options.machine.start).not.toHaveBeenCalled();
      expect(jobs.has(id)).toBe(edit === "run");
    },
  );

  it("stops a script even when its sandbox was still starting at cancellation", async () => {
    const { schedules, hourly, options } = setUp();
    const { id } = await hourly("true");
    vi.setSystemTime(NOON + HOUR);
    let running: string | undefined;
    options.machine.start.mockImplementation(async (attempt) => {
      await schedules.remove(id);
      running = attempt;
    });
    options.machine.kill.mockImplementation(async (attempt) => {
      if (running === attempt) {
        running = undefined;
      }
    });
    await schedules.onJob(due(id));
    expect(options.machine.start).toHaveBeenCalledOnce();
    expect(running).toBeUndefined();
  });

  it("keeps an interrupted receipt from putting an ended schedule back on the list", async () => {
    const { schedules, hourly, options } = setUp();
    const { id } = await hourly();
    vi.setSystemTime(NOON + HOUR);
    let listed: Array<Schedule> | undefined;
    options.changed.mockImplementation(async (rows) => {
      if (rows.length > 0) {
        await schedules.remove(id);
      }
      listed = rows;
    });
    await schedules.onJob(due(id));
    expect(listed).toEqual([]);
  });

  it("replays a failed list update without waking for the next hour early", async () => {
    const { schedules, hourly, one, told, options } = setUp();
    const { id } = await hourly();
    vi.setSystemTime(NOON + HOUR);
    options.changed.mockRejectedValueOnce(new Error("interrupted"));
    await expect(schedules.onJob(due(id))).rejects.toThrow("interrupted");
    options.changed.mockClear();
    const again = new Schedules(options);
    await again.onStart();
    expect(await again.onJob(due(id))).toEqual({ rescheduleAt: NOON + 2 * HOUR });
    expect(told).toHaveLength(1);
    expect(one()?.runs).toEqual({ all: 1, woke: 1 });
    expect(options.changed).toHaveBeenLastCalledWith([one()]);
  });

  it("does not take a previous script's output for a start interrupted before launch", async () => {
    const { schedules, hourly, work, one, options } = setUp();
    const { id } = await hourly("date");
    const { start, look, kill } = options.machine;
    const outputs = new Map<string, ScriptEnd>();
    start.mockImplementationOnce(async (attempt) => {
      outputs.set(attempt, { exitCode: 0, output: "previous hour", errors: "" });
    });
    look.mockImplementation(async (attempt) => outputs.get(attempt) ?? "gone");
    vi.setSystemTime(NOON + HOUR);
    await work(id);
    vi.setSystemTime(NOON + 2 * HOUR);
    await schedules.onJob(due(id));
    const again = new Schedules(options);
    await again.onJob(due(id));
    expect(options.wake).toHaveBeenCalledOnce();
    expect(one()?.runs).toEqual({ all: 1, woke: 1 });
    vi.advanceTimersByTime(60_000);
    await again.onJob(due(id));
    expect(new Set(start.mock.calls.map(([attempt]) => attempt)).size).toBe(3);
    await again.remove(id);
    expect(kill).toHaveBeenCalledWith(start.mock.calls.at(-1)?.[0]);
  });

  it("can still find and cancel a running script from before per-attempt ids", async () => {
    const { hourly, options } = setUp();
    const { id } = await hourly("date");
    vi.setSystemTime(NOON + HOUR);
    options.sql.exec(
      "UPDATE schedules SET schedule = json_set(schedule, '$.startedAt', ?)",
      Date.now(),
    );
    options.machine.look.mockResolvedValue("running");
    const again = new Schedules(options);
    await again.onJob(due(id));
    await again.remove(id);
    expect(options.machine.look).toHaveBeenCalledWith(id);
    expect(options.machine.kill).toHaveBeenCalledWith(id);
  });

  it("keeps a script's news across an interrupted wake, even if the sandbox goes away", async () => {
    const { schedules, hourly, one, options } = setUp(() => ({
      exitCode: 0,
      output: "news",
      errors: "",
    }));
    const { id } = await hourly("echo news");
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due(id));
    options.wake.mockRejectedValueOnce(new Error("interrupted"));
    await expect(schedules.onJob(due(id))).rejects.toThrow("interrupted");
    options.machine.look.mockResolvedValue("gone");
    const again = new Schedules(options);
    await again.onJob(due(id));
    expect(options.wake.mock.calls[1]).toEqual(options.wake.mock.calls[0]);
    expect(one()?.runs).toEqual({ all: 1, woke: 1 });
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

  it("runs a one-off only once, even when brought forward and its list update retried", async () => {
    const { schedules, options } = setUp();
    const { id } = await schedules.add({
      time: { once: NOON + HOUR },
      message: "Look",
      nextAt: NOON + HOUR,
      maxMinutes: 10,
    });
    expect(await schedules.pause(id, true)).toBe(false);
    await schedules.run(id);
    options.changed.mockRejectedValueOnce(new Error("interrupted"));
    await expect(schedules.onJob(due(id))).rejects.toThrow("interrupted");
    options.changed.mockClear();
    expect(await schedules.onJob(due(id))).toBeUndefined();
    expect(options.changed).toHaveBeenCalledWith([]);
    expect(options.wake).toHaveBeenCalledOnce();
  });

  it("publishes startedAt while running, restarts an overdue run on run(), and clears startedAt when done", async () => {
    const { schedules, hourly, one, options } = setUp();
    const { id } = await hourly("sleep 999");
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due(id));
    expect(one()?.startedAt).toBe(NOON + HOUR);
    expect(await schedules.run(id)).toBe("running");

    // Once overdue, plain run() resets the hung attempt and kills the old script.
    const stuckAt = NOON + 2 * HOUR;
    vi.setSystemTime(stuckAt);
    expect(await schedules.run(id)).toBe("restarted");
    expect(options.machine.kill).toHaveBeenCalledOnce();
    expect(one()?.startedAt).toBeUndefined();
    expect(one()?.nextAt).toBe(stuckAt);
    expect(jobs.get(id)).toBe(stuckAt);

    // Run fresh attempt to completion.
    await schedules.onJob(due(id));
    expect(one()?.startedAt).toBe(stuckAt);
    await schedules.onJob(due(id));
    expect(one()?.startedAt).toBeUndefined();
    expect(one()?.runs).toEqual({ all: 1, woke: 0 });
  });

  it("kills and fails a script that keeps reporting running past its time limit", async () => {
    const { schedules, hourly, one, options } = setUp();
    const { id } = await hourly("sleep 999");
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due(id));
    options.machine.look.mockResolvedValue("running");

    vi.setSystemTime(NOON + HOUR + 10 * 60_000);
    expect(await schedules.onJob(due(id))).toEqual({
      rescheduleAt: NOON + HOUR + 10 * 60_000 + 30_000,
    });
    expect(options.machine.kill).not.toHaveBeenCalled();

    vi.setSystemTime(NOON + HOUR + 16 * 60_000);
    expect(await schedules.onJob(due(id))).toEqual({ rescheduleAt: NOON + 2 * HOUR });
    expect(options.machine.kill).toHaveBeenCalledOnce();
    expect(options.wake).toHaveBeenCalledOnce();
    expect(one()?.startedAt).toBeUndefined();
    expect(one()?.last).toMatchObject({
      result: "failed",
      why: "The script stayed running past its time limit.",
    });
  });

  it("caps hung job exhaustion and repeated job errors so the agent is woken instead of looping forever", async () => {
    const { schedules, hourly, one, options } = setUp();
    const { id } = await hourly("poll.sh");
    vi.setSystemTime(NOON + HOUR);
    await schedules.onJob(due(id));
    expect(one()?.startedAt).toBe(NOON + HOUR);

    const exhausted = new Error("Job started 3 attempts that never reported back");
    exhausted.name = "JobAttemptsExhaustedError";
    const outcome = await schedules.onJobError(due(id), exhausted);
    expect(outcome).toEqual({ rescheduleAt: NOON + 2 * HOUR });
    expect(options.wake).toHaveBeenCalledOnce();
    expect(one()?.startedAt).toBeUndefined();
    expect(one()?.last).toMatchObject({ result: "failed" });
    expect(one()?.nextAt).toBe(NOON + 2 * HOUR);

    // Regular job errors also exhaust after 3 lost attempts.
    vi.setSystemTime(NOON + 2 * HOUR);
    await schedules.onJob(due(id));
    expect(await schedules.onJobError(due(id), new Error("boom 1"))).toEqual({
      rescheduleAt: NOON + 2 * HOUR + 60_000,
    });
    expect(one()?.startedAt).toBeUndefined();
    expect(await schedules.onJobError(due(id), new Error("boom 2"))).toEqual({
      rescheduleAt: NOON + 2 * HOUR + 60_000,
    });
    expect(await schedules.onJobError(due(id), new Error("boom 3"))).toEqual({
      rescheduleAt: NOON + 3 * HOUR,
    });
    expect(one()?.nextAt).toBe(NOON + 3 * HOUR);

    // A deleted schedule is not rescheduled by onJobError.
    await schedules.remove(id);
    expect(await schedules.onJobError(due(id), new Error("gone"))).toBeUndefined();
  });
});

/** Runs what is due until nothing is, as the platform would. */
const run = async (schedules: Schedules) => {
  for (let at = jobs.get("one"); at !== undefined; at = jobs.get("one")) {
    vi.setSystemTime(Math.max(at, Date.now()));
    const outcome = await schedules
      .onJob(due("one"))
      .catch((error: unknown) => schedules.onJobError(due("one"), error));
    if (typeof outcome === "object" && "rescheduleAt" in outcome) {
      jobs.set("one", outcome.rescheduleAt);
    } else {
      jobs.delete("one");
    }
  }
};

describe("a command in the background", () => {
  type Probe =
    | { running: true; output: string }
    | { running: false; exitCode: number; output: string; durationMs: number }
    | "gone";
  const asked = { id: "one", command: "npm test", seconds: 600, doing: "Running the tests" };

  function background(...seen: Array<Probe | Error>) {
    const { options } = setUp();
    const cancelled = new Array<string>();
    const commands = {
      probe: vi.fn(async (_id: string): Promise<Probe> => {
        const next = seen.length > 1 ? seen.shift() : seen[0];
        if (next === undefined || next instanceof Error) {
          throw next ?? new Error("nothing to see");
        }
        return next;
      }),
      forget: vi.fn(async (_id: string) => {}),
      cancelled: (text: string) => void cancelled.push(text),
    };
    const open = () => new Schedules({ ...options, commands });
    const texts = () => options.wake.mock.calls.map(([, text]) => text);
    return { open, texts, cancelled, commands, options };
  }

  it("starts at once, waits until its limit at the latest, and wakes once, also when it prints nothing", async () => {
    const { open, texts, options, commands } = background(
      { running: true, output: "" },
      { running: false, exitCode: 0, output: "", durationMs: 61_000 },
    );
    const schedules = open();
    await schedules.command(asked);
    expect(jobs.get("one")).toBe(NOON);
    expect(schedules.list()).toEqual([
      expect.objectContaining({ time: { once: NOON + 600_000 }, isCommand: true }),
    ]);
    expect(schedules.list()[0]).not.toHaveProperty("script");
    await run(schedules);
    expect(texts()).toEqual([
      expect.stringContaining('"Running the tests" ended after 61 s with exit code 0.'),
    ]);
    expect(options.machine.start).toHaveBeenCalledWith(expect.any(String), "npm test", 600, true);
    expect(commands.forget).toHaveBeenCalledOnce();
    expect(schedules.list()).toEqual([]);
    await schedules.command(asked);
    await run(schedules);
    expect(options.machine.start).toHaveBeenCalledOnce();
    expect(texts()).toHaveLength(1);
  });

  it("tells of a lost machine with the output kept until then, and starts nothing again, also after a restart", async () => {
    const { open, texts, options } = background(
      { running: true, output: "step 3" },
      new Error("503"),
      "gone",
    );
    const first = open();
    await first.command(asked);
    const outcome = await first.onJob(due("one"));
    expect(outcome).toHaveProperty("rescheduleAt");
    await first.onJob(due("one"));
    const again = open();
    await again.onStart();
    await run(again);
    expect(options.machine.start).toHaveBeenCalledOnce();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toMatch(
      /was lost after \d+ s: it or its machine was killed\.[^]*not started again[^]*step 3/,
    );
  });

  it.each([
    [
      "runs all the same",
      { running: false, exitCode: 3, output: "x", durationMs: 1 },
      "exit code 3",
    ],
    ["never ran", "gone", "was lost after 0 s: no machine"],
  ] satisfies Array<[string, Probe, string]>)(
    "looks for a command whose start failed: it %s",
    async (_what, seen, said) => {
      const { open, texts, options } = background(seen);
      options.machine.start.mockRejectedValue(new Error("no machine"));
      const schedules = open();
      await schedules.command(asked);
      await run(schedules);
      expect(options.machine.start).toHaveBeenCalledOnce();
      expect(texts()).toEqual([expect.stringContaining(said)]);
    },
  );

  it("says when its time was up, also when it can't be reached any more", async () => {
    const ended = background({ running: false, exitCode: 124, output: "…", durationMs: 600_020 });
    const schedules = ended.open();
    await schedules.command(asked);
    await run(schedules);
    expect(ended.texts()).toEqual([expect.stringContaining("at its time limit")]);
    const silent = background(new Error("unreachable"));
    const others = silent.open();
    await others.command(asked);
    await run(others);
    expect(silent.texts()).toEqual([expect.stringContaining("unreachable")]);
  });

  it("is cancelled with its agent: killed, noted once, and no wake", async () => {
    const { open, texts, cancelled, options } = background({ running: true, output: "" });
    const schedules = open();
    await schedules.command(asked);
    await schedules.onJob(due("one"));
    await schedules.remove();
    await run(schedules);
    expect(options.machine.kill).toHaveBeenCalledOnce();
    expect(cancelled).toHaveLength(1);
    expect(texts()).toEqual([]);
  });

  it("tells again after a delivery that failed, under the same id", async () => {
    const { open, options } = background({
      running: false,
      exitCode: 0,
      output: "ok",
      durationMs: 5,
    });
    options.wake.mockRejectedValueOnce(new Error("restarted"));
    const schedules = open();
    await schedules.command(asked);
    await run(schedules);
    expect(options.wake.mock.calls.map(([id]) => id)).toEqual(["bash:one", "bash:one"]);
    expect(options.machine.start).toHaveBeenCalledOnce();
  });
});
