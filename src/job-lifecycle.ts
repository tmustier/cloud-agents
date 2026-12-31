import type { JobSpec } from "./job-spec.ts";
import { pollDelay } from "./job-poll.ts";

export type JobOutcome =
  | "done"
  | "failed"
  | "timed out"
  | "stopped"
  | "lost"
  | "over budget"
  | "deferred";

export const DEFER_EXIT = 79;

export type JobSchedule =
  | { readonly kind: "disabled" }
  | { readonly kind: "scheduled"; readonly nextRunAt: number }
  | { readonly kind: "deferred"; readonly retryAt: number };

export type JobRunBase = {
  readonly id: string;
  readonly startedAt: number;
  readonly spec: JobSpec;
  readonly emptyAt?: number;
};

export type JobRunPhase =
  | { readonly kind: "idle" }
  | (JobRunBase & { readonly kind: "running"; readonly containerStopped?: string })
  | (JobRunBase & {
      readonly kind: "stopping";
      readonly stoppedAt: number;
      readonly containerStopped?: string;
    })
  | (JobRunBase & {
      readonly kind: "deferring";
      readonly deferredAt: number;
      readonly containerStopped?: string;
    })
  | (JobRunBase & {
      readonly kind: "closing";
      readonly at: number;
      readonly outcome: JobOutcome;
      readonly exitCode?: number;
      readonly tail: string;
    });

export type ActiveJobRun = Exclude<JobRunPhase, { readonly kind: "idle" }>;

export type JobLifecycle =
  | { readonly kind: "unconfigured" }
  | {
      readonly kind: "configured";
      readonly owner: string;
      readonly spec: JobSpec;
      readonly schedule: JobSchedule;
      readonly run: JobRunPhase;
    }
  | {
      readonly kind: "deleting";
      readonly owner: string;
      readonly spec: JobSpec;
      readonly run: JobRunPhase;
    };

export const INITIAL_JOB_LIFECYCLE: JobLifecycle = { kind: "unconfigured" };

export type JobLifecycleEvent =
  | {
      readonly kind: "configure";
      readonly owner: string;
      readonly spec: JobSpec;
      readonly nextRunAt?: number;
    }
  | { readonly kind: "advanceSchedule"; readonly nextRunAt: number }
  | { readonly kind: "beginRun"; readonly id: string; readonly spec: JobSpec; readonly now: number }
  | { readonly kind: "markDiskReady"; readonly id: string; readonly emptyAt: number }
  | { readonly kind: "containerStopped"; readonly id: string; readonly reason: string }
  | {
      readonly kind: "deferRun";
      readonly id: string;
      readonly retryAt: number;
      readonly now: number;
    }
  | { readonly kind: "requestStop"; readonly now: number; readonly nextRunAt?: number }
  | {
      readonly kind: "beginClose";
      readonly id: string;
      readonly outcome: JobOutcome;
      readonly exitCode?: number;
      readonly tail: string;
      readonly at: number;
    }
  | { readonly kind: "finishRun"; readonly id: string; readonly retryLostAt?: number }
  | { readonly kind: "beginDelete" }
  | { readonly kind: "completeDelete" };

function baseOf(run: ActiveJobRun): JobRunBase {
  return {
    id: run.id,
    startedAt: run.startedAt,
    spec: run.spec,
    ...(run.emptyAt !== undefined && { emptyAt: run.emptyAt }),
  };
}

