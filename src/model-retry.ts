import type { Api, AssistantMessage, Provider } from "@earendil-works/pi-ai";
import { CompactionTask } from "@earendil-works/pi-durable";
import type { CommitChange, LiveState, TaskId, TaskRecord } from "@earendil-works/pi-durable";
import { isSummaryRequest } from "./brief-summaries.ts";
import { failureLine } from "./outcome.ts";
import { isJsonObject } from "./parse.ts";

// agent-default (not a user rule): 2026-12-08 — retries of a failure that may be the request's own before a run gives up.
const RETRIES = 5;
// agent-default (not a user rule): 2026-12-08 — the first wait, which doubles each time.
const FIRST_WAIT_MS = 2000;
// agent-default (not a user rule): 2026-12-26 — also when the provider names a later time, so that a changed model is soon used.
const LONGEST_WAIT_MS = 5 * 60_000;
// agent-default (not a user rule): 2026-12-26 — outlasts Claude's five-hour limit; one that lasts longer needs its owner.
export const HOLD_OUT_MS = 6 * 3_600_000;
// agent-default (not a user rule): 2026-12-26 — agents refused at the same moment don't all come back at the same one.
const SPREAD = 0.2;

const RATE_LIMITED = /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests/i;
const OVERLOADED = /(?<![a-z0-9])529(?![a-z0-9])|overloaded/i;

export type ModelRetryState =
  | { readonly kind: "clean" }
  | {
      readonly kind: "holdingOut";
      readonly task: string;
      readonly since: number;
      readonly times: number;
      readonly waitMs: number;
      readonly until?: number;
    }
  | {
      readonly kind: "ordinaryAfterRefusal";
      readonly task: string;
      readonly since: number;
      readonly times: number;
    };

export const CLEAN_MODEL_RETRY: ModelRetryState = { kind: "clean" };

export type ModelRetryEvent = {
  readonly task: string;
  readonly error?: string;
  readonly retryAt?: number;
  readonly now: number;
  readonly random: number;
};

export type RetryPolicy = {
  readonly enabled: boolean;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxAgentDelayMs?: number;
};

type LegacyRefusals = {
  task: string;
  since: number;
  times: number;
  waitMs?: number;
  until?: number;
};

const MODEL_RETRY_KEY = "modelRetry";
const LEGACY_REFUSALS_KEY = "refusals";

type RetryKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

export function transitionModelRetry(
  state: ModelRetryState,
  event: ModelRetryEvent,
): ModelRetryState {
  const known =
    state.kind !== "clean" && state.task === event.task
      ? { since: state.since, times: state.times }
      : { since: event.now, times: 0 };

  if (event.error !== undefined && isRefusal(event.error)) {
    const asked =
      event.retryAt === undefined ? FIRST_WAIT_MS * 2 ** known.times : event.retryAt - event.now;
    const wait = Math.min(Math.max(asked, FIRST_WAIT_MS), LONGEST_WAIT_MS);
    return {
      kind: "holdingOut",
      task: event.task,
      since: known.since,
      times: known.times + 1,
      waitMs: Math.round(wait * (1 + event.random * SPREAD)),
      ...(event.retryAt !== undefined && { until: event.retryAt }),
    };
  }
  if (event.error !== undefined && known.times > 0) {
    return {
      kind: "ordinaryAfterRefusal",
      task: event.task,
      since: known.since,
      times: known.times,
    };
  }
  return CLEAN_MODEL_RETRY;
}

export function retryPolicyOf(state: ModelRetryState, now: number): RetryPolicy {
  switch (state.kind) {
    case "clean":
      return { enabled: true, maxRetries: RETRIES, baseDelayMs: FIRST_WAIT_MS };
    case "ordinaryAfterRefusal":
      return { enabled: true, maxRetries: RETRIES + state.times, baseDelayMs: FIRST_WAIT_MS };
    case "holdingOut":
      return {
        enabled: Math.max(now, state.until ?? now) - state.since < HOLD_OUT_MS,
        maxRetries: Number.MAX_SAFE_INTEGER,
        baseDelayMs: state.waitMs,
        maxAgentDelayMs: state.waitMs,
      };
  }
}

