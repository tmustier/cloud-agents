import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import { BACKUPS_KEPT_MS } from "./agent-rows";
import { formatError, isJsonObject } from "./parse";
import type { Sql } from "./sql";

const COOLING = "image-cooling";
const PROGRESS = "imageCooling";
// agent-default (not a user rule): 2026-12-30 — a busy agent keeps the code from before a release for up to an hour,
// which lacks `coolImages`: tried again after half an hour, three times.
const RETRY_MS = 30 * 60_000;
const TRIES = 3;

type Progress = { agentId: string; failed?: number } | "done";

export type CoolingAgents = {
  /** Moves a batch of an agent's images that no request will send again to R2, or with `all` any; whether more are left. */
  cool(agentId: string, all: boolean): Promise<boolean>;
};

function parseProgress(value: unknown): Progress | undefined {
  if (value === "done") {
    return value;
  }
  if (!isJsonObject(value) || typeof value["agentId"] !== "string") {
    return undefined;
  }
  const failed = value["failed"];
  return typeof failed === "number"
    ? { agentId: value["agentId"], failed }
    : { agentId: value["agentId"] };
}

/**
 * Goes once through every agent of this Control and has it move the images it kept from before to R2, but for those a
 * request may still send; all of them for an agent archived long enough that its files went.
 */
export class ImageCooling extends LifecycleCapability {
  readonly #sql: Sql;
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #agents: CoolingAgents;
  readonly #now: () => number;

  constructor(
    sql: Sql,
    kv: Pick<SyncKvStorage, "get" | "put">,
    agents: CoolingAgents,
    now: () => number = Date.now,
  ) {
    super(COOLING);
    this.#sql = sql;
    this.#kv = kv;
    this.#agents = agents;
    this.#now = now;
  }

  override async onStart(): Promise<void> {
    if (this.#progress() !== "done" && this.lifecycle.jobs.get(COOLING) === undefined) {
      await this.lifecycle.jobs.push({
        id: COOLING,
        fn: COOLING,
        time: Date.now(),
        singleflight: true,
      });
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    const progress = this.#progress();
    if (progress === "done") {
      return undefined;
    }
    const agent = this.#agentFrom(progress?.agentId ?? "");
    if (agent === undefined) {
      this.#kv.put(PROGRESS, "done");
      return undefined;
    }
    let next = agent.id;
    try {
      const all = agent.archivedAt !== null && agent.archivedAt < this.#now() - BACKUPS_KEPT_MS;
      if (!(await this.#agents.cool(agent.id, all))) {
        next = this.#agentFrom(`${agent.id}\u0000`)?.id ?? "";
      }
    } catch (error) {
      const failed = (progress?.agentId === agent.id ? (progress.failed ?? 0) : 0) + 1;
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "image_cooling_failed",
          agentId: agent.id,
          failed,
          error: formatError(error),
        }),
      );
      if (failed < TRIES) {
        this.#kv.put(PROGRESS, { agentId: agent.id, failed });
        return { rescheduleAt: this.#now() + RETRY_MS };
      }
      next = this.#agentFrom(`${agent.id}\u0000`)?.id ?? "";
    }
    if (next === "") {
      this.#kv.put(PROGRESS, "done");
      return undefined;
    }
    this.#kv.put(PROGRESS, { agentId: next });
    return "yield";
  }

  /** Whether it went through every agent. */
  isDone(): boolean {
    return this.#progress() === "done";
  }

  #progress(): Progress | undefined {
    return parseProgress(this.#kv.get(PROGRESS));
  }

  #agentFrom(id: string): { id: string; archivedAt: number | null } | undefined {
    const [row] = this.#sql
      .exec<{ id: string; archived_at: number | null }>(
        "SELECT id, archived_at FROM agents WHERE id >= ? ORDER BY id LIMIT 1",
        id,
      )
      .toArray();
    return row && { id: row.id, archivedAt: row.archived_at };
  }
}
