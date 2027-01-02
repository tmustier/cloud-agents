import { formatError } from "./parse";

// agent-default (not a user rule): 2027-01-02 — long enough for the other object to come up on another machine.
const WAITS_MS = [250, 1000, 3000];

// Cloudflare doesn't say which marks the reset of a deploy carries, so its message counts as well.
const CODE_UPDATED = "Durable Object reset because its code was updated.";

/**
 * Whether a call to another object failed because that one, or the way to it, ended, and not because of what was
 * asked. Cloudflare marks those errors: `retryable` for a lost connection, `durableObjectReset` for an object that was
 * reset, which its runtime raises without the first, and `overloaded` for one that more calls would only load further:
 * https://developers.cloudflare.com/durable-objects/best-practices/error-handling/
 */
export function endedWithItsObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  if ("overloaded" in error && error.overloaded === true) {
    return false;
  }
  return (
    ("retryable" in error && error.retryable === true) ||
    ("durableObjectReset" in error && error.durableObjectReset === true) ||
    formatError(error) === CODE_UPDATED
  );
}

/**
 * Reads from another object, which a deploy or a crash can take away during the call. A stub that saw its object end
 * stays broken, so `read` makes its own. The error doesn't say whether a write was kept, so this is only for what may
 * be asked twice.
 */
export async function readAgain<Result>(
  read: () => Result,
  waits: ReadonlyArray<number> = WAITS_MS,
): Promise<Awaited<Result>> {
  for (const wait of waits) {
    try {
      return await read();
    } catch (error) {
      if (!endedWithItsObject(error)) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, wait);
      });
    }
  }
  return await read();
}
