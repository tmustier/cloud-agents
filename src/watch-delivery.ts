/** Finish delivery to the other subscribers before reporting a failed wake to the sender. */
export async function deliverToAll<T>(
  watches: Iterable<T>,
  deliver: (watch: T) => Promise<void>,
): Promise<void> {
  const results = await Promise.allSettled(Array.from(watches, async (watch) => deliver(watch)));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) {
    throw failed.reason;
  }
}
