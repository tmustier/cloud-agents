import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";
import { nextDue, resultOf, wakeText, whyFailed } from "./schedule";
import type { NewSchedule, Schedule, ScheduleResult, ScriptEnd } from "./schedule";
import type { Sql } from "./sql";

type Kept = Schedule & {
  maxMinutes: number;
  requested?: true | { id: string; resumeAt: number };
  delivery?: { end?: ScriptEnd };
  /** Set while its script runs. */
  startedAt?: number;
  scriptId?: string;
  /** Whether the agent knows that its script fails. */
  isFailing?: boolean;
  /** Runs in a row that ended with their machine. */
  lost?: number;
};

function inProgress(schedule: Kept): boolean {
  return (
    schedule.requested !== undefined ||
    schedule.startedAt !== undefined ||
    schedule.lost !== undefined ||
    schedule.delivery !== undefined
  );
}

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
  #revision = 0;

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
    for (const schedule of this.#all()) {
      if (
        (schedule.isPaused !== true || inProgress(schedule)) &&
        this.lifecycleServices?.jobs.get(schedule.id) === undefined
      ) {
        await this.#push(schedule.id, inProgress(schedule) ? Date.now() : schedule.nextAt);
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
    await this.#publish();
    return publicPart(kept);
  }

  /** Ends one schedule, or all of them, and a script it is running. */
  async remove(id?: string): Promise<Array<Schedule>> {
    const ended = this.#all().filter((one) => id === undefined || one.id === id);
    if (ended.length === 0) {
      return [];
    }
    for (const { id: gone } of ended) {
      this.#sql.exec("DELETE FROM schedules WHERE id = ?", gone);
    }
    const running = ended.filter(({ startedAt }) => startedAt !== undefined);
    await Promise.all([
      ...ended.map(({ id: gone }) => this.lifecycleServices?.jobs.cancel(gone)),
      ...running.map((schedule) => this.#machine.kill(schedule.scriptId ?? schedule.id)),
      this.#publish(),
    ]);
    if (running.length > 0) {
      await this.#rest();
    }
    return ended.map(publicPart);
  }

  /** Has one run now, whatever its time says and also while it is paused. Not while it runs already. */
  async run(id: string): Promise<boolean> {
    const schedule = this.#get(id);
    if (schedule === undefined || inProgress(schedule)) {
      return false;
    }
    const nextAt = Date.now();
    const time = "once" in schedule.time ? { once: nextAt } : schedule.time;
    const requested = { id: crypto.randomUUID(), resumeAt: schedule.nextAt };
    this.#write({ ...schedule, time, nextAt, requested });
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
    const isRunning = inProgress(schedule);
    const at =
      isRunning || (schedule.isPaused === true) === isPaused
        ? schedule.nextAt
        : Math.max(schedule.nextAt, nextAt);
    this.#write({ ...schedule, isPaused, nextAt: at });
    if (!isRunning) {
      await (isPaused ? this.lifecycleServices?.jobs.cancel(id) : this.#push(id, at));
    }
    await this.#publish();
    return true;
  }

  async onJob({ job }: LifecycleJobContext): Promise<LifecycleJobOutcome> {
    const schedule = this.#get(job.id);
    if (
      schedule === undefined ||
      (!inProgress(schedule) && (schedule.nextAt > Date.now() || schedule.isPaused === true))
    ) {
      return this.#publish(job.id);
    }
    if (schedule.delivery !== undefined) {
      return this.#finish(schedule, schedule.delivery.end);
    }
    return schedule.startedAt === undefined ? this.#begin(schedule) : this.#look(schedule);
  }

  onJobError({ job }: LifecycleJobContext, error: unknown): LifecycleJobOutcome {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({ event: "schedule_failed", id: job.id, error: formatError(error) }),
    );
    return { rescheduleAt: Date.now() + LOST_RETRY_MS };
  }

  async #begin(snapshot: Kept): Promise<LifecycleJobOutcome> {
    const { id, script, maxMinutes } = snapshot;
    // Asked before the script runs: one that notes what it has reported would lose what is not passed on.
    const unanswered = await this.#unanswered();
    const schedule = this.#current(snapshot);
    if (
      schedule === undefined ||
      schedule.delivery !== undefined ||
      (schedule.isPaused === true && !inProgress(schedule))
    ) {
      return undefined;
    }
    if (unanswered.some((message) => message.startsWith(`${messageId(id)}:`))) {
      return this.#end(schedule, "skipped");
    }
    if (script === undefined) {
      return this.#finish(schedule);
    }
    const started = {
      ...schedule,
      startedAt: Date.now(),
      scriptId: `${id}.${crypto.randomUUID()}`,
    };
    this.#write(started);
    try {
      await this.#machine.start(started.scriptId, script, maxMinutes * 60);
    } catch (error) {
      return this.#lose(started, formatError(error));
    }
    if (this.#get(id) === undefined) {
      await this.#machine.kill(started.scriptId);
      await this.#rest();
      return undefined;
    }
    return { rescheduleAt: Date.now() + FIRST_LOOK_MS };
  }

  async #look(schedule: Kept): Promise<LifecycleJobOutcome> {
    const seen = await this.#machine.look(schedule.scriptId ?? schedule.id);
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

  async #finish(snapshot: Kept, end?: ScriptEnd): Promise<LifecycleJobOutcome> {
    const schedule = this.#current(snapshot);
    if (schedule === undefined) {
      return undefined;
    }
    const result = end === undefined ? "woke" : resultOf(end);
    const isNews = result === "woke" || (result === "failed" && schedule.isFailing !== true);
    if (isNews) {
      if (schedule.delivery === undefined) {
        this.#write({ ...schedule, delivery: { end } });
      }
      await this.#wake(
        `${messageId(schedule.id)}:${occurrence(schedule)}`,
        wakeText(publicPart(schedule), end),
      );
    }
    const outcome = await this.#end(
      schedule,
      result,
      result === "failed" && end !== undefined ? whyFailed(end) : undefined,
    );
    if (!isNews) {
      await this.#rest();
    }
    return outcome;
  }

  /** Tries again after a run that ended with its machine, which says nothing about the script. */
  async #lose(snapshot: Kept, why: string): Promise<LifecycleJobOutcome> {
    const schedule = this.#current(snapshot);
    if (schedule === undefined) {
      return undefined;
    }
    const lost = (schedule.lost ?? 0) + 1;
    if (lost < LOST_TRIES) {
      this.#write({ ...schedule, startedAt: undefined, scriptId: undefined, lost });
      return { rescheduleAt: Date.now() + LOST_RETRY_MS };
    }
    return this.#finish(schedule, { exitCode: 1, output: "", errors: `It could not run: ${why}` });
  }

  async #end(snapshot: Kept, result: ScheduleResult, why?: string): Promise<LifecycleJobOutcome> {
    const schedule = this.#current(snapshot);
    if (schedule === undefined) {
      return undefined;
    }
    const { all, woke } = schedule.runs ?? { all: 0, woke: 0 };
    const now = Date.now();
    const nextAt = nextDue(schedule.time, Math.max(now, schedule.nextAt));
    if (nextAt === undefined) {
      this.#sql.exec("DELETE FROM schedules WHERE id = ?", schedule.id);
    } else {
      this.#write({
        ...schedule,
        startedAt: undefined,
        scriptId: undefined,
        delivery: undefined,
        lost: undefined,
        requested: undefined,
        isFailing: result === "skipped" ? schedule.isFailing : result === "failed",
        nextAt:
          typeof schedule.requested === "object"
            ? Math.max(schedule.requested.resumeAt, nextAt)
            : nextAt,
        last: { at: now, result, ...(why !== undefined && { why }) },
        ...(result !== "skipped" && {
          runs: { all: all + 1, woke: woke + (result === "woke" ? 1 : 0) },
        }),
      });
    }
    return this.#publish(schedule.id);
  }

  async #publish(id?: string): Promise<LifecycleJobOutcome> {
    this.#revision++;
    let sent: number;
    do {
      sent = this.#revision;
      await this.#changed(this.list());
    } while (sent !== this.#revision);
    const current = id === undefined ? undefined : this.#get(id);
    return current === undefined || current.isPaused === true
      ? undefined
      : { rescheduleAt: current.nextAt };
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

  #current(snapshot: Kept): Kept | undefined {
    const current = this.#get(snapshot.id);
    return current !== undefined &&
      occurrence(current) === occurrence(snapshot) &&
      current.startedAt === snapshot.startedAt &&
      current.scriptId === snapshot.scriptId &&
      current.lost === snapshot.lost
      ? current
      : undefined;
  }

  #write(schedule: Kept): void {
    this.#sql.exec(
      "UPDATE schedules SET schedule = ? WHERE id = ?",
      JSON.stringify(schedule),
      schedule.id,
    );
  }

  #get(id: string): Kept | undefined {
    const [row] = this.#sql
      .exec<{ schedule: string }>("SELECT schedule FROM schedules WHERE id = ?", id)
      .toArray();
    return row === undefined ? undefined : read(row);
  }

  #all(): Array<Kept> {
    return this.#sql
      .exec<{ schedule: string }>("SELECT schedule FROM schedules ORDER BY rowid")
      .toArray()
      .map(read);
  }
}

function read({ schedule }: { schedule: string }): Kept {
  // oxlint-disable-next-line typescript/no-unsafe-return -- Only this class writes these rows.
  return JSON.parse(schedule);
}

const occurrence = ({ requested, nextAt }: Kept) =>
  typeof requested === "object" ? requested.id : nextAt;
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
