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

/** How often in a row the provider turned a generation's requests away, whatever they asked. */
type Refusals = {
  task: string;
  since: number;
  times: number;
  /** How long to wait after the last failure; missing when that was no refusal. */
  waitMs?: number;
  /** When the provider said it takes requests again. */
  until?: number;
};

type RetryHint = { retryAt?: number | undefined };

type RetryPolicy = {
  enabled: boolean;
  maxRetries: number;
  baseDelayMs: number;
  maxAgentDelayMs?: number;
};

/**
 * When to ask a model again. A provider that is over its limit or its capacity takes the same request later, so a run
 * holds out for hours, unless the provider says it takes longer; any other failure ends it after a few tries.
 */
export class ModelRetries {
  readonly #kv: Pick<SyncKvStorage, "get" | "put" | "delete">;
  #request: RetryHint = {};

  constructor(kv: Pick<SyncKvStorage, "get" | "put" | "delete">) {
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
        const request = {};
        this.#request = request;
        return provider.streamSimple(model, context, {
          ...options,
          onResponse: (response, of) => {
            if (this.#request === request) {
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
    this.#request.retryAt = Number.isFinite(at) ? at : undefined;
  }

  /** What a request of generation `task` came to. */
  answered(
    task: string,
    message: Pick<AssistantMessage, "stopReason" | "errorMessage">,
    now: number,
    random = Math.random(),
  ): void {
    const { retryAt } = this.#request;
    this.#request = {};
    const before = this.#kv.get<Refusals>("refusals");
    const error = message.stopReason === "error" ? (message.errorMessage ?? "") : undefined;
    const known = before?.task === task ? before : { task, since: now, times: 0 };
    if (error !== undefined && isRefusal(error)) {
      const asked = retryAt === undefined ? FIRST_WAIT_MS * 2 ** known.times : retryAt - now;
      const wait = Math.min(Math.max(asked, FIRST_WAIT_MS), LONGEST_WAIT_MS);
      this.#kv.put<Refusals>("refusals", {
        task,
        since: known.since,
        times: known.times + 1,
        waitMs: Math.round(wait * (1 + random * SPREAD)),
        ...(retryAt !== undefined && { until: retryAt }),
      });
    } else if (error !== undefined && known.times > 0) {
      const { since, times } = known;
      this.#kv.put<Refusals>("refusals", { task, since, times });
    } else if (before !== undefined) {
      this.#kv.delete("refusals");
    }
  }

  /** The policy for the failure `answered` heard of last. */
  policy(now: number): RetryPolicy {
    const {
      since = now,
      times = 0,
      waitMs,
      until = now,
    } = this.#kv.get<Refusals>("refusals") ?? {};
    if (waitMs === undefined) {
      return { enabled: true, maxRetries: RETRIES + times, baseDelayMs: FIRST_WAIT_MS };
    }
    return {
      enabled: Math.max(now, until) - since < HOLD_OUT_MS,
      maxRetries: Number.MAX_SAFE_INTEGER,
      baseDelayMs: waitMs,
      maxAgentDelayMs: waitMs,
    };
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

/**
 * Whether a failed run continues to the next queued message or keeps the inbox intact.
 * A run whose blocking compaction failed leaves the context above its threshold, so continuing
 * would append more messages and repeat the same compaction failure for every queued item.
 */
export class AfterFailedRun {
  #blockedRun: TaskId | undefined;

  async initialize(
    live: Readonly<LiveState> | undefined,
    read: (id: TaskId) => Promise<StoredTask | undefined>,
  ): Promise<void> {
    this.#blockedRun = undefined;
    if (live?.run === undefined) {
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
      return;
    }
    const summary = await read(checkpoint["compacted"]);
    if (summary !== undefined && blockedOwner(summary) === live.run.taskId) {
      this.#blockedRun = live.run.taskId;
    }
  }

  observe(changes: ReadonlyArray<CommitChange>): void {
    for (const change of changes) {
      if (change.type === "task") {
        this.#blockedRun = blockedOwner(change.value) ?? this.#blockedRun;
      }
    }
    // Pi doesn't specify the order of changes within a commit.
    if (
      this.#blockedRun !== undefined &&
      changes.some(
        (change) =>
          change.type === "task" &&
          change.value.id === this.#blockedRun &&
          change.value.state.status === "terminal",
      )
    ) {
      this.#blockedRun = undefined;
    }
  }

  modelAnswered(): void {
    this.#blockedRun = undefined;
  }

  policy(): "continue" | "keep" {
    return this.#blockedRun === undefined ? "continue" : "keep";
  }
}
