import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";
import { BUSY_LOOK_MS } from "./sandbox";

const ID = "sandbox-rest";

/** Keeps a durable idle check for as long as a machine runs. */
export class SandboxRest extends LifecycleCapability {
  readonly #rest: () => Promise<number | undefined>;
  readonly #isAwake: () => boolean;

  constructor(rest: () => Promise<number | undefined>, isAwake: () => boolean) {
    super("cloud-agent-sandbox-rest");
    this.#rest = rest;
    this.#isAwake = isAwake;
  }

  async arm(): Promise<void> {
    const jobs = this.lifecycleServices?.jobs;
    if (!jobs) {
      throw new Error("Sandbox idle checks are not installed");
    }
    await jobs.push({ id: ID, fn: "rest", time: Date.now(), singleflight: true });
  }

  async recover(): Promise<void> {
    if (this.#isAwake()) {
      await this.repair();
      const services = this.lifecycleServices;
      if (services && (await services.storage.getAlarm()) === null) {
        await services.jobs.rearm();
      }
    }
  }

  async repair(): Promise<void> {
    if (this.#isAwake() && !this.lifecycleServices?.jobs.get(ID)) {
      await this.arm();
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    const again = await this.#rest();
    return again === undefined ? undefined : { rescheduleAt: again };
  }

  onJobError(_context: LifecycleJobContext, error: unknown): LifecycleJobOutcome {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "sandbox_rest_failed", error: formatError(error) }));
    return this.#isAwake() ? { rescheduleAt: Date.now() + BUSY_LOOK_MS } : undefined;
  }
}
