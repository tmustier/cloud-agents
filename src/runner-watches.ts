import { watchFilter } from "./sql";
import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";
import type { Sql } from "./sql";

// agent-default (not a user rule): 2026-12-29 — retry an interrupted delivery, not a runner that's offline.
const RETRY_MS = 5000;

type Row = { id: string; agent_id: string; runner: string; message: string };

export type RunnerWatchWakeDecision =
  | { readonly kind: "skip"; readonly reason: "missing" | "offline" | "cancelled" }
  | {
      readonly kind: "deliver";
      readonly id: string;
      readonly agentId: string;
      readonly runner: string;
      readonly text: string;
    };

/** Pure decision for a runner-watch wake attempt across the async online probe. */
export function decideRunnerWatchWake(
  before: Row | undefined,
  isOnline: boolean,
  after: Row | undefined,
): RunnerWatchWakeDecision {
  if (before === undefined) {
    return { kind: "skip", reason: "missing" };
  }
  if (!isOnline) {
    return { kind: "skip", reason: "offline" };
  }
  if (after === undefined || after.id !== before.id) {
    return { kind: "skip", reason: "cancelled" };
  }
  return {
    kind: "deliver",
    id: after.id,
    agentId: after.agent_id,
    runner: after.runner,
    text: `Runner ${after.runner} is online and its helper answers.\n${after.message}`.trimEnd(),
  };
}

export class RunnerWatches extends LifecycleCapability {
  readonly #changed: ((id: string) => void) | undefined;
  readonly #sql: Sql;
  readonly #online: (runner: string) => Promise<boolean>;
  readonly #hear: (agent: string, id: string, text: string) => Promise<void>;

  constructor(
    sql: Sql,
    online: (runner: string) => Promise<boolean>,
    hear: (agent: string, id: string, text: string) => Promise<void>,
    changed?: (id: string) => void,
  ) {
    super("runner-watches");
    this.#changed = changed;
    this.#sql = sql;
    this.#online = online;
    this.#hear = hear;
    sql.exec(`CREATE TABLE IF NOT EXISTS runner_watches (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, runner TEXT NOT NULL, message TEXT NOT NULL,
      UNIQUE(agent_id, runner))`);
  }

  all(agents?: string | ReadonlyArray<string>) {
    const { where, values } = watchFilter(agents);
    return this.#sql
      .exec<Omit<Row, "message">>(
        `SELECT id, agent_id, runner FROM runner_watches ${where} ORDER BY rowid`,
        ...values,
      )
      .toArray()
      .map(({ id, agent_id: agentId, runner }) => ({
        id,
        agentId,
        runner,
        url: `runner:${runner}`,
      }));
  }

  async add(agent: string, runner: string, id: string, message: string): Promise<void> {
    this.#sql.exec(
      `INSERT INTO runner_watches (id, agent_id, runner, message) VALUES (?, ?, ?, ?)
      ON CONFLICT(agent_id, runner) DO UPDATE SET message = excluded.message`,
      id,
      agent,
      runner,
      message,
    );
    this.#changed?.(agent);
    await this.check(runner, agent);
  }

  remove(agent: string, url?: string) {
    const ended = this.all(agent).filter((watch) => url === undefined || url === watch.url);
    for (const { id } of ended) {
      this.#forget(id, agent);
    }
    return ended;
  }

  #forget(id: string, agent: string): void {
    const removed = this.#sql
      .exec<{ id: string }>("DELETE FROM runner_watches WHERE id = ? RETURNING id", id)
      .toArray();
    if (removed.length > 0) {
      this.#changed?.(agent);
    }
  }

  async check(runner: string, agent?: string): Promise<void> {
    for (const watch of this.all(agent)) {
      if (watch.runner === runner) {
        await this.lifecycle.jobs.push({
          id: watch.id,
          fn: "wake",
          time: Date.now(),
          singleflight: true,
        });
      }
    }
  }

  #get(id: string) {
    return this.#sql.exec<Row>("SELECT * FROM runner_watches WHERE id = ?", id).toArray()[0];
  }

  async onJob({ job }: LifecycleJobContext): Promise<LifecycleJobOutcome> {
    const before = this.#get(job.id);
    if (before === undefined) {
      return undefined;
    }
    const isOnline = await this.#online(before.runner);
    const decision = decideRunnerWatchWake(before, isOnline, this.#get(job.id));
    if (decision.kind === "deliver") {
      await this.#hear(decision.agentId, decision.id, decision.text);
      this.#forget(decision.id, decision.agentId);
    }
    return undefined;
  }

  onJobError({ job }: LifecycleJobContext, error: unknown): LifecycleJobOutcome {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.error(
      JSON.stringify({ event: "runner_wake_failed", id: job.id, error: formatError(error) }),
    );
    return { rescheduleAt: Date.now() + RETRY_MS };
  }
}
