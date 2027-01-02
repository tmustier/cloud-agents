// agent-default (not a user rule): 2027-01-02 — long enough for the other object to come up on another machine.
const WAITS_MS = [250, 1000, 3000];

/** Cloudflare marks what a call to another object fails with when that one, or the way to it, was lost:
 * https://developers.cloudflare.com/durable-objects/best-practices/error-handling/ */
const isLost = (error: unknown): boolean =>
  error instanceof Error &&
  "retryable" in error &&
  error.retryable === true &&
  !("overloaded" in error && error.overloaded === true);

/** Reads from another object, which a deploy or a crash can take away during the call. */
export async function readAgain<Result>(
  read: () => Promise<Result>,
  waits: ReadonlyArray<number> = WAITS_MS,
): Promise<Result> {
  for (const wait of waits) {
    try {
      return await read();
    } catch (error) {
      if (!isLost(error)) {
        throw error;
      }
      await scheduler.wait(wait);
    }
  }
  return await read();
}
