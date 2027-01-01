import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { isMissed } from "../clients/pi-roam/shared/schedule-label.ts";
import { onOneLine, shortened } from "./clip.ts";
import { formatError } from "./parse";
import {
  beginScheduleDelivery,
  INITIAL_SCHEDULE_RUN,
  isScheduleInProgress,
  loseScheduleRun,
  nextDue,
  readScheduleRun,
  requestScheduleRun,
  resultOf,
  sameScheduleRun,
  scheduleOccurrence,
  startScheduleRun,
  wakeText,
  whyFailed,
} from "./schedule";
import type {
  LegacyScheduleFields,
  NewSchedule,
  Schedule,
  ScheduleResult,
  ScheduleRunState,
  ScriptEnd,
} from "./schedule";
import type { WakeCommand } from "./lasting-commands";
import type { Sql } from "./sql";

export type RunScheduleResult = "started" | "restarted" | "ended" | "running";

type CommandProbe =
  | { running: true; output: string }
  | { running: false; exitCode: number; output: string; durationMs: number }
  | "gone";

type CommandHost = {
  probe: (scriptId: string) => Promise<CommandProbe>;
  forget: (scriptId: string) => Promise<void>;
  cancelled: (text: string) => void;
};

type Kept = Omit<Schedule, "startedAt"> & {
  maxMinutes: number;
  run: ScheduleRunState;
  command?: { seconds: number; output: string; doing?: string };
  /** Whether the agent knows that its script fails. */
  isFailing?: boolean;
  /** Came due while the agent couldn't act, and hasn't run since. */
  isResting?: boolean;
};

function inProgress(schedule: Kept): boolean {
  return isScheduleInProgress(schedule.run);
}

type Machine = {
  /** Starts a script and returns; the machine is woken for it. */
  start: (id: string, script: string, seconds: number, command?: boolean) => Promise<void>;
  look: (id: string) => Promise<ScriptEnd | "running" | "gone">;
  kill: (id: string) => Promise<void>;
  /** Puts the machine back to sleep if only scripts have used it since it woke. */
  rest: () => Promise<void>;
};

// agent-default (not a user rule): 2026-12-31 — how much of a command names it where the agent did not say what it does.
const MAX_LABEL = 80;
const FIRST_LOOK_MS = 2000;
// agent-default (not a user rule): 2026-12-23 — longest between two looks at a running script.
const LOOK_MS = 30_000;
// agent-default (not a user rule): 2026-12-23 — a run whose machine stopped is tried again, this often and this soon.
const LOST_TRIES = 3;
const LOST_RETRY_MS = 60_000;
// agent-default (not a user rule): 2026-12-30 — grace after timeout -k 10 before killing a script that still reports running.
const OVERRUN_GRACE_MS = 5 * 60_000;
// Starting a machine and unpacking a large workspace may take this long.
const HUNG_S = 15 * 60;

/** An agent's own schedules: each wakes it, or runs a script that wakes it only when there is something to say. */
export class Schedules extends LifecycleCapability {
  readonly #sql: Sql;
  readonly #machine: Machine;
  readonly #commands: CommandHost | undefined;
  readonly #wake: (id: string, text: string) => Promise<void>;
  readonly #unanswered: () => Promise<Array<string>>;
  readonly #changed: (schedules: Array<Schedule>) => Promise<void>;
  readonly #canAct: () => Promise<boolean>;
  readonly #rested: ((schedule: Schedule) => Promise<void>) | undefined;
  #revision = 0;
  #published: string | undefined;

