import { parseJsonObject } from "./parse";

// https://docs.sailresearch.com/sailboxes-http-api#keep-several-writes-in-flight
const PART = 64 * 1024;
const WINDOW = PART * 16;

type InputSocket = Pick<
  WebSocket,
  "accept" | "send" | "close" | "addEventListener" | "removeEventListener"
>;
export type OpenInput = (exec: string) => Promise<InputSocket | undefined>;

export function sailboxInput(open: OpenInput, exec: string) {
  let socket: InputSocket | undefined;
  let closed = false;
  let finish: (() => void) | undefined;
  let disabled = false;
  let sentThrough = 0;
  function disconnect() {
    const current = socket;
    socket = undefined;
    finish?.();
    current?.close();
  }
  async function connect() {
    if (socket || disabled || closed) {
      return socket;
    }
    const next = await open(exec);
    if (!next) {
      disabled = true;
      return undefined;
    }
    next.accept();
    if (closed) {
      next.close();
      return undefined;
    }
    const lost = () => {
      if (socket === next) {
        disconnect();
      }
    };
    next.addEventListener("close", lost);
    next.addEventListener("error", lost);
    socket = next;
    return next;
  }
  return {
    get sentThrough() {
      return sentThrough;
    },
    close() {
      closed = true;
      disconnect();
    },
    async write(bytes: Uint8Array, start: number) {
      let accepted = start;
      const current = await connect().catch(() => undefined);
      if (!current) {
        return accepted;
      }
      for (let i = 0; i < bytes.length && current === socket; i += WINDOW) {
        const end = Math.min(i + WINDOW, bytes.length);
        const done = Promise.withResolvers<void>();
        finish = done.resolve;
        const reply = (event: MessageEvent) => {
          try {
            const next =
              typeof event.data === "string" && parseJsonObject(event.data).accepted_through;
            if (
              typeof next !== "number" ||
              !Number.isSafeInteger(next) ||
              next < accepted ||
              next > start + end
            ) {
              disconnect();
              return;
            }
            accepted = next;
            if (next === start + end) {
              done.resolve();
            }
          } catch {
            disconnect();
          }
        };
        current.addEventListener("message", reply);
        try {
          for (let pos = i; pos < end; pos += PART) {
            const data = bytes.subarray(pos, pos + PART);
            const packet = Buffer.alloc(9 + data.length);
            packet.writeBigUInt64BE(BigInt(start + pos));
            packet.set(data, 9);
            current.send(packet);
            sentThrough = start + pos + data.length;
          }
          await done.promise;
        } catch {
          disconnect();
        } finally {
          finish = undefined;
          current.removeEventListener("message", reply);
        }
      }
      return accepted;
    },
  };
}