export function transitionJobLifecycle(
  state: JobLifecycle,
  event: JobLifecycleEvent,
): JobLifecycle {
  switch (event.kind) {
    case "configure": {
      if (state.kind === "deleting") {
        return state;
      }
      const schedule: JobSchedule = !event.spec.enabled
        ? { kind: "disabled" }
        : state.kind === "configured" && state.schedule.kind === "deferred"
          ? state.schedule
          : event.nextRunAt !== undefined
            ? { kind: "scheduled", nextRunAt: event.nextRunAt }
            : { kind: "disabled" };
      return {
        kind: "configured",
        owner: event.owner,
        spec: event.spec,
        schedule,
        run: state.kind === "configured" ? state.run : { kind: "idle" },
      };
    }

    case "advanceSchedule": {
      if (state.kind !== "configured" || !state.spec.enabled) {
        return state;
      }
      return {
        ...state,
        schedule: { kind: "scheduled", nextRunAt: event.nextRunAt },
      };
    }

    case "beginRun": {
      if (state.kind !== "configured" || state.run.kind !== "idle") {
        return state;
      }
      return {
        ...state,
        run: {
          kind: "running",
          id: event.id,
          startedAt: event.now,
          spec: event.spec,
        },
      };
    }

    case "markDiskReady": {
      if (
        state.kind !== "configured" ||
        state.run.kind !== "running" ||
        state.run.id !== event.id
      ) {
        return state;
      }
      return {
        ...state,
        run: { ...state.run, emptyAt: event.emptyAt },
      };
    }

    case "containerStopped": {
      if (
        state.kind === "unconfigured" ||
        state.run.kind === "idle" ||
        state.run.kind === "closing" ||
        state.run.id !== event.id
      ) {
        return state;
      }
      return {
        ...state,
        run: { ...state.run, containerStopped: event.reason },
      };
    }

    case "deferRun": {
      if (
        state.kind !== "configured" ||
        !state.spec.enabled ||
        state.run.kind !== "running" ||
        state.run.id !== event.id
      ) {
        return state;
      }
      const stopped = state.run.containerStopped;
      return {
        ...state,
        schedule: { kind: "deferred", retryAt: event.retryAt },
        run: {
          kind: "deferring",
          ...baseOf(state.run),
          deferredAt: event.now,
          ...(stopped !== undefined && { containerStopped: stopped }),
        },
      };
    }

    case "requestStop": {
      if (state.kind === "unconfigured") {
        return state;
      }
      const wasDeferred = state.kind === "configured" && state.schedule.kind === "deferred";
      if (state.run.kind === "idle" && !wasDeferred) {
        return state;
      }
      let nextRun: JobRunPhase = state.run;
      if (state.run.kind === "running" || state.run.kind === "deferring") {
        const stopped = state.run.containerStopped;
        nextRun = {
          kind: "stopping",
          ...baseOf(state.run),
          stoppedAt: event.now,
          ...(stopped !== undefined && { containerStopped: stopped }),
        };
      } else if (state.run.kind === "closing" && state.run.outcome !== "stopped") {
        nextRun = {
          kind: "closing",
          ...baseOf(state.run),
          at: event.now,
          outcome: "stopped",
          tail: state.run.tail,
        };
      }
      if (state.kind === "deleting") {
        return { ...state, run: nextRun };
      }
      const nextSchedule: JobSchedule = !wasDeferred
        ? state.schedule
        : state.spec.enabled && event.nextRunAt !== undefined
          ? { kind: "scheduled", nextRunAt: event.nextRunAt }
          : { kind: "disabled" };
      return {
        ...state,
        schedule: nextSchedule,
        run: nextRun,
      };
    }

    case "beginClose": {
      if (state.kind === "unconfigured" || state.run.kind === "idle" || state.run.id !== event.id) {
        return state;
      }
      if (state.run.kind === "closing") {
        return state;
      }
      const outcome: JobOutcome =
        state.run.kind === "stopping"
          ? "stopped"
          : state.run.kind === "deferring"
            ? "deferred"
            : event.outcome;
      const exitCode =
        state.run.kind === "stopping"
          ? undefined
          : state.run.kind === "deferring"
            ? DEFER_EXIT
            : event.exitCode;
      return {
        ...state,
        run: {
          kind: "closing",
          ...baseOf(state.run),
          at: event.at,
          outcome,
          ...(exitCode !== undefined && { exitCode }),
          tail: event.tail,
        },
      };
    }

    case "finishRun": {
      if (state.kind === "unconfigured" || state.run.kind === "idle" || state.run.id !== event.id) {
        return state;
      }
      if (state.kind === "deleting") {
        return { ...state, run: { kind: "idle" } };
      }
      const schedule: JobSchedule =
        event.retryLostAt !== undefined && state.spec.enabled
          ? { kind: "scheduled", nextRunAt: event.retryLostAt }
          : state.schedule;
      return {
        ...state,
        schedule,
        run: { kind: "idle" },
      };
    }

    case "beginDelete": {
      if (state.kind === "unconfigured") {
        return state;
      }
      if (state.kind === "deleting") {
        return state;
      }
      return {
        kind: "deleting",
        owner: state.owner,
        spec: { ...state.spec, enabled: false },
        run: state.run,
      };
    }

    case "completeDelete":
      return INITIAL_JOB_LIFECYCLE;
  }
}

export function activeJobRun(state: JobLifecycle): ActiveJobRun | undefined {
  return state.kind !== "unconfigured" && state.run.kind !== "idle" ? state.run : undefined;
}

export function isJobRunRunning(state: JobLifecycle, id: string): boolean {
  return state.kind === "configured" && state.run.kind === "running" && state.run.id === id;
}

export function isWaitingForRetry(state: JobLifecycle): boolean {
  return state.kind === "configured" && state.schedule.kind === "deferred";
}

