import { DurableObject, exports } from "cloudflare:workers";
import { controlNameForOwner } from "./auth";
import { formatError } from "./parse";
import { monthOf, nextRun, RETRY_READ_BYTES, retryTime } from "./job-spec";
import { deadline, watchReport } from "./job-watch";
import type { Cursor, Finished } from "./job-watch";
import type { JobSpec } from "./job-spec";
import { KB_OBJECT, KB_TARBALL } from "./sandbox";
import {
  activeJobRun,
  containerStopReasonOf,
  DEFER_EXIT,
  isJobRunRunning,
  isWaitingForRetry,
  jobNextRunAt,
  nextJobAlarm,
  readJobLifecycle,
  transitionJobLifecycle,
  writeJobLifecycle,
} from "./job-lifecycle";
import type { ActiveJobRun, JobLifecycle, JobLifecycleEvent, JobOutcome } from "./job-lifecycle";
import { isStarting, pollDelay } from "./job-poll";

export type { JobOutcome } from "./job-lifecycle";

export type JobRun = {
  id: string;
  startedAt: number;
  endedAt: number;
  outcome: JobOutcome;
  exitCode?: number;
  /** The end of its log. */
  tail: string;
};

export type JobStatus = {
  spec: JobSpec;
  deleting?: true;
  running?: { id: string; startedAt: number };
  nextRunAt?: number;
  hoursThisMonth: number;
  runs: Array<JobRun>;
  disk?: SavedDisk;
};

// agent-default (not a user rule): 2026-12-24 — how soon a job is looked at again when its run could not be.
const POLL_MS = 15_000;
const RETRY_FILE = "/run/job/retry-at-ms";
// agent-default (not a user rule): 2026-12-23 — how long the container outlives this object's last look at it.
const INACTIVITY_MS = 30 * 60_000;
// agent-default (not a user rule): 2026-12-23 — a run whose container Cloudflare stopped is tried again once, this soon.
const RETRY_LOST_MS = 5 * 60_000;
// agent-default (not a user rule): 2026-12-23 — runs kept, with their logs.
const KEPT_RUNS = 200;
// agent-default (not a user rule): 2026-12-24 — a kept disk starts again from empty this often, so nothing piles up on it.
const DISK_LIFE_MS = 7 * 24 * 60 * 60_000;
// agent-default (not a user rule): 2026-12-29 — how long saving a disk waits for Cloudflare to finish saving the last one.
const SAVE_WAIT_MS = 2 * 60_000;
const SAVE_RETRY_MS = 2000;
const TAIL_BYTES = 4000;
const CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

/** The disk a job's last successful run left. Only the image it was made from can start with it. */
type SavedDisk = {
  snapshot: string;
  image: string;
  /** When the first run on this disk started, with an empty one. */
  emptyAt: number;
  savedAt: number;
  saveMs: number;
};

type RunRow = {
  id: string;
  started_at: number;
  ended_at: number;
  outcome: JobOutcome;
  exit_code: number | null;
  tail: string;
};

