import { parseJsonObject } from "./parse";

// https://docs.sailresearch.com/sailboxes-http-api#keep-several-writes-in-flight
const PART = 64 * 1024;
const WINDOW = PART * 16;

type InputSocket = Pick<
  WebSocket,
  "accept" | "send" | "close" | "addEventListener" | "removeEventListener"
>;
export type OpenInput = (exec: string) => Promise<InputSocket | undefined>;

export type SailboxStdinPhaseKind = "idle" | "connecting" | "open" | "disabled" | "closed";

type StdinPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "connecting"; readonly pending: Promise<InputSocket | undefined> }
  | {
      readonly kind: "open";
      readonly socket: InputSocket;
      readonly waiters: Set<() => void>;
    }
  | { readonly kind: "disabled" }
  | { readonly kind: "closed" };

function wakeAll(waiters: Set<() => void>) {
  for (const wake of waiters) {
    wake();
  }
  waiters.clear();
}

export function sailboxInput(open: OpenInput, exec: string) {
  let phase: StdinPhase = { kind: "idle" };
  let sentThrough = 0;

  function disconnect(expected?: InputSocket) {
    if (phase.kind !== "open") {
      return;
    }
    if (expected !== undefined && phase.socket !== expected) {
      return;
    }
    const { socket, waiters } = phase;
    phase = { kind: "idle" };
    wakeAll(waiters);
    socket.close();
  }

  function connect(): Promise<InputSocket | undefined> {
    if (phase.kind === "open") {
      return Promise.resolve(phase.socket);
    }
    if (phase.kind === "connecting") {
      return phase.pending;
    }
    if (phase.kind === "disabled" || phase.kind === "closed") {
      return Promise.resolve(undefined);
    }
    const deferred = Promise.withResolvers<InputSocket | undefined>();
    const pending = deferred.promise;
    const connecting: StdinPhase = { kind: "connecting", pending };
    phase = connecting;
    void open(exec).then(
      (next) => {
        if (phase !== connecting) {
          if (next) {
            next.accept();
            next.close();
          }
          deferred.resolve(undefined);
          return;
        }
        if (!next) {
          phase = { kind: "disabled" };
          deferred.resolve(undefined);
          return;
        }
        next.accept();
        const lost = () => disconnect(next);
        next.addEventListener("close", lost);
        next.addEventListener("error", lost);
        phase = { kind: "open", socket: next, waiters: new Set() };
        deferred.resolve(next);
      },
      (error: unknown) => {
        if (phase === connecting) {
          phase = { kind: "idle" };
        }
        deferred.reject(error);
      },
    );
    return pending;
  }

  return {
    get phase(): SailboxStdinPhaseKind {
      return phase.kind;
    },
    get sentThrough() {
      return sentThrough;
    },
    close() {
      if (phase.kind === "open") {
        const { socket, waiters } = phase;
        phase = { kind: "closed" };
        wakeAll(waiters);
        socket.close();
      } else {
        phase = { kind: "closed" };
      }
    },
    async write(bytes: Uint8Array, start: number) {
      let accepted = start;
      const current = await connect().catch(() => undefined);
      if (!current) {
        return accepted;
      }
      for (
        let i = 0;
        i < bytes.length && phase.kind === "open" && phase.socket === current;
        i += WINDOW
      ) {
        const end = Math.min(i + WINDOW, bytes.length);
        const done = Promise.withResolvers<void>();
        const { waiters } = phase;
        waiters.add(done.resolve);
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
              disconnect(current);
              return;
            }
            accepted = next;
            if (next === start + end) {
              done.resolve();
            }
          } catch {
            disconnect(current);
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
          disconnect(current);
        } finally {
          waiters.delete(done.resolve);
          current.removeEventListener("message", reply);
        }
      }
      return accepted;
    },
  };
}

/** The input stream that Egress opens; a Response with a WebSocket can't be returned by Workers RPC, but by fetch. */
export async function openSailboxInput(egress: Fetcher): Promise<WebSocket | undefined> {
  const response = await egress.fetch("https://guest.internal/stdin", {
    headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "sail.stdin.v2" },
  });
  if (!response.webSocket) {
    await response.body?.cancel();
    return undefined;
  }
  return response.webSocket;
}
