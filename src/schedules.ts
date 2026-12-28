import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";
import { nextDue, resultOf, wakeText, whyFailed } from "./schedule";
import type { NewSchedule, Schedule, ScheduleResult, ScriptEnd } from "./schedule";
import type { Sql } from "./sql";

type Kept = Schedule & {
  maxMinutes: number;
  /** Set while its script runs. */
  startedAt?: number;
  /** Whether the agent knows that its script fails. */
  isFailing?: boolean;
  /** Runs in a row that ended with their machine. */
  lost?: number;
};

type Machine = {
  /** Starts a script and returns; the machine is woken for it. */
  start: (id: string, script: string, seconds: number) => Promise<void>;
  look: (id: string) => Promise<ScriptEnd | "running" | "gone">;
  kill: (id: string) => Promise<void>;
  /** Puts the machine back to sleep if only scripts have used it since it woke. */
  rest: () => Promise<void>;
};

const FIRST_LOOK_MS = 2000;
// agent-default (not a user rule): 2026-12-23 — longest between two looks at a running script.
const LOOK_MS = 30_000;
// agent-default (not a user rule): 2026-12-23 — a run whose machine stopped is tried again, this often and this soon.
const LOST_TRIES = 3;
const LOST_RETRY_MS = 60_000;
// Starting a machine and unpacking a large workspace may take this long.
const HUNG_S = 15 * 60;

/** An agent's own schedules: each wakes it, or runs a script that wakes it only when there is something to say. */
export class Schedules extends LifecycleCapability {
  readonly #sql: Sql;
  readonly #machine: Machine;
  readonly #wake: (id: string, text: string) => Promise<void>;
  readonly #unanswered: () => Promise<Array<string>>;
  readonly #changed: (schedules: Array<Schedule>) => Promise<void>;

