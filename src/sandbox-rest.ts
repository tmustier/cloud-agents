import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";
import { BUSY_LOOK_MS } from "./sandbox";

const ID = "sandbox-rest";

// The lifecycle's job driver runs one job at a time and warns at 30 s: a check that waits on a machine that no longer
// answers would hold up the agent's model turns and retries until the platform ends the alarm at 15 minutes.
// agent-default (not a user rule): 2026-12-31 — how long a check runs inside its alarm before it goes on by itself.
export const REST_INLINE_MS = 20_000;

export type SandboxRestPhase = "idle" | "armed" | "running";

/** Keeps a durable idle check for as long as a machine runs. */
export class SandboxRest extends LifecycleCapability {
  readonly #rest: () => Promise<number | undefined>;
  readonly #isAwake: () => boolean;
  #pending: { since: number; done: Promise<void> } | undefined;
  #phase: SandboxRestPhase = "idle";

  constructor(rest: () => Promise<number | undefined>, isAwake: () => boolean) {
    super("cloud-agent-sandbox-rest");
    this.#rest = rest;
    this.#isAwake = isAwake;
  }

  get phase(): SandboxRestPhase {
    return this.#phase;
  }

  async arm(): Promise<void> {
    const jobs = this.lifecycleServices?.jobs;
    if (!jobs) {
      throw new Error("Sandbox idle checks are not installed");
    }
    await jobs.push({ id: ID, fn: "rest", time: Date.now(), singleflight: true });
    if (this.#phase !== "running") {
      this.#phase = "armed";
    }
  }

  async recover(): Promise<void> {
    if (this.#isAwake()) {
      await this.repair();
      const services = this.lifecycleServices;
      if (services && (await services.storage.getAlarm()) === null) {
        await services.jobs.rearm();
      }
    } else if (this.#phase !== "running") {
      this.#phase = "idle";
    }
  }

  async repair(): Promise<void> {
    if (this.#isAwake() && !this.lifecycleServices?.jobs.get(ID)) {
      await this.arm();
    } else if (this.#isAwake() && this.#phase === "idle") {
      this.#phase = "armed";
    } else if (!this.#isAwake() && this.#phase !== "running") {
      this.#phase = "idle";
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    if (this.#pending !== undefined) {
      this.#logSlow(this.#pending.since);
      return { rescheduleAt: Date.now() + BUSY_LOOK_MS };
    }
    this.#phase = "running";
    const since = Date.now();
    const work = this.#rest();
    const settled = work.then(
      (again) => ({ again }),
      (error: unknown) => ({ error }),
    );
    const { promise: late, resolve: goOn } = Promise.withResolvers<"late">();
    const timer = setTimeout(() => goOn("late"), REST_INLINE_MS);
    const first = await Promise.race([settled, late]);
    clearTimeout(timer);
    if (first !== "late") {
      if ("error" in first) {
        this.#phase = this.#isAwake() ? "armed" : "idle";
        throw first.error;
      }
      this.#phase = first.again === undefined ? "idle" : "armed";
      return first.again === undefined ? undefined : { rescheduleAt: first.again };
    }
    const done = settled.then((result) => {
      this.#pending = undefined;
      if ("error" in result) {
        this.#phase = this.#isAwake() ? "armed" : "idle";
        this.#logFailed(result.error);
      } else {
        this.#phase = result.again === undefined ? "idle" : "armed";
      }
    });
    this.#pending = { since, done };
    this.lifecycleServices?.trackAlarmWork(done);
    this.#logSlow(since);
    return { rescheduleAt: Date.now() + BUSY_LOOK_MS };
  }

  onJobError(_context: LifecycleJobContext, error: unknown): LifecycleJobOutcome {
    this.#logFailed(error);
    const awake = this.#isAwake();
    this.#phase = awake ? "armed" : "idle";
    return awake ? { rescheduleAt: Date.now() + BUSY_LOOK_MS } : undefined;
  }

  #logFailed(error: unknown): void {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "sandbox_rest_failed", error: formatError(error) }));
  }

  #logSlow(since: number): void {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "sandbox_rest_slow", ms: Date.now() - since }));
  }
}
