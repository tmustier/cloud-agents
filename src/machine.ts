import { types } from "node:util";
import { formatError, parseJsonObject } from "./parse.ts";
import { TERMINAL_CLOSED } from "./terminal.ts";
import { closeReason } from "./websocket-close.ts";

// agent-default (not a user rule): 2026-12-22 — bytes in flight before the daemon has to wait for its client.
const WINDOW_BYTES = 4 * 1024 * 1024;

export type DaemonProcess = Pick<ExecProcess, "kill"> & {
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
};

type ClientSocket = Pick<WebSocket, "send" | "close">;

type RelayState =
  | { readonly kind: "opening"; readonly early: Array<Uint8Array> }
  | {
      readonly kind: "streaming";
      readonly daemon: DaemonProcess;
      readonly input: WritableStreamDefaultWriter<Uint8Array>;
      readonly reader: ReadableStreamDefaultReader<Uint8Array>;
    }
  | { readonly kind: "closed" };

/**
 * Serves `GET /agents/:id/machine?token=`: binary frames are the stdin and stdout of `pi-env serve --token <token>` in
 * the agent's sandbox. The client's text frames are numbers, the bytes it took since the last one.
 */
export function relayDaemon(socket: ClientSocket, open: () => Promise<DaemonProcess>) {
  let state: RelayState = { kind: "opening", early: [] };
  let unacked = 0;
  let wake: (() => void) | undefined;

  const write = (bytes: Uint8Array) => {
    if (state.kind === "opening") {
      state.early.push(bytes);
      return;
    }
    if (state.kind === "streaming") {
      // A failed write means the daemon ended, which its output's end reports.
      state.input.write(bytes).catch(() => {});
    }
  };
  const leave = () => {
    const previous = state;
    state = { kind: "closed" };
    wake?.();
    if (previous.kind === "opening") {
      previous.early.length = 0;
    } else if (previous.kind === "streaming") {
      previous.input.close().catch(() => {});
      previous.reader.cancel().catch(() => {});
      previous.daemon.kill();
    }
  };

  const run = async () => {
    try {
      const daemon = await open();
      if (daemon.stdin === null || daemon.stdout === null) {
        daemon.kill();
        throw new Error("Container exec did not expose stdio streams");
      }
      const input = daemon.stdin.getWriter();
      const reader = daemon.stdout.getReader();
      if (state.kind !== "opening") {
        input.close().catch(() => {});
        reader.cancel().catch(() => {});
        daemon.kill();
        return;
      }
      const pending = state.early.splice(0);
      state = { kind: "streaming", daemon, input, reader };
      for (const bytes of pending) {
        write(bytes);
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done || state.kind !== "streaming") {
          break;
        }
        socket.send(value);
        unacked += value.byteLength;
        while (unacked > WINDOW_BYTES && state.kind === "streaming") {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
      if (state.kind === "streaming") {
        socket.close(1000, "the sandbox stopped");
      }
    } catch (error) {
      if (state.kind !== "closed") {
        socket.close(TERMINAL_CLOSED.failed, closeReason(formatError(error)));
      }
    } finally {
      leave();
    }
  };

  return {
    /** Settles once the daemon ended or its client left. */
    ended: run(),
    receive: (data: string | ArrayBuffer) => {
      if (state.kind === "closed") {
        return;
      }
      if (typeof data !== "string") {
        write(new Uint8Array(data));
        return;
      }
      const taken = Number(data);
      if (Number.isSafeInteger(taken) && taken > 0 && taken <= unacked) {
        unacked -= taken;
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
const REQUEST_FRAME = 1;
const TERMINAL_BOOKKEEPING = new Set(["ptyForeground", "ptyList", "ptyResize"]);

/** What a desktop viewer sends by itself, every second while it is open, which is nobody using the machine. */
const DESKTOP_BOOKKEEPING = new Set(["ping", "feedback", "display-presented"]);

/** Whether a desktop viewer's control message is its own bookkeeping rather than someone's input. */
export function isDesktopBookkeeping(data: unknown): boolean {
  // Waymote retries acquisition every two seconds while another viewer has control.
  if (data === "acquire" || data === "release") {
    return true;
  }
  // Waymote's 16-byte control record has its type at byte 1: release-all (5) and resize (6).
  if (types.isArrayBuffer(data) && data.byteLength === 16) {
    const type = new DataView(data).getUint8(1);
    return type === 5 || type === 6;
  }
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

/** Whether the pi-env frames are only pings and automatic terminal status requests. */
export function isDaemonBookkeeping(data: ArrayBuffer): boolean {
  const view = new DataView(data);
  let at = 0;
  while (at + 5 <= view.byteLength) {
    const end = at + 4 + view.getUint32(at);
    if (end > view.byteLength || end < at + 13) {
      return false;
    }
    const type = view.getUint8(at + 4);
    if (type !== PING_FRAME) {
      // pi-env: length, type, id, JSON length, JSON, then any payload.
      if (type !== REQUEST_FRAME || at + 13 + view.getUint32(at + 9) !== end) {
        return false;
      }
      try {
        const raw = new TextDecoder().decode(new Uint8Array(data, at + 13, end - at - 13));
        const op = parseJsonObject(raw)["op"];
        if (typeof op !== "string" || !TERMINAL_BOOKKEEPING.has(op)) {
          return false;
        }
      } catch {
        return false;
      }
    }
    at = end;
  }
  return at > 0 && at === view.byteLength;
}
