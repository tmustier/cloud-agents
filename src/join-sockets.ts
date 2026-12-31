import { types } from "node:util";

// Workers can report 0 for an empty close frame and reject codes outside 1000–4999 or reserved by RFC 6455.
const RESERVED = new Set([1004, 1005, 1006, 1015]);

type Frame = string | ArrayBuffer;

type BridgePhase = "connecting" | "open" | "closed";

/** Passes messages until either socket ends. Only client frames are filtered; undefined drops a frame. */
export function joinSockets(
  client: WebSocket,
  upstream: WebSocket,
  filterClient?: (frame: Frame) => Frame | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    let phase: BridgePhase = "connecting";
    const end = (code: number, reason: string) => {
      if (phase === "closed") {
        return;
      }
      phase = "closed";
      const status = code >= 1000 && code < 5000 && !RESERVED.has(code) ? code : 1011;
      for (const socket of [client, upstream]) {
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.close(status, reason);
          } catch (error) {
            reportError(error);
          }
        }
      }
      resolve();
    };
    const lost = () => end(1011, "the connection was lost");
    for (const [from, to, filter] of [
      [client, upstream, filterClient],
      [upstream, client, undefined],
    ] as const) {
      from.binaryType = "arraybuffer";
      from.addEventListener("message", (event) => {
        const data: unknown = event.data;
        if (
          phase !== "open" ||
          to.readyState !== WebSocket.OPEN ||
          (typeof data !== "string" && !types.isArrayBuffer(data))
        ) {
          return;
        }
        try {
          const frame = filter === undefined ? data : filter(data);
          if (frame !== undefined) {
            to.send(frame);
          }
        } catch {
          lost();
        }
      });
      from.addEventListener("close", ({ code, reason }) => end(code, reason));
      from.addEventListener("error", lost);
    }
    try {
      client.accept();
      upstream.accept();
      if (phase === "connecting") {
        phase = "open";
      }
    } catch (error) {
      lost();
      reportError(error);
    }
  });
}
