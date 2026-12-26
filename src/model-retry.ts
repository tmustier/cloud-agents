import type { AssistantMessage } from "@earendil-works/pi-ai";
import { failureLine } from "./outcome.ts";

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
  #retryAt: number | undefined;

  constructor(kv: Pick<SyncKvStorage, "get" | "put" | "delete">) {
    this.#kv = kv;
  }

  /** Every HTTP response of a provider, which says when to come back only in its headers. */
  heard({ headers }: { headers: { [name: string]: string } }, now: number): void {
    const seconds = Number.parseFloat(headers["retry-after"] ?? "");
    this.#retryAt = Number.isFinite(seconds) ? now + seconds * 1000 : undefined;
  }

  /** What a request of generation `task` came to. */
  answered(
    task: string,
    message: Pick<AssistantMessage, "stopReason" | "errorMessage">,
    now: number,
    random = Math.random(),
  ): void {
    const before = this.#kv.get<Refusals>("refusals");
    const error = message.stopReason === "error" ? (message.errorMessage ?? "") : undefined;
    const known = before?.task === task ? before : { task, since: now, times: 0 };
    if (error !== undefined && isRefusal(error)) {
      const asked =
        this.#retryAt === undefined ? FIRST_WAIT_MS * 2 ** known.times : this.#retryAt - now;
      const wait = Math.min(Math.max(asked, FIRST_WAIT_MS), LONGEST_WAIT_MS);
      this.#kv.put<Refusals>("refusals", {
        task,
        since: known.since,
        times: known.times + 1,
        waitMs: Math.round(wait * (1 + random * SPREAD)),
        ...(this.#retryAt !== undefined && { until: this.#retryAt }),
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
