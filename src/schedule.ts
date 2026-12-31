/** When an agent's schedules are due, and what the agent is told. Pure, so tests can use it. */
import { shortened } from "./clip.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { instantOf, nextRun, parseSchedule, within } from "./job-spec";

export type ScheduleTime =
  | { everyMinutes: number; offsetMinutes: number }
  /** Local wall-clock time; `days` are the weekdays it is limited to, 0 for Sunday. */
  | { at: string; timeZone: string; days?: Array<number> }
  | { once: number };

/** What the last run came to: it woke the agent, its script had nothing to say, or the agent was still busy with the one before. */
export type ScheduleResult = "woke" | "quiet" | "failed" | "skipped";

export type Schedule = {
  id: string;
  /** What its owner sees it called. */
  name?: string;
  time: ScheduleTime;
  /** What the agent is told when it is woken. */
  message: string;
  /** Run by bash in the sandbox. Only what it prints, or its failure, wakes the agent. */
  script?: string;
  /** Whether it is a command of the agent that runs in the background, at the latest until `nextAt`. */
  isCommand?: boolean;
  /** What the command does, in the agent's words. */
  doing?: string;
  nextAt: number;
  /** Set while a run is in progress. */
  startedAt?: number;
  /** How long its script may take; it is due no longer than that before it is late. */
  maxMinutes?: number;
  last?: {
    at: number;
    result: ScheduleResult;
    /** The last line of what a script that failed said. */
    why?: string;
  };
  /** How often it ran, and how many of those runs had something for the agent. */
  runs?: { all: number; woke: number };
  /** Its owner has it rest until they let it go on. */
  isPaused?: boolean;
};

export type NewSchedule = Pick<Schedule, "name" | "time" | "message" | "script" | "nextAt"> & {
  maxMinutes: number;
};

export type ScriptEnd = { exitCode: number; output: string; errors: string; durationMs?: number };

export type ManualRequest = {
  readonly id: string;
  readonly resumeAt: number;
};

/** Explicit run/delivery state of a durable schedule, matching `specs/ScheduleLifecycle.tla`. */
export type ScheduleRunState =
  | { readonly kind: "idle"; readonly requested?: ManualRequest }
  | {
      readonly kind: "running";
      readonly startedAt: number;
      readonly scriptId: string;
      readonly lost: number;
      readonly requested?: ManualRequest;
    }
  | {
      readonly kind: "retry_lost";
      readonly lost: number;
      readonly requested?: ManualRequest;
    }
  | {
      readonly kind: "delivering";
      readonly end?: ScriptEnd;
      readonly startedAt?: number;
      readonly requested?: ManualRequest;
    };

export const INITIAL_SCHEDULE_RUN: ScheduleRunState = { kind: "idle" };

export function isScheduleInProgress(run: ScheduleRunState): boolean {
  return run.kind !== "idle" || run.requested !== undefined;
}

export function scheduleOccurrence(run: ScheduleRunState, nextAt: number): string | number {
  return run.requested !== undefined ? run.requested.id : nextAt;
}

export function sameScheduleRun(a: ScheduleRunState, b: ScheduleRunState): boolean {
  if (a.kind !== b.kind || a.requested?.id !== b.requested?.id) {
    return false;
  }
  if (a.kind === "running" && b.kind === "running") {
    return a.startedAt === b.startedAt && a.scriptId === b.scriptId && a.lost === b.lost;
  }
  if (a.kind === "retry_lost" && b.kind === "retry_lost") {
    return a.lost === b.lost;
  }
  return true;
}

export function requestScheduleRun(request: ManualRequest): ScheduleRunState {
  return { kind: "idle", requested: request };
}

export function startScheduleRun(
  run: ScheduleRunState,
  startedAt: number,
  scriptId: string,
): ScheduleRunState {
  const lost = run.kind === "retry_lost" ? run.lost : 0;
  return {
    kind: "running",
    startedAt,
    scriptId,
    lost,
    ...(run.requested !== undefined && { requested: run.requested }),
  };
}

export function loseScheduleRun(
  run: ScheduleRunState,
  count: number,
  maxTries: number,
): { readonly kind: "retry"; readonly run: ScheduleRunState } | { readonly kind: "exhausted" } {
  const prior = run.kind === "running" || run.kind === "retry_lost" ? run.lost : 0;
  const lost = prior + count;
  if (lost < maxTries) {
    return {
      kind: "retry",
      run: {
        kind: "retry_lost",
        lost,
        ...(run.requested !== undefined && { requested: run.requested }),
      },
    };
  }
  return { kind: "exhausted" };
}