  constructor(options: {
    sql: Sql;
    machine: Machine;
    commands?: CommandHost;
    /** Sends the agent a message; the same `id` counts once. */
    wake: (id: string, text: string) => Promise<void>;
    /** The ids of messages the agent has not finished with. */
    unanswered: () => Promise<Array<string>>;
    changed: (schedules: Array<Schedule>) => Promise<void>;
    /**
     * Whether the agent can act on what a schedule brings. While it can't, as when its last run failed, a schedule that
     * comes due rests instead of running, until `resume`.
     */
    canAct?: () => Promise<boolean>;
    /** Hears of a schedule that began to rest. */
    rested?: (schedule: Schedule) => Promise<void>;
  }) {
    super("cloud-agent-schedules");
    this.#sql = options.sql;
    this.#machine = options.machine;
    this.#commands = options.commands;
    this.#wake = options.wake;
    this.#unanswered = options.unanswered;
    this.#changed = options.changed;
    this.#canAct = options.canAct ?? (async () => true);
    this.#rested = options.rested;
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, schedule TEXT NOT NULL)",
    );
  }

  override async onStart(): Promise<void> {
    await this.resume();
  }

  /** Has each schedule that rests without being paused come due again at its time, as when the agent runs again. */
  async resume(): Promise<void> {
    const due = this.#all().filter(
      (schedule) =>
        (schedule.isPaused !== true || inProgress(schedule)) &&
        this.lifecycleServices?.jobs.get(schedule.id) === undefined,
    );
    await Promise.all(
      due.map((schedule) =>
        this.#push(schedule.id, inProgress(schedule) ? Date.now() : schedule.nextAt),
      ),
    );
  }

  list(): Array<Schedule> {
    return this.#all().map(publicPart);
  }

  async add(schedule: NewSchedule): Promise<Schedule> {
    const kept: Kept = {
      ...schedule,
      id: crypto.randomUUID().slice(0, 8),
      run: INITIAL_SCHEDULE_RUN,
    };
    this.#sql.exec(
      "INSERT INTO schedules (id, schedule) VALUES (?, ?)",
      kept.id,
      JSON.stringify(kept),
    );
    await Promise.all([this.#push(kept.id, kept.nextAt), this.#publish()]);
    return publicPart(kept);
  }

  /** Queues one immediate run. The tool memo supplies the same id on replay, even after delivery or cancellation. */
  async command({ id, command, seconds, doing }: WakeCommand): Promise<void> {
    if (!this.#commands) {
      throw new Error("No support for background commands");
    }
    this.#sql.exec("CREATE TABLE IF NOT EXISTS bash_wakes (id TEXT PRIMARY KEY)");
    if (this.#sql.exec("INSERT OR IGNORE INTO bash_wakes VALUES (?)", id).rowsWritten === 0) {
      return;
    }
    const now = Date.now();
    // The page says that the agent waits until then, which is the latest that it hears of the command.
    const until = now + seconds * 1000;
    const kept: Kept = {
      id,
      time: { once: until },
      nextAt: until,
      message: doing || shortened(onOneLine(command), MAX_LABEL),
      script: command,
      run: requestScheduleRun({ id, resumeAt: until }),
      maxMinutes: seconds / 60,
      command: { seconds, output: "", ...(doing && { doing }) },
    };
    this.#sql.exec("INSERT INTO schedules (id, schedule) VALUES (?, ?)", id, JSON.stringify(kept));
    await Promise.all([this.#push(id, now), this.#publishQuietly()]);
  }

  deliveringCommand(id: string): boolean {
    const schedule = this.#get(id);
    return schedule?.command !== undefined && schedule.run.kind === "delivering";
  }

  /** Ends one schedule, or all of them, and a script it is running. The agent hears of a command that others ended. */
  async remove(id?: string, byAgent = false): Promise<Array<Schedule>> {
    const ended = this.#all().filter((one) => id === undefined || one.id === id);
    for (const schedule of ended) {
      this.#sql.exec("DELETE FROM schedules WHERE id = ?", schedule.id);
      if (schedule.command && !byAgent) {
        this.#commands?.cancelled(
          `The background command "${schedule.message}" (${schedule.id}) was cancelled before it ended.`,
        );
      }
    }
    const running = ended.flatMap((schedule) =>
      schedule.run.kind === "running" ? [schedule.run.scriptId] : [],
    );
    await Promise.all([
      ...ended.map(({ id: gone }) => this.lifecycleServices?.jobs.cancel(gone)),
      ...running.map((scriptId) => this.#machine.kill(scriptId)),
      this.#publish(),
    ]);
    if (running.length > 0) {
      await this.#rest();
    }
    return ended.map(publicPart);
  }

  /**
   * Has one run now, whatever its time says and also while it is paused. Refuses a fresh run already in progress,
   * and silently restarts one that is already overdue.
   */
  async run(id: string): Promise<RunScheduleResult> {
    const schedule = this.#get(id);
    if (schedule === undefined) {
      return "ended";
    }
    if (schedule.command) {
      return "running";
    }
    const now = Date.now();
    if (inProgress(schedule)) {
      if (!isMissed(publicPart(schedule), now)) {
        return "running";
      }
      if (schedule.run.kind === "delivering") {
        await this.#push(id, now);
        return "restarted";
      }
      const previousScript = schedule.run.kind === "running" ? schedule.run.scriptId : undefined;
      const time = "once" in schedule.time ? { once: now } : schedule.time;
      const run = requestScheduleRun({ id: crypto.randomUUID(), resumeAt: schedule.nextAt });
      this.#write({ ...schedule, time, nextAt: now, run });
      if (previousScript !== undefined) {
        await this.#killQuietly(id, previousScript);
      }
      await this.#push(id, now);
      await this.#publishQuietly();
      return "restarted";
    }
    const time = "once" in schedule.time ? { once: now } : schedule.time;
    const run = requestScheduleRun({ id: crypto.randomUUID(), resumeAt: schedule.nextAt });
    this.#write({ ...schedule, time, nextAt: now, run });
    await Promise.all([this.#push(id, now), this.#publishQuietly()]);
    return "started";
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
    if (!inProgress(schedule) && schedule.command === undefined) {
      if (!(await this.#canAct())) {
        return this.#holdOff(schedule);
      }
      if (schedule.isResting === true) {
        const { isResting: _isResting, ...awake } = schedule;
        this.#write(awake);
      }
    }
    if (schedule.run.kind === "delivering") {
      return this.#finish(schedule, schedule.run.end);
    }
    return schedule.run.kind === "running" ? this.#look(schedule) : this.#begin(schedule);
  }

  async onJobError({ job }: LifecycleJobContext, error: unknown): Promise<LifecycleJobOutcome> {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({ event: "schedule_failed", id: job.id, error: formatError(error) }),
    );
    const schedule = this.#get(job.id);
    if (schedule === undefined) {
      return undefined;
    }
    if (
      schedule.run.kind === "delivering" ||
      (!inProgress(schedule) && schedule.nextAt > Date.now())
    ) {
      return { rescheduleAt: Date.now() + LOST_RETRY_MS };
    }
    if (schedule.command && schedule.run.kind === "running") {
      const elapsed = Date.now() - schedule.run.startedAt;
      if (elapsed <= schedule.command.seconds * 1000 + OVERRUN_GRACE_MS) {
        return { rescheduleAt: Date.now() + LOOK_MS };
      }
      return this.#lose(schedule, formatError(error));
    }
    if (schedule.script !== undefined) {
      const exhausted = error instanceof Error && error.name === "JobAttemptsExhaustedError";
      return this.#lose(schedule, formatError(error), exhausted ? LOST_TRIES : 1);
    }
    return { rescheduleAt: Date.now() + LOST_RETRY_MS };
  }

  async #begin(snapshot: Kept): Promise<LifecycleJobOutcome> {
    const { id, script, maxMinutes } = snapshot;
    // Asked before the script runs: one that notes what it has reported would lose what is not passed on.
    const unanswered = snapshot.command ? [] : await this.#unanswered();
    const schedule = this.#current(snapshot);
    if (
      schedule === undefined ||
      schedule.run.kind === "delivering" ||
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
    const scriptId = `${id}.${crypto.randomUUID()}`;
    const started: Kept = {
      ...schedule,
      run: startScheduleRun(schedule.run, Date.now(), scriptId),
    };
    this.#write(started);
    await this.#publishQuietly();
    if (!this.#current(started)) {
      return undefined;
    }
    try {
      if (schedule.command) {
        await this.#machine.start(scriptId, script, schedule.command.seconds, true);
      } else {
        await this.#machine.start(scriptId, script, maxMinutes * 60);
      }
    } catch (error) {
      if (!schedule.command) {
        return this.#lose(started, formatError(error));
      }
      // The answer to a start can be lost while the command runs.
      if (this.#current(started)) {
        return this.#look(started, formatError(error));
      }
    }
    if (this.#current(started) === undefined) {
      await this.#machine.kill(scriptId);
      await this.#rest();
      return undefined;
    }
    return { rescheduleAt: Date.now() + FIRST_LOOK_MS };
  }

  async #look(schedule: Kept, notStarted?: string): Promise<LifecycleJobOutcome> {
    if (schedule.run.kind !== "running") {
      return undefined;
    }
    const { scriptId, startedAt } = schedule.run;
    let seen: ScriptEnd | "running" | "gone";
    if (schedule.command && this.#commands) {
      const status = await this.#commands.probe(scriptId);
      if (!this.#current(schedule)) {
        return undefined;
      }
      if (status === "gone") {
        return this.#lose(schedule, notStarted ?? "it or its machine was killed");
      }
      if (!status.running) {
        return this.#finish(schedule, {
          exitCode: status.exitCode,
          output: status.output,
          errors: "",
          durationMs: status.durationMs,
        });
      }
      if (status.output !== schedule.command.output) {
        schedule.command.output = status.output;
        this.#write(schedule);
      }
      seen = "running";
    } else {
      seen = await this.#machine.look(scriptId);
    }
    if (seen === "gone") {
      return this.#lose(schedule, "the sandbox stopped while it ran");
    }
    if (seen === "running") {
      const elapsed = Date.now() - startedAt;
      if (elapsed > schedule.maxMinutes * 60_000 + OVERRUN_GRACE_MS) {
        await this.#killQuietly(schedule.id, scriptId);
        return this.#finish(schedule, {
          exitCode: 124,
          output: schedule.command?.output ?? "",
          errors: schedule.command ? "" : "The script stayed running past its time limit.",
        });
      }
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
    const isNews =
      schedule.command !== undefined ||
      result === "woke" ||
      (result === "failed" && schedule.isFailing !== true);
    let current = schedule;
    if (isNews) {
      if (schedule.run.kind !== "delivering") {
        if (schedule.command && end && schedule.run.kind === "running") {
          end = { ...end, durationMs: end.durationMs ?? Date.now() - schedule.run.startedAt };
        }
        current = { ...schedule, run: beginScheduleDelivery(schedule.run, end) };
        this.#write(current);
      }
      if (current.command && end) {
        await this.#wake(`bash:${current.id}`, commandText(current, end));
        if (schedule.run.kind === "running") {
          await this.#commands?.forget(schedule.run.scriptId).catch((error: unknown) => {
            // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
            console.log(
              JSON.stringify({ event: "command_cleanup_failed", error: formatError(error) }),
            );
          });
        }
      } else {
        await this.#wake(
          `${messageId(current.id)}:${occurrence(current)}`,
          wakeText(publicPart(current), end),
        );
      }
    }
    const outcome = await this.#end(
      current,
      result,
      result === "failed" && end !== undefined ? whyFailed(end) : undefined,
    );
    if (!isNews) {
      await this.#rest();
    }
    return outcome;
  }

  /** Tries again after a run that ended with its machine, which says nothing about the script. */
  async #lose(snapshot: Kept, why: string, count = 1): Promise<LifecycleJobOutcome> {
    const schedule = this.#current(snapshot);
    if (schedule === undefined) {
      return undefined;
    }
    if (schedule.command) {
      return this.#finish(schedule, {
        exitCode: 1,
        output: schedule.command.output,
        errors: why,
      });
    }
    const next = loseScheduleRun(schedule.run, count, LOST_TRIES);
    if (next.kind === "retry") {
      this.#write({ ...schedule, run: next.run });
      await this.#publishQuietly();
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
      const requested = schedule.run.requested;
      this.#write({
        ...schedule,
        run: INITIAL_SCHEDULE_RUN,
        isFailing: result === "skipped" ? schedule.isFailing : result === "failed",
        nextAt: requested !== undefined ? Math.max(requested.resumeAt, nextAt) : nextAt,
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
      const list = this.list();
      const listed = JSON.stringify(list);
      if (listed !== this.#published) {
        await this.#changed(list);
        this.#published = listed;
      }
    } while (sent !== this.#revision);
    const current = id === undefined ? undefined : this.#get(id);
    return current === undefined || current.isPaused === true
      ? undefined
      : { rescheduleAt: current.nextAt };
  }

  async #holdOff(schedule: Kept): Promise<LifecycleJobOutcome> {
    if (schedule.isResting !== true) {
      this.#write({ ...schedule, isResting: true });
      await this.#rested?.(publicPart(schedule)).catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(
          JSON.stringify({ event: "schedule_rest_notice_failed", error: formatError(error) }),
        );
      });
    }
    return undefined;
  }

  async #killQuietly(id: string, scriptId: string): Promise<void> {
    await this.#machine.kill(scriptId).catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "schedule_kill_failed", id, error: formatError(error) }));
    });
  }

  async #publishQuietly(): Promise<void> {
    await this.#publish().catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "schedule_publish_failed", error: formatError(error) }));
    });
  }

  async #rest(): Promise<void> {
    if (this.#all().every(({ run }) => run.kind !== "running")) {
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
      sameScheduleRun(current.run, snapshot.run)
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
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this class writes these rows.
  const raw = JSON.parse(schedule) as Omit<Kept, "run"> & LegacyScheduleFields;
  const run = readScheduleRun(raw);
  const {
    requested: _requested,
    delivery: _delivery,
    startedAt: _startedAt,
    scriptId: _scriptId,
    lost: _lost,
    ...rest
  } = raw;
  return { ...rest, run };
}