/** Reads `modelRetry`, lazily migrating any legacy `refusals` KV entry. */
export function readModelRetryState(kv: Pick<SyncKvStorage, "get">): ModelRetryState {
  const stored = kv.get<ModelRetryState>(MODEL_RETRY_KEY);
  if (stored !== undefined) {
    return stored;
  }
  const legacy = kv.get<LegacyRefusals>(LEGACY_REFUSALS_KEY);
  if (legacy === undefined) {
    return CLEAN_MODEL_RETRY;
  }
  if (legacy.waitMs !== undefined) {
    return {
      kind: "holdingOut",
      task: legacy.task,
      since: legacy.since,
      times: legacy.times,
      waitMs: legacy.waitMs,
      ...(legacy.until !== undefined && { until: legacy.until }),
    };
  }
  return legacy.times > 0
    ? { kind: "ordinaryAfterRefusal", task: legacy.task, since: legacy.since, times: legacy.times }
    : CLEAN_MODEL_RETRY;
}

export function writeModelRetryState(kv: RetryKv, state: ModelRetryState): void {
  if (state.kind === "clean") {
    kv.delete(MODEL_RETRY_KEY);
  } else {
    kv.put(MODEL_RETRY_KEY, state);
  }
  kv.delete(LEGACY_REFUSALS_KEY);
}

type InFlightRequest = { readonly token: symbol; retryAt?: number };

/**
 * When to ask a model again. A provider that is over its limit or its capacity takes the same request later, so a run
 * holds out for hours, unless the provider says it takes longer; any other failure ends it after a few tries.
 */
export class ModelRetries {
  readonly #kv: RetryKv;
  #inFlight: InFlightRequest | undefined;

  constructor(kv: RetryKv) {
    this.#kv = kv;
  }

