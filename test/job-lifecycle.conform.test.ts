import type { Observation } from "everystate";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFER_EXIT,
  INITIAL_JOB_LIFECYCLE,
  isWaitingForRetry,
  jobNextRunAt,
  nextJobAlarm,
  readJobLifecycle,
  transitionJobLifecycle,
  writeJobLifecycle,
} from "../src/job-lifecycle.ts";
import type { JobLifecycle, JobOutcome } from "../src/job-lifecycle.ts";
import { parseJobSpec } from "../src/job-spec.ts";
import { assertConforms } from "./conform.ts";
import { fc } from "./property.ts";

const SPEC = parseJobSpec("nightly", {
  command: "echo hi",
  enabled: true,
  schedule: { everyMinutes: 60 },
  size: { vcpu: 1, memoryMib: 1024, diskMb: 2000 },
  maxMinutes: 10,
  maxHoursPerMonth: 5,
  allowedDomains: [],
});

const DISABLED_SPEC = { ...SPEC, enabled: false };

function memoryKv(initial: Iterable<readonly [string, unknown]> = []) {
  const data = new Map<string, unknown>(initial);
  const raw = {
    get: (key: string) => structuredClone(data.get(key)),
    put: (key: string, value: unknown) => {
      data.set(key, structuredClone(value));
    },
    delete: (key: string) => data.delete(key),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Test-only in-memory SyncKvStorage double.
  const kv = raw as Pick<SyncKvStorage, "get" | "put" | "delete">;
  return { data, ...kv };
}

function project(state: JobLifecycle, containerRunning: boolean, now: number) {
  const enabled = state.kind === "configured" && state.spec.enabled;
  const schedule = state.kind === "configured" ? state.schedule.kind : "none";
  const run = state.kind === "unconfigured" ? "idle" : state.run.kind;
  const closeOutcome =
    state.kind !== "unconfigured" && state.run.kind === "closing"
      ? state.run.outcome === "timed out"
        ? "timed_out"
        : state.run.outcome
      : "none";
  const alarmArmed = nextJobAlarm(state, now, 15_000) !== undefined;
  return {
    kind: state.kind,
    enabled,
    schedule,
    run,
    closeOutcome,
    containerRunning,
    alarmArmed,
  };
}

describe("JobLifecycle state machine", () => {
  it("preserves deferred outcome even if configure disables and re-enables during closing", () => {
    let state = transitionJobLifecycle(INITIAL_JOB_LIFECYCLE, {
      kind: "configure",
      owner: "ada",
      spec: SPEC,
      nextRunAt: 10_000,
    });
    state = transitionJobLifecycle(state, { kind: "beginRun", id: "r1", spec: SPEC, now: 1000 });
    state = transitionJobLifecycle(state, {
      kind: "deferRun",
      id: "r1",
      retryAt: 50_000,
      now: 2000,
    });
    expect(isWaitingForRetry(state)).toBe(true);
    expect(jobNextRunAt(state)).toBe(50_000);

    // Disable and re-enable while the deferred run is still tearing down its container.
    state = transitionJobLifecycle(state, { kind: "configure", owner: "ada", spec: DISABLED_SPEC });
    state = transitionJobLifecycle(state, {
      kind: "configure",
      owner: "ada",
      spec: SPEC,
      nextRunAt: 60_000,
    });
    expect(isWaitingForRetry(state)).toBe(false);

    // Closing still records "deferred" with exit code 79 rather than misclassifying as "stopped".
    state = transitionJobLifecycle(state, {
      kind: "beginClose",
      id: "r1",
      outcome: "deferred",
      exitCode: DEFER_EXIT,
      tail: "",
      at: 2500,
    });
    expect(state.kind).toBe("configured");
    if (state.kind === "configured" && state.run.kind === "closing") {
      expect(state.run.outcome).toBe("deferred");
      expect(state.run.exitCode).toBe(DEFER_EXIT);
    } else {
      throw new Error("expected closing run");
    }
  });

  it("explicitly cancels deferral and marks run stopping on requestStop", () => {
    let state = transitionJobLifecycle(INITIAL_JOB_LIFECYCLE, {
      kind: "configure",
      owner: "ada",
      spec: SPEC,
      nextRunAt: 10_000,
    });
    state = transitionJobLifecycle(state, { kind: "beginRun", id: "r1", spec: SPEC, now: 1000 });
    state = transitionJobLifecycle(state, {
      kind: "deferRun",
      id: "r1",
      retryAt: 50_000,
      now: 2000,
    });
    state = transitionJobLifecycle(state, { kind: "requestStop", now: 2100, nextRunAt: 70_000 });
    expect(isWaitingForRetry(state)).toBe(false);
    expect(jobNextRunAt(state)).toBe(70_000);
    state = transitionJobLifecycle(state, {
      kind: "beginClose",
      id: "r1",
      outcome: "deferred",
      exitCode: DEFER_EXIT,
      tail: "",
      at: 2200,
    });
    if (state.kind === "configured" && state.run.kind === "closing") {
      expect(state.run.outcome).toBe("stopped");
      expect(state.run.exitCode).toBeUndefined();
    } else {
      throw new Error("expected closing run");
    }
  });

  it("lazily migrates legacy 7-key KV storage and removes legacy keys on write", () => {
    const kv = memoryKv([
      ["owner", "ada"],
      ["spec", SPEC],
      ["nextRunAt", 90_000],
      ["retryAt", 90_000],
      ["active", { id: "r1", startedAt: 1000, spec: SPEC, stoppedAt: 2000 }],
      ["stopped", { id: "r1", reason: "oom" }],
    ]);
    const migrated = readJobLifecycle(kv);
    expect(migrated).toEqual({
      kind: "configured",
      owner: "ada",
      spec: SPEC,
      schedule: { kind: "deferred", retryAt: 90_000 },
      run: {
        kind: "deferring",
        id: "r1",
        startedAt: 1000,
        spec: SPEC,
        deferredAt: 2000,
        containerStopped: "oom",
      },
    });
    writeJobLifecycle(kv, migrated);
    expect([...kv.data.keys()]).toEqual(["job"]);
    expect(readJobLifecycle(kv)).toEqual(migrated);
  });

  it("conforms to JobLifecycle across generated interleavings", async () => {
    const stepArb = fc.constantFrom(
      "configure_on",
      "configure_off",
      "begin_run",
      "advance_begin",
      "defer",
      "stop",
      "close_done",
      "close_failed",
      "close_timeout",
      "close_lost",
      "destroy",
      "finish_no_retry",
      "finish_retry_lost",
      "begin_delete",
      "complete_delete",
    );

    await fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 30 }), (steps) => {
        let state: JobLifecycle = INITIAL_JOB_LIFECYCLE;
        let containerRunning = false;
        let now = 10_000;
        let runSeq = 0;
        const trace: Array<Observation> = [];

        const record = (action: string, params?: Array<unknown>) => {
          trace.push({
            action,
            ...(params !== undefined && params.length > 0 && { params }),
            state: project(state, containerRunning, now),
          });
        };

        for (const step of steps) {
          now += 1000;
          if (step === "configure_on" || step === "configure_off") {
            if (state.kind === "deleting") {
              continue;
            }
            const nextEnabled = step === "configure_on";
            state = transitionJobLifecycle(state, {
              kind: "configure",
              owner: "ada",
              spec: nextEnabled ? SPEC : DISABLED_SPEC,
              ...(nextEnabled && { nextRunAt: now + 60_000 }),
            });
            record("Configure", [nextEnabled]);
          } else if (step === "begin_run") {
            if (state.kind !== "configured" || state.run.kind !== "idle") {
              continue;
            }
            const id = `r${++runSeq}`;
            state = transitionJobLifecycle(state, { kind: "beginRun", id, spec: state.spec, now });
            containerRunning = true;
            record("BeginRun");
          } else if (step === "advance_begin") {
            if (
              state.kind !== "configured" ||
              !state.spec.enabled ||
              state.schedule.kind === "disabled" ||
              state.run.kind !== "idle"
            ) {
              continue;
            }
            const id = `r${++runSeq}`;
            const currentSpec = state.spec;
            state = transitionJobLifecycle(state, {
              kind: "advanceSchedule",
              nextRunAt: now + 60_000,
            });
            state = transitionJobLifecycle(state, {
              kind: "beginRun",
              id,
              spec: currentSpec,
              now,
            });
            containerRunning = true;
            record("AdvanceAndBeginRun");
          } else if (step === "defer") {
            if (
              state.kind !== "configured" ||
              !state.spec.enabled ||
              state.run.kind !== "running"
            ) {
              continue;
            }
            state = transitionJobLifecycle(state, {
              kind: "deferRun",
              id: state.run.id,
              retryAt: now + 120_000,
              now,
            });
            record("DeferRun");
          } else if (step === "stop") {
            if (state.kind === "unconfigured") {
              continue;
            }
            const canStop =
              state.run.kind !== "idle" ||
              (state.kind === "configured" && state.schedule.kind === "deferred");
            if (!canStop) {
              continue;
            }
            state = transitionJobLifecycle(state, {
              kind: "requestStop",
              now,
              ...(state.kind === "configured" && state.spec.enabled && { nextRunAt: now + 60_000 }),
            });
            record("RequestStop");
          } else if (
            step === "close_done" ||
            step === "close_failed" ||
            step === "close_timeout" ||
            step === "close_lost"
          ) {
            if (
              state.kind === "unconfigured" ||
              state.run.kind === "idle" ||
              state.run.kind === "closing"
            ) {
              continue;
            }
            const outcome: JobOutcome =
              step === "close_done"
                ? "done"
                : step === "close_failed"
                  ? "failed"
                  : step === "close_timeout"
                    ? "timed out"
                    : "lost";
            const specOutcome = outcome === "timed out" ? "timed_out" : outcome;
            state = transitionJobLifecycle(state, {
              kind: "beginClose",
              id: state.run.id,
              outcome,
              tail: "",
              at: now,
            });
            record("BeginClose", [specOutcome]);
          } else if (step === "destroy") {
            if (
              state.kind === "unconfigured" ||
              state.run.kind !== "closing" ||
              !containerRunning
            ) {
              continue;
            }
            containerRunning = false;
            record("DestroyContainer");
          } else if (step === "finish_no_retry" || step === "finish_retry_lost") {
            if (state.kind === "unconfigured" || state.run.kind !== "closing" || containerRunning) {
              continue;
            }
            const retryLost = step === "finish_retry_lost";
            const shouldRetry =
              retryLost &&
              state.kind === "configured" &&
              state.spec.enabled &&
              state.run.outcome === "lost";
            state = transitionJobLifecycle(state, {
              kind: "finishRun",
              id: state.run.id,
              ...(shouldRetry && { retryLostAt: now + 300_000 }),
            });
            record("FinishRun", [retryLost]);
          } else if (step === "begin_delete") {
            if (state.kind !== "configured") {
              continue;
            }
            state = transitionJobLifecycle(state, { kind: "beginDelete" });
            record("BeginDelete");
          } else if (step === "complete_delete") {
            if (state.kind !== "deleting" || state.run.kind !== "idle" || containerRunning) {
              continue;
            }
            state = transitionJobLifecycle(state, { kind: "completeDelete" });
            record("CompleteDelete");
          }
        }

        if (trace.length > 0) {
          assertConforms("JobLifecycle", trace);
        }
      }),
      { numRuns: 80 },
    );
  });
});