const occurrence = ({ run, nextAt }: Kept) => scheduleOccurrence(run, nextAt);
const messageId = (id: string) => `schedule:${id}`;

function publicPart(kept: Kept): Schedule {
  const { id, name, time, message, script, nextAt, run, last, runs, isPaused, maxMinutes } = kept;
  const schedule: Schedule = { id, time, message, nextAt };
  if (name !== undefined) {
    schedule.name = name;
  }
  if ((run.kind === "running" || run.kind === "delivering") && run.startedAt !== undefined) {
    schedule.startedAt = run.startedAt;
  }
  if (kept.command !== undefined) {
    schedule.isCommand = true;
    if (kept.command.doing !== undefined) {
      schedule.doing = kept.command.doing;
    }
    schedule.maxMinutes = maxMinutes;
  } else if (script !== undefined) {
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

/** What the agent is told once its command is over. The page shows the first line as the title. */
function commandText({ id, message, command }: Kept, end: ScriptEnd): string {
  const after = `after ${Math.round((end.durationMs ?? 0) / 1000)} s`;
  const isLost = end.errors !== "";
  const how = isLost
    ? `was lost ${after}: ${end.errors}`
    : end.exitCode === 124 && (end.durationMs ?? 0) >= (command?.seconds ?? 0) * 1000
      ? `was ended ${after}, at its time limit (exit code 124)`
      : `ended ${after} with exit code ${end.exitCode}`;
  const printed = end.output.trim();
  return [
    `"${message}" ${how}.`,
    `This is your background command ${id}.${isLost ? " It may have run in part, and was not started again." : ""}`,
    printed === ""
      ? `It printed nothing${isLost ? " that was kept" : ""}.`
      : `${isLost ? "The last that was kept of its output" : "The end of its output"}:\n\n${printed}`,
  ].join("\n\n");
}