  /** Only the generation's response sets its delay. Pi can ask for a summary alongside it. */
  wrap<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
    return {
      ...provider,
      streamSimple: (model, context, options) => {
        if (isSummaryRequest(options)) {
          return provider.streamSimple(model, context, options);
        }
        const token = Symbol("request");
        this.#inFlight = { token };
        return provider.streamSimple(model, context, {
          ...options,
          onResponse: (response, of) => {
            if (this.#inFlight?.token === token) {
              this.heard(response, Date.now());
            }
            return options?.onResponse?.(response, of);
          },
        });
      },
    };
  }

  heard({ headers }: { headers: { [name: string]: string } }, now: number): void {
    const value = headers["retry-after"]?.trim() ?? "";
    // https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
    const at = /^\d+(?:\.\d+)?$/.test(value)
      ? now + Number(value) * 1000
      : /^[a-z]{3}/i.test(value)
        ? Date.parse(value)
        : Number.NaN;
    const retryAt = Number.isFinite(at) ? at : undefined;
    this.#inFlight = { token: this.#inFlight?.token ?? Symbol("direct"), retryAt };
  }

  /** What a request of generation `task` came to. */
  answered(
    task: string,
    message: Pick<AssistantMessage, "stopReason" | "errorMessage">,
    now: number,
    random = Math.random(),
  ): void {
    const retryAt = this.#inFlight?.retryAt;
    this.#inFlight = undefined;
    const prev = readModelRetryState(this.#kv);
    const error = message.stopReason === "error" ? (message.errorMessage ?? "") : undefined;
    const next = transitionModelRetry(prev, {
      task,
      ...(error !== undefined && { error }),
      ...(retryAt !== undefined && { retryAt }),
      now,
      random,
    });
    if (next !== prev || this.#kv.get(LEGACY_REFUSALS_KEY) !== undefined) {
      writeModelRetryState(this.#kv, next);
    }
  }

  /** The policy for the failure `answered` heard of last. */
  policy(now: number): RetryPolicy {
    return retryPolicyOf(readModelRetryState(this.#kv), now);
  }
}

function isRefusal(error: string): boolean {
  return RATE_LIMITED.test(error) || OVERLOADED.test(error);
}

/** Why an agent waits to ask its model again, for the list. */
export function whyRetrying(error: string): string {
  if (RATE_LIMITED.test(error)) {
    return "Rate limited";
  }
  return OVERLOADED.test(error) ? "Model overloaded" : failureLine(error);
}

type StoredTask = TaskRecord<unknown, unknown, unknown>;

function isTaskId(value: unknown): value is TaskId {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function blockedOwner(task: StoredTask): TaskId | undefined {
  if (task.kind !== CompactionTask.definition.name || task.state.status !== "terminal") {
    return undefined;
  }
  const { outcome } = task.state;
  if (outcome.status !== "completed") {
    return task.owner;
  }
  if (
    isJsonObject(task.input) &&
    task.input["reason"] === "overflow" &&
    !(isJsonObject(outcome.result) && outcome.result["entryId"] !== undefined)
  ) {
    return task.owner;
  }
  return undefined;
}

export type InboxHoldState =
  | { readonly kind: "continue" }
  | { readonly kind: "keep"; readonly blockedRun: TaskId };

export const CONTINUE_INBOX: InboxHoldState = { kind: "continue" };

export type InboxHoldEvent =
  | { readonly kind: "reset"; readonly blockedRun?: TaskId }
  | { readonly kind: "commitObserved"; readonly changes: ReadonlyArray<CommitChange> }
  | { readonly kind: "modelAnswered" };

export function transitionInboxHold(state: InboxHoldState, event: InboxHoldEvent): InboxHoldState {
  switch (event.kind) {
    case "reset":
      return event.blockedRun === undefined
        ? CONTINUE_INBOX
        : { kind: "keep", blockedRun: event.blockedRun };
    case "modelAnswered":
      return CONTINUE_INBOX;
    case "commitObserved": {
      let blockedRun = state.kind === "keep" ? state.blockedRun : undefined;
      for (const change of event.changes) {
        if (change.type === "task") {
          blockedRun = blockedOwner(change.value) ?? blockedRun;
        }
      }
      // Pi doesn't specify the order of changes within a commit.
      if (
        blockedRun !== undefined &&
        event.changes.some(
          (change) =>
            change.type === "task" &&
            change.value.id === blockedRun &&
            change.value.state.status === "terminal",
        )
      ) {
        return CONTINUE_INBOX;
      }
      return blockedRun === undefined ? CONTINUE_INBOX : { kind: "keep", blockedRun };
    }
  }
}

/**
 * Whether a failed run continues to the next queued message or keeps the inbox intact.
 * A run whose blocking compaction failed leaves the context above its threshold, so continuing
 * would append more messages and repeat the same compaction failure for every queued item.
 */
export class AfterFailedRun {
  #state: InboxHoldState = CONTINUE_INBOX;

  get state(): InboxHoldState {
    return this.#state;
  }

  async initialize(
    live: Readonly<LiveState> | undefined,
    read: (id: TaskId) => Promise<StoredTask | undefined>,
  ): Promise<void> {
    if (live?.run === undefined) {
      this.#state = transitionInboxHold(this.#state, { kind: "reset" });
      return;
    }
    // Pi's live.compactionFailure includes background and earlier failures, but not an empty overflow summary.
    const generation = await read(live.run.taskId);
    const checkpoint = generation?.state.checkpoint;
    if (
      !isJsonObject(checkpoint) ||
      checkpoint["phase"] !== "prepare" ||
      !isTaskId(checkpoint["compacted"])
    ) {
      this.#state = transitionInboxHold(this.#state, { kind: "reset" });
      return;
    }
    const summary = await read(checkpoint["compacted"]);
    const blockedRun =
      summary !== undefined && blockedOwner(summary) === live.run.taskId
        ? live.run.taskId
        : undefined;
    this.#state = transitionInboxHold(this.#state, {
      kind: "reset",
      ...(blockedRun !== undefined && { blockedRun }),
    });
  }

  observe(changes: ReadonlyArray<CommitChange>): void {
    this.#state = transitionInboxHold(this.#state, { kind: "commitObserved", changes });
  }

  modelAnswered(): void {
    this.#state = transitionInboxHold(this.#state, { kind: "modelAnswered" });
  }

  policy(): "continue" | "keep" {
    return this.#state.kind;
  }
}
