// agent-default (not a user rule): 2026-12-29 — how long what was sent waits before it is tried again, twice as long each time up to the most.
const FIRST_WAIT_MS = 1000;
const MOST_WAIT_MS = 15_000;

export const NO_CONNECTION = "Waiting for a connection";

/** Hears why something is not on its way; undefined once it is again. */
export type HearWaits = (why: string | undefined) => void;

const named = (error: unknown, name: string): boolean =>
  error instanceof Error && error.name === name;

/**
 * Whether a request may have arrived all the same, as when a phone puts the page to sleep before the answer: iOS then
 * ends the fetch with an AbortError that no signal of the page's gave.
 */
/** The Worker turned something away for a while, such as while GitHub's limit is used up: sending it again later can work. */
export class ForNow extends Error {
  override name = "ForNow";
}

export const isLost = (error: unknown): boolean =>
  error instanceof TypeError || named(error, "TimeoutError") || named(error, "AbortError");

/** How long to wait before each next try. */
export function* waitTimes(): Generator<number, never> {
  for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, MOST_WAIT_MS)) {
    yield wait;
  }
}

/** Until the page is visible and the connection may be back, or `signal` is aborted. */
export async function nextChance(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => {
    const over = new AbortController();
    const go = () => {
      if (!signal.aborted && document.visibilityState !== "visible") {
        return;
      }
      clearTimeout(timer);
      over.abort();
      resolve();
    };
    const timer = setTimeout(go, ms);
    window.addEventListener("online", go, { signal: over.signal });
    document.addEventListener("visibilitychange", go, { signal: over.signal });
    signal.addEventListener("abort", go, { signal: over.signal });
  });
}