  constructor(options: {
    sql: Sql;
    machine: Machine;
    /** Sends the agent a message; the same `id` counts once. */
    wake: (id: string, text: string) => Promise<void>;
    /** The ids of messages the agent has not finished with. */
    unanswered: () => Promise<Array<string>>;
    changed: (schedules: Array<Schedule>) => Promise<void>;
  }) {
    super("cloud-agent-schedules");
    this.#sql = options.sql;
    this.#machine = options.machine;
    this.#wake = options.wake;
    this.#unanswered = options.unanswered;
    this.#changed = options.changed;
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, schedule TEXT NOT NULL)",
    );
  }

  override async onStart(): Promise<void> {
    for (const { id, nextAt, startedAt, isPaused } of this.#all()) {
      const isResting = isPaused === true && startedAt === undefined;
      if (!isResting && this.lifecycleServices?.jobs.get(id) === undefined) {
        await this.#push(id, nextAt);
      }
    }
  }

  list(): Array<Schedule> {
    return this.#all().map(publicPart);
  }

  async add(schedule: NewSchedule): Promise<Schedule> {
    const kept: Kept = { ...schedule, id: crypto.randomUUID().slice(0, 8) };
    this.#sql.exec(
      "INSERT INTO schedules (id, schedule) VALUES (?, ?)",
      kept.id,
      JSON.stringify(kept),
    );
    await this.#push(kept.id, kept.nextAt);
    await this.#changed(this.list());
    return publicPart(kept);
  }

  /** Ends one schedule, or all of them, and a script it is running. */
  async remove(id?: string): Promise<Array<Schedule>> {
    const ended = this.#all().filter((one) => id === undefined || one.id === id);
    for (const { id: gone } of ended) {
      this.#sql.exec("DELETE FROM schedules WHERE id = ?", gone);
      await this.lifecycleServices?.jobs.cancel(gone);
    }
    if (ended.length > 0) {
      await this.#changed(this.list());
    }
    for (const { id: gone, startedAt } of ended) {
      if (startedAt !== undefined) {
        await this.#machine.kill(gone);
        await this.#rest();
      }
    }
    return ended.map(publicPart);
  }

  /** Has one run now, whatever its time says and also while it is paused. Not while it runs already. */
  async run(id: string): Promise<boolean> {
    const schedule = this.#get(id);
    if (schedule === undefined || schedule.startedAt !== undefined) {
      return false;
    }
    // What the agent hears counts once for each time that was due, so this run needs a time of its own.
    const nextAt = Date.now();
    this.#put({ ...schedule, nextAt });
    await this.#push(id, nextAt);
    return true;
  }

  /** Has one that repeats rest, or go on. A run that has begun ends first. */
  async pause(id: string, isPaused: boolean): Promise<boolean> {
    const schedule = this.#get(id);
    const nextAt = schedule === undefined ? undefined : nextDue(schedule.time, Date.now());
    if (schedule === undefined || nextAt === undefined || "once" in schedule.time) {
      return false;
    }
    const isRunning = schedule.startedAt !== undefined;
    this.#write({ ...schedule, isPaused, ...(!isRunning && { nextAt }) });
    if (!isRunning) {
      await (isPaused ? this.lifecycleServices?.jobs.cancel(id) : this.#push(id, nextAt));
    }
    await this.#changed(this.list());
    return true;
  }

  async onJob({ job }: LifecycleJobContext): Promise<LifecycleJobOutcome> {
    const schedule = this.#get(job.id);
    if (schedule === undefined) {
      return undefined;
    }
    return schedule.startedAt === undefined ? this.#begin(schedule) : this.#look(schedule);
  }

  async #begin(schedule: Kept): Promise<LifecycleJobOutcome> {
    const { id, script, maxMinutes } = schedule;
    // Asked before the script runs: one that notes what it has reported would lose what is not passed on.
    if ((await this.#unanswered()).some((message) => message.startsWith(`${messageId(id)}:`))) {
      return this.#end(schedule, "skipped");
    }
    if (script === undefined) {
      await this.#tell(schedule);
      return this.#end(schedule, "woke");
    }
    const started = { ...schedule, startedAt: Date.now() };
    this.#put(started);
    try {
      await this.#machine.start(id, script, maxMinutes * 60);
    } catch (error) {
      return this.#lose(started, formatError(error));
    }
    return { rescheduleAt: Date.now() + FIRST_LOOK_MS };
  }

  async #look(schedule: Kept): Promise<LifecycleJobOutcome> {
    const seen = await this.#machine.look(schedule.id);
    if (seen === "gone") {
      return this.#lose(schedule, "the sandbox stopped while it ran");
    }
    if (seen === "running") {
      const elapsed = Date.now() - (schedule.startedAt ?? Date.now());
      const wait = Math.min(Math.max(elapsed / 4, FIRST_LOOK_MS), LOOK_MS);
      return { rescheduleAt: Date.now() + wait };
    }
    return this.#finish(schedule, seen);
  }

  async #finish(schedule: Kept, end: ScriptEnd): Promise<LifecycleJobOutcome> {
    const result = resultOf(end);
    const isNews = result === "woke" || (result === "failed" && schedule.isFailing !== true);
    if (isNews) {
      await this.#tell(schedule, end);
    }
    const outcome = await this.#end(
      { ...schedule, isFailing: result === "failed" },
      result,
      result === "failed" ? whyFailed(end) : undefined,
    );
    if (!isNews) {
      await this.#rest();
    }
    return outcome;
  }

  /** Tries again after a run that ended with its machine, which says nothing about the script. */
  async #lose(schedule: Kept, why: string): Promise<LifecycleJobOutcome> {
    const { startedAt: _, ...idle } = schedule;
    const lost = (schedule.lost ?? 0) + 1;
    if (lost < LOST_TRIES) {
      this.#put({ ...idle, lost });
      return { rescheduleAt: Date.now() + LOST_RETRY_MS };
    }
    return this.#finish(schedule, { exitCode: 1, output: "", errors: `It could not run: ${why}` });
  }

  async #tell(schedule: Kept, end?: ScriptEnd): Promise<void> {
    if (this.#get(schedule.id) !== undefined) {
      await this.#wake(
        `${messageId(schedule.id)}:${schedule.nextAt}`,
        wakeText(publicPart(schedule), end),
      );
    }
  }

  async #end(schedule: Kept, result: ScheduleResult, why?: string): Promise<LifecycleJobOutcome> {
    const { startedAt: _, lost: __, ...rest } = schedule;
    const { all, woke } = schedule.runs ?? { all: 0, woke: 0 };
    const now = Date.now();
    const nextAt = nextDue(schedule.time, now);
    if (nextAt === undefined) {
      this.#sql.exec("DELETE FROM schedules WHERE id = ?", schedule.id);
    } else {
      this.#put({
        ...rest,
        nextAt,
        last: { at: now, result, ...(why !== undefined && { why }) },
        ...(result !== "skipped" && {
          runs: { all: all + 1, woke: woke + (result === "woke" ? 1 : 0) },
        }),
      });
    }
    await this.#changed(this.list());
    return nextAt === undefined || this.#get(schedule.id)?.isPaused === true
      ? undefined
      : { rescheduleAt: nextAt };
  }

  async #rest(): Promise<void> {
    if (this.#all().every(({ startedAt }) => startedAt === undefined)) {
      await this.#machine.rest();
    }
  }

  async #push(id: string, time: number): Promise<void> {
    await this.lifecycleServices?.jobs.push({
      id,
      fn: "due",
      time,
      singleflight: true,
      hungTimeoutSeconds: HUNG_S,
    });
  }

  /** Leaves one that was ended meanwhile ended, and one that was paused paused. */
  #put(schedule: Kept): void {
    this.#write({ ...schedule, isPaused: this.#get(schedule.id)?.isPaused === true });
  }

  #write(schedule: Kept): void {
    this.#sql.exec(
      "UPDATE schedules SET schedule = ? WHERE id = ?",
      JSON.stringify(schedule),
      schedule.id,
    );
  }

  #get(id: string): Kept | undefined {
    return this.#all().find((schedule) => schedule.id === id);
  }

  #all(): Array<Kept> {
    return this.#sql
      .exec<{ schedule: string }>("SELECT schedule FROM schedules ORDER BY rowid")
      .toArray()
      .map(({ schedule }): Kept => {
        // oxlint-disable-next-line typescript/no-unsafe-return -- Only this class writes these rows.
        return JSON.parse(schedule);
      });
  }
}

const messageId = (id: string) => `schedule:${id}`;

function publicPart(kept: Kept): Schedule {
  const { id, name, time, message, script, nextAt, last, runs, isPaused, maxMinutes } = kept;
  const schedule: Schedule = { id, time, message, nextAt };
  if (name !== undefined) {
    schedule.name = name;
  }
  if (script !== undefined) {
    schedule.script = script;
    schedule.maxMinutes = maxMinutes;
  }
  if (runs !== undefined) {
    schedule.runs = runs;
  }
  if (isPaused === true) {
    schedule.isPaused = true;
  }
  if (last !== undefined) {
    schedule.last = last;
  }
  return schedule;
}