export function beginScheduleDelivery(run: ScheduleRunState, end?: ScriptEnd): ScheduleRunState {
  const startedAt = run.kind === "running" || run.kind === "delivering" ? run.startedAt : undefined;
  return {
    kind: "delivering",
    ...(end !== undefined && { end }),
    ...(startedAt !== undefined && { startedAt }),
    ...(run.requested !== undefined && { requested: run.requested }),
  };
}

export type LegacyScheduleFields = {
  id: string;
  nextAt: number;
  run?: ScheduleRunState;
  requested?: true | ManualRequest;
  delivery?: { end?: ScriptEnd };
  startedAt?: number;
  scriptId?: string;
  lost?: number;
};

/** Reads `ScheduleRunState`, lazily migrating legacy orthogonal optional fields. */
export function readScheduleRun(row: LegacyScheduleFields): ScheduleRunState {
  if (row.run !== undefined) {
    if (row.run.kind === "idle" && row.startedAt !== undefined) {
      return {
        kind: "running",
        startedAt: row.startedAt,
        scriptId: row.scriptId ?? row.id,
        lost: row.lost ?? 0,
        ...(row.run.requested !== undefined && { requested: row.run.requested }),
      };
    }
    return row.run;
  }
  const requested: ManualRequest | undefined =
    row.requested === true ? { id: String(row.nextAt), resumeAt: row.nextAt } : row.requested;
  if (row.delivery !== undefined) {
    return {
      kind: "delivering",
      ...(row.delivery.end !== undefined && { end: row.delivery.end }),
      ...(row.startedAt !== undefined && { startedAt: row.startedAt }),
      ...(requested !== undefined && { requested }),
    };
  }
  if (row.startedAt !== undefined) {
    return {
      kind: "running",
      startedAt: row.startedAt,
      scriptId: row.scriptId ?? row.id,
      lost: row.lost ?? 0,
      ...(requested !== undefined && { requested }),
    };
  }
  if (row.lost !== undefined && row.lost > 0) {
    return {
      kind: "retry_lost",
      lost: row.lost,
      ...(requested !== undefined && { requested }),
    };
  }
  return requested !== undefined ? { kind: "idle", requested } : INITIAL_SCHEDULE_RUN;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MINUTE_MS = 60_000;
// agent-default (not a user rule): 2026-12-23 — unless the agent asks for another limit.
const SCRIPT_MINUTES = 10;
// agent-default (not a user rule): 2026-12-28 — a line on a phone.
const MAX_NAME = 40;

/** Reads a schedule from a tool call. Throws an Error saying what is wrong. */
export function parseNewSchedule(args: JsonObject, timeZone: string, now: number): NewSchedule {
  const message = typeof args["message"] === "string" ? args["message"].trim() : "";
  if (message === "") {
    throw new Error("message is required: what you are to do when you are woken");
  }
  const time = parseTime(args, timeZone, now);
  const nextAt = nextDue(time, now);
  if (nextAt === undefined) {
    throw new Error("that time has already passed");
  }
  const limit = args["script_minutes"] ?? SCRIPT_MINUTES;
  const schedule: NewSchedule = {
    time,
    message,
    nextAt,
    maxMinutes: within(limit, "script_minutes", 24 * 60),
  };
  const name = typeof args["name"] === "string" ? args["name"].trim() : "";
  if (name.length > MAX_NAME) {
    throw new Error(`name has at most ${MAX_NAME} characters`);
  }
  if (name !== "") {
    schedule.name = name;
  }
  const { script } = args;
  if (typeof script === "string" && script.trim() !== "") {
    schedule.script = script;
  }
  return schedule;
}

function parseTime(args: JsonObject, defaultZone: string, now: number): ScheduleTime {
  const { every_minutes: every, in_minutes: wait, at, date, days } = args;
  if ([every, wait, at].filter((value) => value !== undefined).length !== 1) {
    throw new Error("give one of every_minutes, in_minutes or at");
  }
  if (wait !== undefined) {
    return { once: now + within(wait, "in_minutes", 366 * 24 * 60) * MINUTE_MS };
  }
  if (every !== undefined) {
    // Counted from now rather than from the full hour, when everything else is due.
    const offsetMinutes = Math.floor(now / MINUTE_MS);
    const parsed = parseSchedule({ everyMinutes: every, offsetMinutes });
    if ("everyMinutes" in parsed) {
      return parsed;
    }
  }
  const local = parseSchedule({ at, timeZone: args["time_zone"] ?? defaultZone });
  if (!("at" in local)) {
    throw new Error("at must be HH:MM");
  }
  if (date !== undefined) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || days !== undefined) {
      throw new Error("date must be YYYY-MM-DD, without days");
    }
    return { once: instantOf(Temporal.PlainDate.from(date), local.at, local.timeZone) };
  }
  const time = { at: local.at, timeZone: local.timeZone };
  if (days === undefined) {
    return time;
  }
  const numbers = Array.isArray(days) ? days.map((day) => DAYS.indexOf(String(day))) : [];
  if (numbers.length === 0 || numbers.includes(-1)) {
    throw new Error(`days must be a list of ${DAYS.join(", ")}`);
  }
  return { ...time, days: [...new Set(numbers)].toSorted((a, b) => a - b) };
}

