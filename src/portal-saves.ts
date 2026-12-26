import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";

// agent-default (not a user rule): 2026-12-26 — files are saved once nobody has used a portal for this long.
const QUIET_MS = 90_000;

/** Saves what an agent's portals wrote once they go quiet, as no run of the agent ends then. */
export class PortalSaves extends LifecycleCapability {
  readonly #save: () => Promise<void>;
  #at = 0;

  constructor(save: () => Promise<void>) {
    super("cloud-agent-portals");
    this.#save = save;
  }

  /** Called with every request, so it writes down the new time only now and then. */
  async used(): Promise<void> {
    const now = Date.now();
    if (this.#at - now < QUIET_MS / 2) {
      this.#at = now + QUIET_MS;
      await this.lifecycleServices?.jobs.push({
        id: "save",
        fn: "save",
        time: this.#at,
        singleflight: true,
      });
    }
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    await this.#save();
    return undefined;
  }
}