/** One owner's scheduled job: runs a command in a container of its own when it is due, never two at once. */
export class Job extends DurableObject<Env> {
  #watched: string | undefined;
  #removing: Promise<boolean | undefined> | undefined;
  #finishing: { id: string; done: Promise<void> } | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { container } = ctx;
    if (container?.running === true) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_MS));
    }
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, outcome TEXT NOT NULL,
      exit_code INTEGER, tail TEXT NOT NULL)`);
  }

  async configure(owner: string, spec: JobSpec): Promise<JobStatus | { error: string }> {
    if (this.#deleting()) {
      return { error: "job is being deleted" };
    }
    if (spec.knowledgeBase !== undefined && owner !== this.env.OWNER) {
      return { error: "only the primary owner can publish the knowledge base" };
    }
    this.#apply({
      kind: "configure",
      owner,
      spec,
      ...(spec.enabled && { nextRunAt: nextRun(spec.schedule, Date.now()) }),
    });
    await this.#setAlarm();
    return this.#status(spec);
  }

  status(): JobStatus | undefined {
    const spec = this.#spec();
    return spec === undefined ? undefined : this.#status(spec);
  }

  /** Only the receipts needed for an owner's watch. No commands, credentials or logs. */
  review(cursor: Cursor) {
    const state = this.#state();
    if (state.kind === "unconfigured") {
      return undefined;
    }
    const active = activeJobRun(state);
    const runs = this.ctx.storage.sql
      .exec<Finished>(
        `SELECT id, ended_at AS endedAt, outcome, exit_code AS exitCode FROM runs
       WHERE rowid >= COALESCE((SELECT rowid FROM runs WHERE id = ?1), 0)
         AND (id = ?1 OR rowid = (SELECT MAX(rowid) FROM runs) OR outcome NOT IN ('done','stopped','deferred'))
       ORDER BY rowid`,
        cursor.after ?? null,
      )
      .toArray();
    return watchReport(
      {
        enabled: state.spec.enabled,
        nextRunAt: jobNextRunAt(state),
        runningUntil: active === undefined ? undefined : deadline(active),
        lostThrough: this.ctx.storage.kv.get<number>("lostThrough"),
        runs,
      },
      cursor,
    );
  }

  /** Starts a run now, also of a job that is not enabled. */
  async runNow(): Promise<{ id?: string; error?: string }> {
    const state = this.#state();
    if (state.kind === "unconfigured") {
      return { error: "no such job" };
    }
    if (state.kind === "deleting") {
      return { error: "job is being deleted" };
    }
    if (state.run.kind !== "idle") {
      return { error: "already running" };
    }
    if (isWaitingForRetry(state)) {
      return { error: "waiting for a retry; stop it before starting another run" };
    }
    // Set first, so a run that fails to start is still looked at.
    await this.ctx.storage.setAlarm(Date.now() + POLL_MS);
    const id = await this.#begin(state.spec);
    await this.#setAlarm();
    return id === undefined ? { error: "this month's hours are used up" } : { id };
  }

  async stopRun(): Promise<boolean> {
    const state = this.#state();
    const run = activeJobRun(state);
    const cancelled = isWaitingForRetry(state);
    if (run === undefined && !cancelled) {
      return false;
    }
    const nextRunAt =
      state.kind === "configured" && state.spec.enabled
        ? nextRun(state.spec.schedule, Date.now())
        : undefined;
    const next = this.#apply({
      kind: "requestStop",
      now: Date.now(),
      ...(nextRunAt !== undefined && { nextRunAt }),
    });
    const stopping = activeJobRun(next);
    if (stopping !== undefined) {
      await this.#finish(stopping, "stopped");
    }
    await this.#setAlarm();
    return true;
  }

  /** True when removed, false while cleanup will retry, undefined if the job was not configured. */
  remove(): Promise<boolean | undefined> {
    return (this.#removing ??= this.#remove().finally(() => {
      this.#removing = undefined;
    }));
  }

  async #remove(): Promise<boolean | undefined> {
    const state = this.#state();
    if (state.kind === "unconfigured") {
      return undefined;
    }
    const { owner, spec } = state;
    const { kv, sql } = this.ctx.storage;
    this.#apply({ kind: "beginDelete" });
    await this.#setAlarm();
    try {
      await this.stopRun();
      for (const { id } of sql.exec<{ id: string }>("SELECT id FROM runs").toArray()) {
        await this.env.FILES.delete(this.#logKey(id));
        sql.exec("DELETE FROM runs WHERE id = ?", id);
      }
      const control = exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER));
      await control.removeJob(spec.name);
    } catch (error) {
      this.#report("job_removal_failed", { error: formatError(error) });
      await this.#setAlarm();
      return false;
    }
    kv.put("lostThrough", Date.now());
    kv.delete("disk");
    this.#apply({ kind: "completeDelete" });
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /** A run's whole log: from its container while it runs, from R2 afterwards. */
  async log(runId?: string): Promise<Response | undefined> {
    const run = this.#active();
    if (run !== undefined && (runId === undefined || runId === run.id)) {
      const proc = await this.#container().exec(["sh", "-c", "cat /run/job/log 2>/dev/null"]);
      return new Response(proc.stdout);
    }
    const id = runId ?? this.#runs()[0]?.id;
    const object = id === undefined ? null : await this.env.FILES.get(this.#logKey(id));
    return object === null ? undefined : new Response(object.body);
  }

  override async alarm(): Promise<void> {
    const state = this.#state();
    if (state.kind === "deleting") {
      await this.remove();
      return;
    }
    const run = activeJobRun(state);
    // Cloudflare gives up on an alarm that keeps failing, which would end the schedule.
    await this.ctx.storage.setAlarm(
      Date.now() + (run === undefined ? POLL_MS : pollDelay(Date.now() - run.startedAt)),
    );
    try {
      if (run !== undefined) {
        await this.#check(run);
      } else if (state.kind === "configured" && state.spec.enabled) {
        const due = jobNextRunAt(state);
        if (due !== undefined && due <= Date.now()) {
          this.#apply({
            kind: "advanceSchedule",
            nextRunAt: nextRun(state.spec.schedule, Date.now()),
          });
          await this.#begin(state.spec);
        }
      }
    } catch (error) {
      this.#report("job_check_failed", { error: formatError(error) });
      return;
    }
    await this.#setAlarm();
  }

  async #begin(spec: JobSpec): Promise<string | undefined> {
    const now = Date.now();
    const stamp = new Date(now).toISOString().replaceAll(/[:.]/g, "-");
    const taken = this.ctx.storage.sql.exec("SELECT id FROM runs WHERE id = ?", stamp).toArray();
    const id = taken.length === 0 ? stamp : `${stamp}-${crypto.randomUUID()}`;
    if (this.#hours(monthOf(now)) >= spec.maxHoursPerMonth) {
      this.#record({ id, startedAt: now, endedAt: now, outcome: "over budget", tail: "" });
      return undefined;
    }
    this.#apply({ kind: "beginRun", id, spec, now });
    const container = this.#container();
    if (container.running) {
      await container.destroy("left over from an earlier run");
      if (!this.#running(id)) {
        return id;
      }
    }
    const egress = exports.JobEgress({
      props: {
        owner: this.#owner(),
        job: spec.name,
        allowedDomains: spec.allowedDomains,
        credentials: spec.credentials,
      },
    });
    await container.interceptAllOutboundHttp(egress);
    await container.interceptOutboundHttps("*", egress);
    if (!this.#running(id)) {
      return id;
    }
    const image = container.images["jobs"];
    if (image === undefined) {
      throw new Error("The jobs image is not bound");
    }
    const commandEnv = { ...spec.env };
    if (spec.enabled) {
      commandEnv["JOB_RETRY_AT_MS_FILE"] = RETRY_FILE;
    } else {
      delete commandEnv["JOB_RETRY_AT_MS_FILE"];
    }
    const options = {
      instance: spec.size,
      // Only what the interceptors above pass on.
      enableInternet: false,
      entrypoint: ["/usr/local/bin/run-job"],
      env: {
        HOME: "/root",
        LANG: "C.UTF-8",
        PYTHONUNBUFFERED: "1",
        GIT_TERMINAL_PROMPT: "0",
        SSL_CERT_FILE: CA_BUNDLE,
        REQUESTS_CA_BUNDLE: CA_BUNDLE,
        AWS_CA_BUNDLE: CA_BUNDLE,
        ...commandEnv,
        JOB_COMMAND: spec.command,
        JOB_SECONDS: String(spec.maxMinutes * 60),
      },
    };
    const disk = spec.keepDisk === true ? this.ctx.storage.kv.get<SavedDisk>("disk") : undefined;
    let restored = false;
    if (disk?.image === image && now - disk.emptyAt < DISK_LIFE_MS) {
      const startedAt = Date.now();
      try {
        container.start({ ...options, containerSnapshot: { id: disk.snapshot } });
        await this.#read(["true"]);
        if (!this.#running(id)) {
          return id;
        }
        restored = true;
        this.#report("job_disk_restored", { run: id, ms: Date.now() - startedAt });
      } catch (error) {
        if (!this.#running(id)) {
          return id;
        }
        this.#report("job_disk_lost", { run: id, error: formatError(error) });
        this.ctx.storage.kv.delete("disk");
        if (container.running) {
          await container.destroy("could not start from the saved disk");
          if (!this.#running(id)) {
            return id;
          }
        }
      }
    }
    if (!restored) {
      container.start({ ...options, image });
    }
    const emptyAt = restored && disk !== undefined ? disk.emptyAt : now;
    this.#apply({ kind: "markDiskReady", id, emptyAt });
    await container.setInactivityTimeout(INACTIVITY_MS);
    if (!this.#running(id)) {
      return id;
    }
    this.#watch(id);
    this.#report("job_started", { run: id });
    return id;
  }

  /** Notes why the container stops. Watching also keeps this object, and so the container, from being let go. */
  #watch(id: string): void {
    if (this.#watched === id) {
      return;
    }
    this.#watched = id;
    this.ctx.waitUntil(
      this.#container()
        .monitor()
        .then(
          () => "the container exited",
          (error: unknown) => formatError(error),
        )
        .then((reason) => {
          this.#watched = undefined;
          if (this.#active()?.id === id) {
            this.#apply({ kind: "containerStopped", id, reason });
            this.#report("job_container_stopped", { run: id, reason });
          }
        }),
    );
  }

  async #check(run: ActiveJobRun): Promise<void> {
    if (run.kind === "stopping") {
      await this.#finish(run, "stopped");
      return;
    }
    if (run.kind === "deferring") {
      await this.#finish(run, "deferred", DEFER_EXIT);
      return;
    }
    if (run.kind === "closing") {
      await this.#finish(run, run.outcome, run.exitCode);
      return;
    }
    const container = this.#container();
    if (
      !container.running &&
      isStarting(Date.now() - run.startedAt, run.containerStopped !== undefined)
    ) {
      return;
    }
    if (!container.running) {
      const lostBefore = this.#runs()[0]?.outcome === "lost";
      await this.#finish(
        run,
        "lost",
        undefined,
        lostBefore ? undefined : Date.now() + RETRY_LOST_MS,
      );
      return;
    }
    if (Date.now() > deadline(run)) {
      await this.#finish(run, "timed out");
      return;
    }
    await container.setInactivityTimeout(INACTIVITY_MS);
    this.#watch(run.id);
    const exit = await this.#read(["sh", "-c", "cat /run/job/exit 2>/dev/null || true"]);
    if (!this.#running(run.id) || exit.trim() === "") {
      return;
    }
    const exitCode = Number(exit.trim());
    if (exitCode === DEFER_EXIT && run.spec.enabled) {
      const marker = await this.#read(["head", "-c", String(RETRY_READ_BYTES), RETRY_FILE]);
      if (!this.#running(run.id)) {
        return;
      }
      const at = retryTime(marker, run.startedAt);
      if (at !== undefined && this.#spec()?.enabled === true) {
        const next = this.#apply({ kind: "deferRun", id: run.id, retryAt: at, now: Date.now() });
        const deferred = activeJobRun(next);
        if (deferred !== undefined) {
          await this.#finish(deferred, "deferred", DEFER_EXIT);
        }
        return;
      }
    }
    if (exitCode === 0 && run.spec.knowledgeBase !== undefined) {
      await this.#publishKnowledgeBase(run.spec.knowledgeBase);
    }
    const outcome =
      exitCode === 0 ? "done" : exitCode === 124 || exitCode === 137 ? "timed out" : "failed";
    await this.#finish(run, outcome, exitCode);
  }

  /** A run started on the jobs image from before images may still publish a tarball. */
  async #publishKnowledgeBase(path: string): Promise<void> {
    if (this.#owner() !== this.env.OWNER) {
      throw new Error("Only the primary owner can publish the knowledge base");
    }
    const isImage = (await this.#read(["head", "-c", "4", path])) === "hsqs";
    await this.#store(path, (body) => this.env.KB.put(isImage ? KB_OBJECT : KB_TARBALL, body));
  }

  async #finish(
    run: ActiveJobRun,
    outcome: JobOutcome,
    exitCode?: number,
    retryLostAt?: number,
  ): Promise<void> {
    if (this.#finishing?.id === run.id) {
      return this.#finishing.done;
    }
    if (this.#active()?.id !== run.id) {
      return;
    }
    const done = this.#close(run, outcome, exitCode, retryLostAt).finally(() => {
      if (this.#finishing?.id === run.id) {
        this.#finishing = undefined;
      }
    });
    this.#finishing = { id: run.id, done };
    return done;
  }

  async #close(
    run: ActiveJobRun,
    outcome: JobOutcome,
    exitCode?: number,
    retryLostAt?: number,
  ): Promise<void> {
    const container = this.#container();
    let tail =
      run.kind === "closing"
        ? run.tail
        : outcome === "lost"
          ? (containerStopReasonOf(run) ?? "")
          : "";
    if (container.running && run.kind !== "closing") {
      try {
        const log = "/run/job/log";
        tail = await this.#read(["sh", "-c", `tail -c ${TAIL_BYTES} ${log} 2>/dev/null || true`]);
        await this.#store(log, (body) => this.env.FILES.put(this.#logKey(run.id), body));
      } catch (error) {
        this.#report("job_log_failed", { run: run.id, error: formatError(error) });
      }
      if (outcome === "done" && run.spec.keepDisk === true) {
        await this.#saveDisk(run);
      } else if (outcome === "failed" || outcome === "timed out") {
        // The disk may be why.
        this.ctx.storage.kv.delete("disk");
      }
    }
    let endedAt = run.kind === "closing" ? run.at : undefined;
    if (container.running) {
      const closing = this.#active();
      if (closing?.id !== run.id) {
        return;
      }
      this.#apply({
        kind: "beginClose",
        id: run.id,
        outcome,
        ...(exitCode !== undefined && { exitCode }),
        tail,
        at: Date.now(),
      });
      await container.destroy(`run ${outcome}`);
      endedAt = Date.now();
    }
    const active = this.#active();
    if (active?.id !== run.id) {
      return;
    }
    const finalOutcome: JobOutcome =
      active.kind === "closing"
        ? active.outcome
        : active.kind === "stopping"
          ? "stopped"
          : active.kind === "deferring"
            ? "deferred"
            : outcome;
    const finalExitCode =
      active.kind === "closing"
        ? active.exitCode
        : active.kind === "stopping"
          ? undefined
          : active.kind === "deferring"
            ? DEFER_EXIT
            : exitCode;
    const recordedAt =
      active.kind === "closing"
        ? (endedAt ?? active.at)
        : active.kind === "stopping"
          ? active.stoppedAt
          : active.kind === "deferring"
            ? active.deferredAt
            : (endedAt ?? Date.now());
    const ended: JobRun = {
      id: run.id,
      startedAt: run.startedAt,
      endedAt: Math.max(run.startedAt, recordedAt),
      outcome: finalOutcome,
      tail,
    };
    if (finalExitCode !== undefined) {
      ended.exitCode = finalExitCode;
    }
    this.#record(ended);
    this.#apply({
      kind: "finishRun",
      id: run.id,
      ...(finalOutcome === "lost" && retryLostAt !== undefined && { retryLostAt }),
    });
    await this.#prune();
  }

  /** A failure only costs the next run its head start: it starts empty, not from an older disk. */
  async #saveDisk(run: ActiveJobRun): Promise<void> {
    this.ctx.storage.kv.delete("disk");
    const image = this.#container().images["jobs"];
    const startedAt = Date.now();
    try {
      await this.#read(["sync"]);
      const { id } = await this.#snapshot(`job-${startedAt}`);
      if (image !== undefined) {
        const saved: SavedDisk = {
          snapshot: id,
          image,
          emptyAt: run.emptyAt ?? run.startedAt,
          savedAt: Date.now(),
          saveMs: Date.now() - startedAt,
        };
        this.ctx.storage.kv.put("disk", saved);
        this.#report("job_disk_saved", { run: run.id, ms: saved.saveMs });
      }
    } catch (error) {
      this.#report("job_disk_not_saved", { run: run.id, error: formatError(error) });
    }
  }

  async #snapshot(name: string): Promise<ContainerSnapshot> {
    const since = Date.now();
    for (;;) {
      try {
        return await this.#container().snapshotContainer({ name });
      } catch (error) {
        // Cloudflare refuses a snapshot while it finishes the container's last one, after the call that made it returned.
        const busy =
          error instanceof Error && error.message.includes("snapshot is already in progress");
        if (!busy || Date.now() - since >= SAVE_WAIT_MS) {
          throw error;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, SAVE_RETRY_MS);
        });
      }
    }
  }

  #record(run: JobRun): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO runs (id, started_at, ended_at, outcome, exit_code, tail) VALUES (?, ?, ?, ?, ?, ?)",
      run.id,
      run.startedAt,
      run.endedAt,
      run.outcome,
      run.exitCode ?? null,
      run.tail,
    );
    const event =
      run.outcome === "deferred"
        ? "job_deferred"
        : run.outcome === "done"
          ? "job_done"
          : "job_failed";
    this.#report(event, {
      run: run.id,
      outcome: run.outcome,
      seconds: Math.round((run.endedAt - run.startedAt) / 1000),
    });
  }

  async #prune(): Promise<void> {
    // A month of runs is always kept, as its hours count towards the limit.
    const old = this.ctx.storage.sql
      .exec<{ id: string; ended_at: number }>(
        "SELECT id, ended_at FROM runs WHERE started_at < ? ORDER BY started_at DESC LIMIT -1 OFFSET ?",
        Date.now() - 32 * 24 * 60 * 60_000,
        KEPT_RUNS,
      )
      .toArray();
    for (const { id, ended_at } of old) {
      await this.env.FILES.delete(this.#logKey(id));
      const previous = this.ctx.storage.kv.get<number>("lostThrough") ?? 0;
      this.ctx.storage.kv.put("lostThrough", Math.max(previous, ended_at));
      this.ctx.storage.sql.exec("DELETE FROM runs WHERE id = ?", id);
    }
  }

  /** Streams a file out of the container; R2 needs its length up front. */
  async #store(
    path: string,
    put: (body: ReadableStream) => Promise<R2Object | null>,
  ): Promise<void> {
    const size = Number(await this.#read(["stat", "-c", "%s", path]));
    if (!Number.isInteger(size) || size <= 0) {
      throw new Error(`${path} is missing or empty`);
    }
    const proc = await this.#container().exec(["cat", path]);
    if (proc.stdout === null) {
      throw new Error("Container exec did not expose stdout");
    }
    await put(proc.stdout.pipeThrough(new FixedLengthStream(size)));
  }

  async #read(command: Array<string>): Promise<string> {
    const proc = await this.#container().exec(command);
    return new TextDecoder().decode((await proc.output()).stdout);
  }

  #state(): JobLifecycle {
    return readJobLifecycle(this.ctx.storage.kv);
  }

  #apply(event: JobLifecycleEvent): JobLifecycle {
    const next = transitionJobLifecycle(this.#state(), event);
    writeJobLifecycle(this.ctx.storage.kv, next);
    return next;
  }

  #deleting(): boolean {
    return this.#state().kind === "deleting";
  }

  async #setAlarm(): Promise<void> {
    const at = nextJobAlarm(this.#state(), Date.now(), POLL_MS);
    if (at === undefined) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(at);
    }
  }

  #status(spec: JobSpec): JobStatus {
    const state = this.#state();
    const status: JobStatus = {
      spec,
      ...(state.kind === "deleting" && { deleting: true }),
      hoursThisMonth: this.#hours(monthOf(Date.now())),
      runs: this.#runs(),
    };
    const active = activeJobRun(state);
    if (active !== undefined) {
      status.running = { id: active.id, startedAt: active.startedAt };
    }
    const disk = this.ctx.storage.kv.get<SavedDisk>("disk");
    if (disk !== undefined) {
      status.disk = disk;
    }
    const nextRunAt = jobNextRunAt(state);
    if (nextRunAt !== undefined) {
      status.nextRunAt = nextRunAt;
    }
    return status;
  }

  #runs(): Array<JobRun> {
    return this.ctx.storage.sql
      .exec<RunRow>("SELECT * FROM runs ORDER BY rowid DESC LIMIT 20")
      .toArray()
      .map((row) => {
        const run: JobRun = {
          id: row.id,
          startedAt: row.started_at,
          endedAt: row.ended_at,
          outcome: row.outcome,
          tail: row.tail,
        };
        if (row.exit_code !== null) {
          run.exitCode = row.exit_code;
        }
        return run;
      });
  }

  #hours(month: string): number {
    const first = new Date(`${month}-01T00:00:00Z`);
    const { ms } = this.ctx.storage.sql
      .exec<{ ms: number }>(
        "SELECT COALESCE(SUM(ended_at - started_at), 0) AS ms FROM runs WHERE started_at >= ? AND started_at < ?",
        first.getTime(),
        Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1),
      )
      .one();
    return ms / 3_600_000;
  }

  #report(event: string, details: Record<string, string | number>): void {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({ event, owner: this.#owner(), job: this.#spec()?.name, ...details }),
    );
  }

  #logKey(runId: string): string {
    return `jobs/${this.#owner()}/${this.#spec()?.name ?? "unknown"}/${runId}.log`;
  }

  #owner(): string {
    const state = this.#state();
    if (state.kind === "unconfigured") {
      throw new Error("This job is not configured");
    }
    return state.owner;
  }

  #spec(): JobSpec | undefined {
    const state = this.#state();
    return state.kind === "unconfigured" ? undefined : state.spec;
  }

  #running(id: string): boolean {
    return isJobRunRunning(this.#state(), id);
  }

  #active(): ActiveJobRun | undefined {
    return activeJobRun(this.#state());
  }

  #container(): Container {
    if (this.ctx.container === undefined) {
      throw new Error("No container is configured for jobs");
    }
    return this.ctx.container;
  }
}