/** The first time after `after` that it is due; undefined when there is none. */
export function nextDue(time: ScheduleTime, after: number): number | undefined {
  if ("once" in time) {
    return time.once > after ? time.once : undefined;
  }
  if ("everyMinutes" in time) {
    return nextRun(time, after);
  }
  const { at, timeZone, days } = time;
  return days === undefined
    ? nextRun({ at, timeZone }, after)
    : Math.min(...days.map((weekday) => nextRun({ at, timeZone, weekday }, after)));
}

export function describeTime(time: ScheduleTime): string {
  if ("once" in time) {
    return `once, at ${new Date(time.once).toISOString()}`;
  }
  if ("everyMinutes" in time) {
    return time.everyMinutes === 1 ? "every minute" : `every ${time.everyMinutes} minutes`;
  }
  const days = time.days?.map((day) => DAYS[day]).join(", ") ?? "every day";
  return `${days} at ${time.at} ${time.timeZone}`;
}

/** One line for the agent's own list. */
export function describeSchedule(schedule: Schedule): string {
  const { id, name, time, message, script, nextAt, last, isPaused } = schedule;
  if (schedule.isCommand === true) {
    return `${id}: background command, ends by ${new Date(nextAt).toISOString()}\n  ${message}`;
  }
  const next =
    isPaused === true ? "paused by your owner" : `next ${new Date(nextAt).toISOString()}`;
  const ran =
    last === undefined ? "" : `; last ${new Date(last.at).toISOString()} (${last.result})`;
  return `${id}: ${name === undefined ? "" : `"${name}", `}${describeTime(time)}${script === undefined ? "" : ", with a script"}; ${next}${ran}\n  ${message}`;
}

/** Whether a finished script has something for the agent. */
export function resultOf({ exitCode, output }: ScriptEnd): ScheduleResult {
  if (exitCode !== 0) {
    return "failed";
  }
  return output.trim() === "" ? "quiet" : "woke";
}

// agent-default (not a user rule): 2026-12-27 — how much of a failed script's last line the list keeps.
const MAX_WHY = 200;

/** Why a script failed, in a line. */
export function whyFailed({ exitCode, output, errors }: ScriptEnd): string {
  const said = errors.trim() === "" ? output : errors;
  return shortened(said.trim().split("\n").at(-1) ?? "", MAX_WHY) || `exit code ${exitCode}`;
}

export function wakeText(schedule: Schedule, end?: ScriptEnd): string {
  const from = `Your schedule ${schedule.id} (${describeTime(schedule.time)})`;
  if (end === undefined) {
    return `${schedule.message}\n\n${from}.`;
  }
  if (end.exitCode === 0) {
    return `${schedule.message}\n\n${from} ran its script, which printed:\n\n${end.output.trim()}`;
  }
  const next =
    "once" in schedule.time
      ? ""
      : " Fix or stop it. It keeps running when due, but you won't hear of more failures until it has worked again.";
  const why = end.exitCode === 124 || end.exitCode === 137 ? "ran out of time" : "failed";
  return [
    `${from}: its script ${why} (exit code ${end.exitCode}).${next}`,
    end.output.trim(),
    end.errors.trim(),
    `It is there for this: ${schedule.message}`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
