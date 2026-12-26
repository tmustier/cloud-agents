import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";

// agent-default (not a user rule): 2026-12-26 — how soon what portals wrote is saved, and how long they count as in use.
const QUIET_MS = 90_000;
// agent-default (not a user rule): 2026-12-26
const RETRY_MS = 5000;

/** What an agent's portals do later, also when nothing else wakes the agent. */
export class PortalJobs extends LifecycleCapability {
  readonly #save: (isQuiet: boolean) => Promise<void>;
  readonly #publish: () => Promise<void>;
  #usedAt = 0;
  #isSaveDue = false;

  constructor(options: {
    /** Hears whether portals went quiet, or are still in use. */
    save: (isQuiet: boolean) => Promise<void>;
    publish: () => Promise<void>;
  }) {
    super("cloud-agent-portals");
    this.#save = options.save;
    this.#publish = options.publish;
  }

  /** Called with every request, message and end of a connection. */
  async used(): Promise<void> {
    this.#usedAt = Date.now();
    if (!this.#isSaveDue) {
      this.#isSaveDue = true;
      await this.#push("save", this.#usedAt + QUIET_MS);
    }
  }

  async publishLater(): Promise<void> {
    await this.#push("publish", Date.now() + RETRY_MS);
  }

  async onJob({ job }: LifecycleJobContext): Promise<LifecycleJobOutcome> {
    if (job.id === "publish") {
      await this.#publish();
      return undefined;
    }
    const isQuiet = Date.now() - this.#usedAt >= QUIET_MS;
    this.#isSaveDue = !isQuiet;
    try {
      await this.#save(isQuiet);
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "portal_save_failed", error: formatError(error) }));
      this.#isSaveDue = true;
    }
    return this.#isSaveDue ? { rescheduleAt: Date.now() + QUIET_MS } : undefined;
  }

  async #push(id: string, time: number): Promise<void> {
    await this.lifecycleServices?.jobs.push({ id, fn: id, time, singleflight: true });
  }
}