export function jobNextRunAt(state: JobLifecycle): number | undefined {
  if (state.kind !== "configured") {
    return undefined;
  }
  switch (state.schedule.kind) {
    case "disabled":
      return undefined;
    case "scheduled":
      return state.schedule.nextRunAt;
    case "deferred":
      return state.schedule.retryAt;
  }
}

export function nextJobAlarm(state: JobLifecycle, now: number, pollMs: number): number | undefined {
  if (state.kind === "unconfigured") {
    return undefined;
  }
  if (state.kind === "deleting") {
    return now + pollMs;
  }
  if (state.run.kind !== "idle") {
    return now + pollDelay(now - state.run.startedAt);
  }
  return jobNextRunAt(state);
}

export function containerStopReasonOf(run: ActiveJobRun): string | undefined {
  return run.kind === "closing" ? undefined : run.containerStopped;
}

const JOB_KEY = "job";
const LEGACY_KEYS = [
  "spec",
  "owner",
  "deleting",
  "nextRunAt",
  "retryAt",
  "active",
  "stopped",
] as const;

type LegacyActiveRun = {
  id: string;
  startedAt: number;
  spec: JobSpec;
  emptyAt?: number;
  stoppedAt?: number;
  finishing?: { at: number; outcome: JobOutcome; exitCode?: number; tail: string };
};

type JobKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

/** Reads the single `job` KV entry, lazily migrating legacy 7-key Durable Object state. */
export function readJobLifecycle(kv: Pick<SyncKvStorage, "get">): JobLifecycle {
  const stored = kv.get<JobLifecycle>(JOB_KEY);
  if (stored !== undefined) {
    return stored;
  }
  const spec = kv.get<JobSpec>("spec");
  const owner = kv.get<string>("owner");
  if (spec === undefined || owner === undefined) {
    return INITIAL_JOB_LIFECYCLE;
  }
  const deleting = kv.get<boolean>("deleting") === true;
  const nextRunAt = kv.get<number>("nextRunAt");
  const retryAt = kv.get<number>("retryAt");
  const active = kv.get<LegacyActiveRun>("active");
  const stopped = kv.get<{ id: string; reason: string }>("stopped");

  const schedule: JobSchedule = !spec.enabled
    ? { kind: "disabled" }
    : retryAt !== undefined && retryAt === nextRunAt
      ? { kind: "deferred", retryAt }
      : nextRunAt !== undefined
        ? { kind: "scheduled", nextRunAt }
        : { kind: "disabled" };

  let run: JobRunPhase = { kind: "idle" };
  if (active !== undefined) {
    const base: JobRunBase = {
      id: active.id,
      startedAt: active.startedAt,
      spec: active.spec,
      ...(active.emptyAt !== undefined && { emptyAt: active.emptyAt }),
    };
    const containerStopped = stopped?.id === active.id ? stopped.reason : undefined;
    if (active.finishing !== undefined) {
      if (active.stoppedAt !== undefined) {
        const deferred = schedule.kind === "deferred";
        run = {
          kind: "closing",
          ...base,
          at: active.stoppedAt,
          outcome: deferred ? "deferred" : "stopped",
          ...(deferred && { exitCode: DEFER_EXIT }),
          tail: active.finishing.tail,
        };
      } else {
        run = {
          kind: "closing",
          ...base,
          at: active.finishing.at,
          outcome: active.finishing.outcome,
          ...(active.finishing.exitCode !== undefined && { exitCode: active.finishing.exitCode }),
          tail: active.finishing.tail,
        };
      }
    } else if (active.stoppedAt !== undefined) {
      if (schedule.kind === "deferred") {
        run = {
          kind: "deferring",
          ...base,
          deferredAt: active.stoppedAt,
          ...(containerStopped !== undefined && { containerStopped }),
        };
      } else {
        run = {
          kind: "stopping",
          ...base,
          stoppedAt: active.stoppedAt,
          ...(containerStopped !== undefined && { containerStopped }),
        };
      }
    } else {
      run = {
        kind: "running",
        ...base,
        ...(containerStopped !== undefined && { containerStopped }),
      };
    }
  }

  if (deleting) {
    return { kind: "deleting", owner, spec: { ...spec, enabled: false }, run };
  }
  return { kind: "configured", owner, spec, schedule, run };
}

/** Persists `job` (or deletes it when unconfigured) and removes any legacy keys. */
export function writeJobLifecycle(kv: JobKv, state: JobLifecycle): void {
  if (state.kind === "unconfigured") {
    kv.delete(JOB_KEY);
  } else {
    kv.put(JOB_KEY, state);
  }
  for (const key of LEGACY_KEYS) {
    kv.delete(key);
  }
}
