import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { checkJob, jobWatchHealthOf } from "./job-watch";
import type { Cursor, JobWatch, watchReport } from "./job-watch";
import { SLACK_MAX_CHUNK_CHARS } from "./slack";

const PREFIX = "watch-job:";
// agent-default (not a user rule): 2026-12-24 — keep the existing ten-minute watchdog interval.
const INTERVAL = 10 * 60_000;

type Kept = { generation: string; watch: JobWatch };
type Options = {
  storage: DurableObjectStorage;
  read: (name: string, cursor: Cursor) => Promise<ReturnType<typeof watchReport> | undefined>;
  send: (text: string, signal: AbortSignal, active: () => boolean) => Promise<void>;
  report: (name: string, complete: boolean) => void;
};

/** One expectation per job, independent of its registration, schedule and container. */
export class JobWatches extends LifecycleCapability {
  readonly #options: Options;

  constructor(options: Options) {
    super("job-watches");
    this.#options = options;
    options.storage.sql.exec(`CREATE TABLE IF NOT EXISTS job_notices (
      generation TEXT NOT NULL, notice TEXT NOT NULL, observed INTEGER NOT NULL,
      PRIMARY KEY (generation,notice))`);
  }

  override async onStart(): Promise<void> {
    for (const { name } of this.list()) {
      await this.add(name);
    }
  }

  list() {
    const { kv, sql } = this.#options.storage;
    return Array.from(kv.list<Kept>({ prefix: PREFIX }), ([key, { generation, watch }]) => {
      const health = jobWatchHealthOf(watch);
      const problem =
        health.kind === "incident"
          ? health.problem
          : health.kind === "unreadable"
            ? health.prior?.problem
            : undefined;
      return {
        name: key.slice(PREFIX.length),
        checkedAt: watch.checkedAt,
        lastRun: watch.after,
        problem,
        unreadable: health.kind === "unreadable" ? health.count : 0,
        awaitingDelivery: !sql
          .exec("SELECT 1 FROM job_notices WHERE generation = ? LIMIT 1", generation)
          .next().done,
      };
    });
  }

  async add(name: string): Promise<void> {
    const id = PREFIX + name;
    const { kv } = this.#options.storage;
    if (kv.get(id) === undefined) {
      kv.put(id, { generation: crypto.randomUUID(), watch: { since: Date.now() } } satisfies Kept);
    }
    const { jobs } = this.lifecycle;
    if (jobs.get(id) === undefined) {
      await jobs.push({
        id,
        fn: "check",
        time: Date.now(),
        singleflight: true,
        hungTimeoutSeconds: INTERVAL / 1000,
      });
    }
  }

  async remove(name: string): Promise<void> {
    const id = PREFIX + name;
    const { kv, sql } = this.#options.storage;
    const kept = kv.get<Kept>(id);
    if (kept !== undefined) {
      kv.delete(id);
      sql.exec("DELETE FROM job_notices WHERE generation = ?", kept.generation);
    }
    await this.lifecycle.jobs.cancel(id);
  }

  async onJob({ job }: LifecycleJobContext): Promise<LifecycleJobOutcome> {
    const { storage, read, report } = this.#options;
    const kept = storage.kv.get<Kept>(job.id);
    if (kept === undefined) {
      return undefined;
    }
    const { generation } = kept;
    const name = job.id.slice(PREFIX.length);
    const active = () => storage.kv.get<Kept>(job.id)?.generation === generation;
    const now = Date.now();
    let complete: boolean;
    try {
      complete = await checkJob({
        name,
        watch: kept.watch,
        now,
        read: (cursor) => read(name, cursor),
        save: (watch, notices) => {
          if (!active()) {
            return;
          }
          storage.transactionSync(() => {
            for (const notice of notices) {
              storage.sql.exec(
                "INSERT OR IGNORE INTO job_notices (generation,notice,observed) VALUES (?,?,?)",
                generation,
                notice,
                now,
              );
            }
            storage.kv.put(job.id, { generation, watch });
          });
        },
        deliver: (signal) => this.#deliver(generation, signal, active),
      });
    } catch {
      // The Lifecycle queue removes a failed job after its last attempt. Leave the watch armed.
      complete = false;
    }
    if (!active()) {
      return undefined;
    }
    report(name, complete);
    return { rescheduleAt: Date.now() + INTERVAL };
  }

  async #deliver(generation: string, signal: AbortSignal, active: () => boolean): Promise<void> {
    const {
      storage: { sql },
      send,
    } = this.#options;
    for (;;) {
      signal.throwIfAborted();
      let text = "";
      let last;
      for (const row of sql.exec<{ id: number; notice: string; observed: number }>(
        "SELECT rowid AS id, notice, observed FROM job_notices WHERE generation = ? ORDER BY rowid",
        generation,
      )) {
        const line = `${new Date(row.observed).toISOString()}: ${row.notice}`;
        if (text !== "" && text.length + line.length + 1 > SLACK_MAX_CHUNK_CHARS) {
          break;
        }
        text += text === "" ? line : `\n${line}`;
        last = row.id;
      }
      if (last === undefined) {
        return;
      }
      await send(text, signal, active);
      signal.throwIfAborted();
      sql.exec("DELETE FROM job_notices WHERE generation = ? AND rowid <= ?", generation, last);
    }
  }
}
