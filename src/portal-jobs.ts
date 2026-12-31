import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobContext, LifecycleJobOutcome } from "agents/lifecycle";
import { formatError } from "./parse";

// agent-default (not a user rule): 2026-12-26 — how soon what portals wrote is saved, and how long they count as in use.
export const PORTAL_QUIET_MS = 90_000;
// agent-default (not a user rule): 2026-12-26
const RETRY_MS = 5000;
const SAVE_STATE_KEY = "portalSave";

export type PortalSaveState =
  | { readonly kind: "idle" }
  | { readonly kind: "active"; readonly usedAt: number };

type PortalSaveKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

export type PortalUseTransition = {
  readonly state: PortalSaveState;
  readonly scheduleAt?: number;
};

export type PortalSaveEvaluation = {
  readonly isQuiet: boolean;
  readonly rescheduleAt?: number;
};

export function recordPortalUse(state: PortalSaveState, now: number): PortalUseTransition {
  if (state.kind === "idle") {
    return { state: { kind: "active", usedAt: now }, scheduleAt: now + PORTAL_QUIET_MS };
  }
  return { state: { kind: "active", usedAt: Math.max(state.usedAt, now) } };
}

export function evaluatePortalSave(state: PortalSaveState, now: number): PortalSaveEvaluation {
  if (state.kind === "idle") {
    return { isQuiet: true };
  }
  const isQuiet = now - state.usedAt >= PORTAL_QUIET_MS;
  return isQuiet ? { isQuiet: true } : { isQuiet: false, rescheduleAt: now + PORTAL_QUIET_MS };
}

/** What an agent's portals do later, also when nothing else wakes the agent. */
export class PortalJobs extends LifecycleCapability {
  readonly #save: (isQuiet: boolean) => Promise<void>;
  readonly #publish: () => Promise<void>;
  readonly #kv: PortalSaveKv | undefined;
  #fallback: PortalSaveState = { kind: "idle" };

  constructor(options: {
    /** Hears whether portals went quiet, or are still in use. */
    save: (isQuiet: boolean) => Promise<void>;
    publish: () => Promise<void>;
    kv?: PortalSaveKv;
  }) {
    super("cloud-agent-portals");
    this.#save = options.save;
    this.#publish = options.publish;
    this.#kv = options.kv;
  }

  get state(): PortalSaveState {
    return this.#read();
  }

  #read(): PortalSaveState {
    if (this.#kv === undefined) {
      return this.#fallback;
    }
    return this.#kv.get<PortalSaveState>(SAVE_STATE_KEY) ?? { kind: "idle" };
  }

  #write(next: PortalSaveState): void {
    if (this.#kv === undefined) {
      this.#fallback = next;
      return;
    }
    if (next.kind === "idle") {
      this.#kv.delete(SAVE_STATE_KEY);
    } else {
      this.#kv.put(SAVE_STATE_KEY, next);
    }
  }

  /** Called with every request, message and end of a connection. */
  async used(): Promise<void> {
    const { state, scheduleAt } = recordPortalUse(this.#read(), Date.now());
    this.#write(state);
    if (scheduleAt !== undefined) {
      await this.#push("save", scheduleAt);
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
    const before = this.#read();
    const beforeUsedAt = before.kind === "active" ? before.usedAt : 0;
    const { isQuiet } = evaluatePortalSave(before, Date.now());
    let saveDue = !isQuiet;
    try {
      await this.#save(isQuiet);
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "portal_save_failed", error: formatError(error) }));
      saveDue = true;
    }
    const latest = this.#read();
    const usedDuringSave = latest.kind === "active" && latest.usedAt > beforeUsedAt;
    if (saveDue || usedDuringSave) {
      if (latest.kind === "idle") {
        this.#write({ kind: "active", usedAt: beforeUsedAt });
      }
      return { rescheduleAt: Date.now() + PORTAL_QUIET_MS };
    }
    this.#write({ kind: "idle" });
    return undefined;
  }

  async #push(id: string, time: number): Promise<void> {
    await this.lifecycleServices?.jobs.push({ id, fn: id, time, singleflight: true });
  }
}
