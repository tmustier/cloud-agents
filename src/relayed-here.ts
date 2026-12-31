// Cloudflare reports an RPC call as hung when its caller cancels a body the call only passed through from another
// object or fetch, as the Agent does each time its machine pauses. Reading the body in our code lets the cancel finish.
export function relayedHere(
  body: ReadableStream<Uint8Array> | null,
): ReadableStream<Uint8Array> | null {
  if (!body) {
    return null;
  }
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
