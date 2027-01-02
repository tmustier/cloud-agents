export function frameWriter(stream: WritableStream<Uint8Array>, failed: (error: unknown) => void) {
  const writer = stream.getWriter();
  let waiting: Array<Uint8Array> = [];
  let sending: Promise<void> | undefined;

  async function send() {
    try {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      while (waiting.length > 0) {
        const [first, ...others] = waiting;
        waiting = [];
        if (first !== undefined) {
          await writer.write(others.length === 0 ? first : Buffer.concat([first, ...others]));
        }
      }
    } catch (error) {
      failed(error);
    } finally {
      sending = undefined;
    }
  }

  return {
    write(frame: Uint8Array) {
      waiting.push(frame);
      sending ??= send();
    },
    async close() {
      await sending;
      await writer.close();
    },
  };
}
