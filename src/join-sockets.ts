// Workers can report code 0 for an empty close frame. Like 1005, 1006 and 1015, it can’t be sent.
const UNSENDABLE = new Set([0, 1005, 1006, 1015]);

/** Passes messages between two sockets until either closes; settles then. */
export function joinSockets(a: WebSocket, b: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      from.binaryType = "arraybuffer";
      from.addEventListener("message", (event) => {
        if (to.readyState === WebSocket.OPEN) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with binaryType "arraybuffer" a frame is one of these.
          to.send(event.data as string | ArrayBuffer);
        }
      });
      const end = (code: number, reason: string) => {
        if (to.readyState === WebSocket.OPEN) {
          to.close(UNSENDABLE.has(code) ? 1011 : code, reason);
        }
        resolve();
      };
      from.addEventListener("close", ({ code, reason }) => end(code, reason));
      from.addEventListener("error", () => end(1011, "the connection was lost"));
    }
    a.accept();
    b.accept();
  });
}
