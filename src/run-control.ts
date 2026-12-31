import type { ApprovalAsk } from "./approvals.ts";
import type { MessageEnvelope } from "./protocol.ts";

export type ApprovalAddress = Pick<ApprovalAsk, "taskId" | "key">;

export type Admission = Pick<MessageEnvelope, "owner" | "source" | "replyTo" | "text"> & {
  readonly operationId: string;
  readonly byOwner: boolean;
  readonly closed: ReadonlyArray<string>;
  readonly overtake?: ReadonlyArray<ApprovalAddress>;
};

export type RunControlStorage = {
  readonly stopped: boolean;
  readonly admitting?: Admission;
};

export const INITIAL_RUN_CONTROL_STORAGE: RunControlStorage = { stopped: false };

export type RunControlStorageEvent =
  | { readonly kind: "beginAdmission"; readonly admission: Admission }
  | { readonly kind: "commitAdmission" }
  | { readonly kind: "discardAdmission" }
  | { readonly kind: "markStopped" }
  | { readonly kind: "clearStopped" };

export type RunControlPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "admitting"; readonly operationId: string }
  | { readonly kind: "stopping"; readonly by: string }
  | { readonly kind: "retrying"; readonly operationId?: string };

export function transitionRunControlStorage(
  state: RunControlStorage,
  event: RunControlStorageEvent,
): RunControlStorage {
  switch (event.kind) {
    case "beginAdmission":
      return { stopped: state.stopped, admitting: event.admission };
    case "commitAdmission":
      return state.stopped || state.admitting !== undefined ? INITIAL_RUN_CONTROL_STORAGE : state;
    case "discardAdmission":
      return state.admitting === undefined ? state : { stopped: state.stopped };
    case "markStopped":
      return state.stopped ? state : { ...state, stopped: true };
    case "clearStopped":
      return state.stopped
        ? { ...(state.admitting !== undefined && { admitting: state.admitting }), stopped: false }
        : state;
  }
}

const RUN_CONTROL_KEY = "runControl";
const LEGACY_KEYS = ["stopped", "admitting"] as const;

type RunControlKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

/** Reads the single `runControl` KV entry, lazily migrating legacy `stopped` and `admitting` keys. */
export function readRunControlStorage(kv: Pick<SyncKvStorage, "get">): RunControlStorage {
  const stored = kv.get<RunControlStorage>(RUN_CONTROL_KEY);
  if (stored !== undefined) {
    return stored;
  }
  const stopped = kv.get<boolean>("stopped") === true;
  const admitting = kv.get<Admission>("admitting");
  return admitting === undefined ? { stopped } : { stopped, admitting };
}

/** Persists `runControl` and removes legacy `stopped` and `admitting` keys. */
export function writeRunControlStorage(kv: RunControlKv, state: RunControlStorage): void {
  kv.put(RUN_CONTROL_KEY, state);
  for (const key of LEGACY_KEYS) {
    if (kv.get(key) !== undefined) {
      kv.delete(key);
    }
  }
}

export function isAgentStopped(kv: Pick<SyncKvStorage, "get">): boolean {
  return readRunControlStorage(kv).stopped;
}

export function pendingAdmissionOf(kv: Pick<SyncKvStorage, "get">): Admission | undefined {
  return readRunControlStorage(kv).admitting;
}

/**
 * Serializes message admission, stop/withdrawal, and Retry Now across DO KV and Pi commits.
 * Tracks incomplete Pi-side cleanup so the next operation recovers even without a DO eviction.
 */
export class RunControl {
  readonly #kv: RunControlKv;
  #queue = Promise.resolve();
  #phase: RunControlPhase = { kind: "idle" };
  #needsPiRecovery = false;

  constructor(kv: RunControlKv) {
    this.#kv = kv;
  }

  get phase(): RunControlPhase {
    return this.#phase;
  }

  get suppressesReconcile(): boolean {
    return this.#phase.kind === "retrying";
  }

  get stopped(): boolean {
    return readRunControlStorage(this.#kv).stopped;
  }

  get pendingAdmission(): Admission | undefined {
    return readRunControlStorage(this.#kv).admitting;
  }

  get needsRecovery(): boolean {
    return this.#needsPiRecovery || this.pendingAdmission !== undefined;
  }

  applyStorage(event: RunControlStorageEvent): RunControlStorage {
    const prev = readRunControlStorage(this.#kv);
    const next = transitionRunControlStorage(prev, event);
    if (next !== prev || this.#kv.get(RUN_CONTROL_KEY) === undefined) {
      writeRunControlStorage(this.#kv, next);
    }
    return next;
  }

  enter(phase: Exclude<RunControlPhase, { kind: "idle" }>): void {
    if (this.#phase.kind !== "idle") {
      throw new Error(`RunControl cannot enter ${phase.kind} while in ${this.#phase.kind}`);
    }
    this.#phase = phase;
  }

  updateRetrying(operationId: string): void {
    if (this.#phase.kind === "retrying") {
      this.#phase = { kind: "retrying", operationId };
    }
  }

  leave(failed = false): void {
    if (failed && (this.#phase.kind === "stopping" || this.#phase.kind === "retrying")) {
      this.#needsPiRecovery = true;
    }
    this.#phase = { kind: "idle" };
  }

  markPiRecovered(): void {
    this.#needsPiRecovery = false;
  }

  /** Serializes control work and runs `recover` first whenever prior admission or Pi cleanup did not finish. */
  async serialize<T>(recover: () => Promise<void>, work: () => Promise<T>): Promise<T> {
    const before = this.#queue;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#queue = promise;
    await before;
    try {
      if (this.needsRecovery) {
        await recover();
        this.#needsPiRecovery = false;
      }
      return await work();
    } finally {
      resolve();
    }
  }
}
