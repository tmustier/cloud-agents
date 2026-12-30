import type { LifecycleJobContext } from "agents/lifecycle";
import type { Observation } from "everystate";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Schedule, ScriptEnd } from "../src/schedule.ts";
import { Schedules } from "../src/schedules.ts";
import { assertConforms } from "./conform.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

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
  vi.restoreAllMocks();
});

const due = (id: string): LifecycleJobContext => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the id counts here.
  job: { id } as LifecycleJobContext["job"],
  attempt: 1,
});

type StoredSchedule = {
  isPaused?: boolean;
  requested?: true | { id: string; resumeAt: number };
  startedAt?: number;
  scriptId?: string;
  lost?: number;
  isFailing?: boolean;
  delivery?: { end?: ScriptEnd };
};

function setupSchedule(repeating: boolean, script?: string) {
  const sql = nodeSql();
  const runningScripts = new Set<string>();
  const wakes = new Set<string>();
  let startBehavior: "ok" | "fail" | "remove_mid_start" = "ok";
  let lookBehavior: ScriptEnd | "running" | "gone" = { exitCode: 0, output: "", errors: "" };
  let wakeFails = false;
  let unansweredList: Array<string> = [];
  let currentId = "";

  const options = {
    sql,
    machine: {
      start: vi.fn(async (attempt: string) => {
        if (startBehavior === "fail") {
          throw new Error("sandbox failed to start");
        }
        if (startBehavior === "remove_mid_start") {
          await schedules.remove(currentId);
          observe("Remove", [], { phase: "starting" });
        }
        runningScripts.add(attempt);
      }),
      look: vi.fn(async (attempt: string): Promise<ScriptEnd | "running" | "gone"> => {
        if (!runningScripts.has(attempt)) {
          return "gone";
        }
        if (lookBehavior !== "running") {
          runningScripts.delete(attempt);
        }
        return lookBehavior;
      }),
      kill: vi.fn(async (attempt: string) => {
        runningScripts.delete(attempt);
      }),
      rest: vi.fn(async () => {}),
    },
    wake: vi.fn(async (id: string) => {
      if (wakeFails) {
        throw new Error("wake failed");
      }
      wakes.add(id);
    }),
    unanswered: vi.fn(async () => unansweredList),
    changed: vi.fn(async (_rows: Array<Schedule>) => {}),
  };

  let schedules = new Schedules(options);
  const trace: Array<Observation> = [];

  const readRow = (): StoredSchedule | undefined => {
    const [row] = sql
      .exec<{ schedule: string }>("SELECT schedule FROM schedules WHERE id = ?", currentId)
      .toArray();
    if (row === undefined) {
      return undefined;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Schedules writes only StoredSchedule JSON.
    return JSON.parse(row.schedule) as StoredSchedule;
  };

  const observe = (
    action: string,
    params?: Array<unknown>,
    overrides?: { phase?: "idle" | "starting" | "running" | "retry_lost" | "delivering" },
  ) => {
    const row = readRow();
    const exists = row !== undefined;
    const phase =
      overrides?.phase ??
      (!exists
        ? "idle"
        : row.delivery !== undefined
          ? "delivering"
          : row.startedAt !== undefined
            ? "running"
            : (row.lost ?? 0) > 0
              ? "retry_lost"
              : "idle");
    trace.push({
      action,
      ...(params !== undefined && params.length > 0 && { params }),
      state: {
        repeating,
        exists,
        paused: row?.isPaused === true,
        phase,
        requested: row?.requested !== undefined,
        lost: row?.lost ?? 0,
        isFailing: row?.isFailing === true,
        jobScheduled: jobs.has(currentId),
        scriptRunning: runningScripts.size > 0,
      },
    });
  };

  const applyOutcome = (
    outcome: Awaited<ReturnType<Schedules["onJob"]>>,
    jobBefore: number | undefined,
  ) => {
    if (jobs.get(currentId) !== jobBefore) {
      return;
    }
    if (typeof outcome === "object" && outcome !== null && "rescheduleAt" in outcome) {
      jobs.set(currentId, outcome.rescheduleAt);
    } else {
      jobs.delete(currentId);
    }
  };

  const init = async () => {
    const added = await schedules.add({
      time: repeating ? { everyMinutes: 60, offsetMinutes: 0 } : { once: NOON + HOUR },
      message: "Check",
      nextAt: NOON + HOUR,
      maxMinutes: 10,
      ...(script !== undefined && { script }),
    });
    currentId = added.id;
    return added.id;
  };

  const restart = () => {
    schedules = new Schedules(options);
  };

  return {
    get schedules() {
      return schedules;
    },
    get id() {
      return currentId;
    },
    init,
    restart,
    readRow,
    observe,
    applyOutcome,
    trace,
    wakes,
    runningScripts,
    setStartBehavior: (next: typeof startBehavior) => {
      startBehavior = next;
    },
    setLookBehavior: (next: typeof lookBehavior) => {
      lookBehavior = next;
    },
    setWakeFails: (next: boolean) => {
      wakeFails = next;
    },
    setUnanswered: (next: Array<string>) => {
      unansweredList = next;
    },
  };
}

it("conforms to ScheduleLifecycle across remove-during-start, lost retries, failing suppression and crash recovery", async () => {
  {
    const s = setupSchedule(true, "check.sh");
    const id = await s.init();
    vi.setSystemTime(NOON + HOUR);
    s.setStartBehavior("remove_mid_start");
    const before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    const outcome = await s.schedules.onJob(due(id));
    s.applyOutcome(outcome, before);
    s.observe("StartSucceeded");
    expect(s.runningScripts.size).toBe(0);
    assertConforms("ScheduleLifecycle", s.trace);
  }

  {
    const s = setupSchedule(true, "check.sh");
    const id = await s.init();
    vi.setSystemTime(NOON + HOUR);
    let before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartSucceeded");
    s.setLookBehavior("gone");
    before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("LookGone");
    vi.setSystemTime(jobs.get(id) ?? Date.now());
    s.setStartBehavior("fail");
    before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartFailed");
    vi.setSystemTime(jobs.get(id) ?? Date.now());
    s.setWakeFails(true);
    s.observe("BeginStart", [], { phase: "starting" });
    await expect(s.schedules.onJob(due(id))).rejects.toThrow("wake failed");
    s.observe("StartFailed", [], { phase: "delivering" });
    s.observe("DeliverWake", [false]);
    jobs.clear();
    s.observe("DropJob");
    s.restart();
    await s.schedules.onStart();
    s.observe("OnStart");
    s.setWakeFails(false);
    before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("DeliverWake", [true]);
    expect(s.wakes.size).toBe(1);
    vi.setSystemTime(jobs.get(id) ?? Date.now());
    s.setStartBehavior("ok");
    before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartSucceeded");
    s.setLookBehavior({ exitCode: 1, output: "", errors: "still broken" });
    before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("LookFinished", ["failed"]);
    expect(s.wakes.size).toBe(1);
    vi.setSystemTime(jobs.get(id) ?? Date.now());
    before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartSucceeded");
    s.setLookBehavior({ exitCode: 0, output: "", errors: "" });
    before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("LookFinished", ["quiet"]);
    assertConforms("ScheduleLifecycle", s.trace);
  }

  {
    const s = setupSchedule(true);
    const id = await s.init();
    expect(await s.schedules.pause(id, true)).toBe(true);
    s.observe("Pause", [true]);
    expect(await s.schedules.run(id)).toBe("started");
    s.observe("ManualRun");
    s.setUnanswered([`schedule:${id}:prev`]);
    let before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("BeginSkip");
    expect(jobs.has(id)).toBe(false);
    s.setUnanswered([]);
    expect(await s.schedules.run(id)).toBe("started");
    s.observe("ManualRun");
    before = jobs.get(id);
    s.observe("BeginWake", [], { phase: "delivering" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("DeliverWake", [true]);
    expect(jobs.has(id)).toBe(false);
    assertConforms("ScheduleLifecycle", s.trace);
  }

  {
    const s = setupSchedule(true, "check.sh");
    const id = await s.init();
    vi.setSystemTime(NOON + HOUR);
    let before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartSucceeded");
    vi.setSystemTime(NOON + 2 * HOUR);
    expect(await s.schedules.run(id)).toBe("restarted");
    s.observe("Restart");
    before = jobs.get(id);
    s.observe("BeginStart", [], { phase: "starting" });
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("StartSucceeded");
    const exhausted = new Error("Job exhausted");
    exhausted.name = "JobAttemptsExhaustedError";
    s.setWakeFails(true);
    await expect(s.schedules.onJobError(due(id), exhausted)).rejects.toThrow("wake failed");
    s.runningScripts.clear();
    s.observe("JobExhausted", [], { phase: "delivering" });
    s.observe("DeliverWake", [false]);
    s.setWakeFails(false);
    before = jobs.get(id);
    s.applyOutcome(await s.schedules.onJob(due(id)), before);
    s.observe("DeliverWake", [true]);
    assertConforms("ScheduleLifecycle", s.trace);
  }
});

const stepArb = fc.constantFrom(
  "pause",
  "resume",
  "manual",
  "skip",
  "tick_quiet",
  "tick_woke",
  "tick_failed",
  "tick_running",
  "tick_gone",
  "wake_fail",
  "drop_job",
  "remove",
);

it("follows ScheduleLifecycle across generated pause, manual run, fault and restart interleavings", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(stepArb, { minLength: 1, maxLength: 18 }),
      async (repeating, steps) => {
        const s = setupSchedule(repeating, "check.sh");
        const id = await s.init();
        for (const step of steps) {
          const row = s.readRow();
          if (row === undefined) {
            break;
          }
          const inProgress =
            row.requested !== undefined ||
            row.startedAt !== undefined ||
            row.lost !== undefined ||
            row.delivery !== undefined;
          if (step === "pause" || step === "resume") {
            if (!repeating) {
              continue;
            }
            const on = step === "pause";
            expect(await s.schedules.pause(id, on)).toBe(true);
            s.observe("Pause", [on]);
          } else if (step === "manual") {
            const result = await s.schedules.run(id);
            if (result === "started") {
              expect(inProgress).toBe(false);
              s.observe("ManualRun");
            } else if (result === "restarted") {
              expect(inProgress).toBe(true);
              s.observe("Restart");
            } else {
              expect(result).toBe("running");
              expect(inProgress).toBe(true);
            }
          } else if (step === "remove") {
            await s.schedules.remove(id);
            s.observe("Remove");
            break;
          } else if (step === "drop_job") {
            if (!jobs.has(id)) {
              continue;
            }
            jobs.clear();
            s.observe("DropJob");
            s.restart();
            await s.schedules.onStart();
            if (jobs.has(id)) {
              s.observe("OnStart");
            }
          } else if (step === "skip") {
            if (
              !jobs.has(id) ||
              row.startedAt !== undefined ||
              row.lost !== undefined ||
              row.delivery !== undefined
            ) {
              continue;
            }
            vi.setSystemTime(Math.max(Date.now(), jobs.get(id) ?? Date.now()));
            s.setUnanswered([`schedule:${id}:old`]);
            const before = jobs.get(id);
            s.applyOutcome(await s.schedules.onJob(due(id)), before);
            s.setUnanswered([]);
            s.observe("BeginSkip");
          } else {
            if (!jobs.has(id)) {
              continue;
            }
            vi.setSystemTime(Math.max(Date.now(), jobs.get(id) ?? Date.now()));
            const before = jobs.get(id);
            if (row.delivery !== undefined) {
              const fail = step === "wake_fail";
              s.setWakeFails(fail);
              if (fail) {
                await expect(s.schedules.onJob(due(id))).rejects.toThrow("wake failed");
                s.observe("DeliverWake", [false]);
              } else {
                s.applyOutcome(await s.schedules.onJob(due(id)), before);
                s.observe("DeliverWake", [true]);
              }
              s.setWakeFails(false);
            } else if (row.startedAt === undefined) {
              const failStart = step === "tick_gone";
              s.setStartBehavior(failStart ? "fail" : "ok");
              const hadFailing = row.isFailing === true;
              const willDeliverFailure = failStart && (row.lost ?? 0) === 2 && !hadFailing;
              s.observe("BeginStart", [], { phase: "starting" });
              if (willDeliverFailure) {
                s.setWakeFails(true);
                await expect(s.schedules.onJob(due(id))).rejects.toThrow("wake failed");
                s.observe("StartFailed", [], { phase: "delivering" });
                s.observe("DeliverWake", [false]);
                s.setWakeFails(false);
              } else {
                s.applyOutcome(await s.schedules.onJob(due(id)), before);
                s.observe(failStart ? "StartFailed" : "StartSucceeded");
              }
              s.setStartBehavior("ok");
            } else {
              if (step === "tick_running") {
                s.setLookBehavior("running");
                s.applyOutcome(await s.schedules.onJob(due(id)), before);
                s.observe("LookRunning");
              } else if (step === "tick_gone") {
                s.setLookBehavior("gone");
                const willDeliverFailure = (row.lost ?? 0) === 2 && row.isFailing !== true;
                if (willDeliverFailure) {
                  s.setWakeFails(true);
                  await expect(s.schedules.onJob(due(id))).rejects.toThrow("wake failed");
                  s.observe("LookGone", [], { phase: "delivering" });
                  s.observe("DeliverWake", [false]);
                  s.setWakeFails(false);
                } else {
                  s.applyOutcome(await s.schedules.onJob(due(id)), before);
                  s.observe("LookGone");
                }
              } else {
                const outcomeKind =
                  step === "tick_woke" ? "woke" : step === "tick_failed" ? "failed" : "quiet";
                s.setLookBehavior(
                  outcomeKind === "woke"
                    ? { exitCode: 0, output: "news", errors: "" }
                    : outcomeKind === "failed"
                      ? { exitCode: 1, output: "", errors: "err" }
                      : { exitCode: 0, output: "", errors: "" },
                );
                const isNews =
                  outcomeKind === "woke" || (outcomeKind === "failed" && row.isFailing !== true);
                if (isNews) {
                  s.setWakeFails(true);
                  await expect(s.schedules.onJob(due(id))).rejects.toThrow("wake failed");
                  s.observe("LookFinished", [outcomeKind], { phase: "delivering" });
                  s.observe("DeliverWake", [false]);
                  s.setWakeFails(false);
                } else {
                  s.applyOutcome(await s.schedules.onJob(due(id)), before);
                  s.observe("LookFinished", [outcomeKind]);
                }
              }
            }
          }
        }
        if (s.trace.length > 0) {
          assertConforms("ScheduleLifecycle", s.trace);
        }
        jobs.clear();
      },
    ),
    { numRuns: 40 },
  );
});
