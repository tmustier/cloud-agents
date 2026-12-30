export function outputPipe() {
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  let resume: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller;
    },
    pull() {
      resume?.();
    },
    cancel() {
      sink = undefined;
      resume?.();
    },
  });
  return {
    stream,
    async write(data: string) {
      const bytes = Buffer.from(data, "base64");
      sink?.enqueue(bytes);
      if (stream.locked && sink?.desiredSize === 0) {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        resume = undefined;
      }
      return bytes.length;
    },
    close() {
      sink?.close();
    },
    fail(error: unknown) {
      sink?.error(error);
      resume?.();
    },
  };
}
