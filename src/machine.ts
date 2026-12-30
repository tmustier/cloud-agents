import { formatError } from "./parse.ts";
import { TERMINAL_CLOSED } from "./terminal.ts";
import { closeReason } from "./websocket-close.ts";

// agent-default (not a user rule): 2026-12-22 — bytes in flight before the daemon has to wait for its client.
const WINDOW_BYTES = 4 * 1024 * 1024;

export type DaemonProcess = Pick<ExecProcess, "kill"> & {
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
};

type ClientSocket = Pick<WebSocket, "send" | "close">;

/**
 * Serves `GET /agents/:id/machine?token=`: binary frames are the stdin and stdout of `pi-env serve --token <token>` in
 * the agent's sandbox. The client's text frames are numbers, the bytes it took since the last one.
 */
export function relayDaemon(socket: ClientSocket, open: () => Promise<DaemonProcess>) {
  let input: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let daemon: DaemonProcess | undefined;
  let left = false;
  let unacked = 0;
  let wake: (() => void) | undefined;
  const early: Array<Uint8Array> = [];

  const write = (bytes: Uint8Array) => {
    if (input === undefined) {
      early.push(bytes);
      return;
    }
    // A failed write means the daemon ended, which its output's end reports.
    input.write(bytes).catch(() => {});
  };
  const leave = () => {
    left = true;
    wake?.();
    input?.close().catch(() => {});
    daemon?.kill();
  };

  const run = async () => {
    try {
      daemon = await open();
      if (daemon.stdin === null || daemon.stdout === null) {
        throw new Error("Container exec did not expose stdio streams");
      }
      input = daemon.stdin.getWriter();
      if (left) {
        leave();
        return;
      }
      for (const bytes of early.splice(0)) {
        write(bytes);
      }
      const reader = daemon.stdout.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done || left) {
          break;
        }
        socket.send(value);
        unacked += value.byteLength;
        while (unacked > WINDOW_BYTES && !left) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
      if (!left) {
        socket.close(1000, "the sandbox stopped");
      }
    } catch (error) {
      if (!left) {
        socket.close(TERMINAL_CLOSED.failed, closeReason(formatError(error)));
      }
    }
  };

  return {
    /** Settles once the daemon ended or its client left. */
    ended: run(),
    receive: (data: string | ArrayBuffer) => {
      if (typeof data !== "string") {
        write(new Uint8Array(data));
        return;
      }
      const taken = Number(data);
      if (Number.isSafeInteger(taken) && taken > 0) {
        unacked = Math.max(0, unacked - taken);
        wake?.();
      }
    },
    leave,
  };
}

export function isDaemonToken(token: string): boolean {
  return /^[0-9a-f]{32}$/.test(token);
}

const PING_FRAME = 6;

/** What a desktop viewer sends by itself, every second while it is open, which is nobody using the machine. */
const DESKTOP_BOOKKEEPING = new Set(["ping", "feedback", "display-presented"]);

/** Whether a desktop viewer's control message is its own bookkeeping rather than someone's input. */
export function isDesktopBookkeeping(data: unknown): boolean {
  if (typeof data !== "string" || !data.startsWith("{")) {
    return false;
  }
  try {
    const message: unknown = JSON.parse(data);
    return (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      typeof message.type === "string" &&
      DESKTOP_BOOKKEEPING.has(message.type)
    );
  } catch {
    return false;
  }
}

/** Whether a client's bytes for the daemon are nothing but its keepalive, which is no work. */
export function isOnlyPings(data: ArrayBuffer): boolean {
  const view = new DataView(data);
  let at = 0;
  while (at + 5 <= view.byteLength) {
    if (view.getUint8(at + 4) !== PING_FRAME) {
      return false;
    }
    at += 4 + view.getUint32(at);
  }
  return at > 0 && at === view.byteLength;
}
