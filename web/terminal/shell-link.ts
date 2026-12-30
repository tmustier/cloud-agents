import { isJsonObject } from "../../src/parse.ts";
import { TERMINAL_CLOSED } from "../../src/terminal.ts";
import type { TerminalClientMessage, TerminalSize } from "../../src/terminal.ts";

const PING_MS = 20_000;
// agent-default (not a user rule): 2026-12-30 — an iPhone may keep a socket that died in its sleep as open.
const PONG_MS = 4000;
const RETRY_MS = [500, 1000, 2000, 5000];

export type LinkState =
  /** `tries` broke off or were refused since it last was live. */
  | { kind: "connecting"; tries: number }
  | { kind: "live" }
  /** Whoever watches has to ask for another. */
  | { kind: "exited" | "elsewhere" }
  | { kind: "failed"; reason: string };

/** The parts of a WebSocket that it uses. */
type Socket = Pick<WebSocket, "addEventListener" | "binaryType" | "close" | "readyState" | "send">;

export type LinkEvents = {
  /** What follows is the shell's recent output, from an empty screen. */
  attached: () => void;
  bytes: (bytes: Uint8Array) => void;
  state: (state: LinkState) => void;
};

/** The shell in an agent's sandbox. A connection that breaks is made again, as the shell outlives it. */
export class ShellLink {
  readonly #connect: (size: TerminalSize) => Socket;
  readonly #size: () => TerminalSize;
  readonly #on: LinkEvents;
  #socket: Socket | undefined;
  #isLive = false;
  #tries = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #pong: ReturnType<typeof setTimeout> | undefined;
  readonly #ping: ReturnType<typeof setInterval>;

  constructor(connect: (size: TerminalSize) => Socket, size: () => TerminalSize, on: LinkEvents) {
    this.#connect = connect;
    this.#size = size;
    this.#on = on;
    this.#ping = setInterval(() => this.#tell({ type: "ping" }), PING_MS);
    this.#open();
  }

  type(text: string): void {
    this.send(new TextEncoder().encode(text));
  }

  send(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#isLive && bytes.length > 0) {
      this.#socket?.send(bytes);
    }
  }

  resize({ cols, rows }: TerminalSize): void {
    this.#tell({ type: "resize", cols, rows });
  }

  /** Finds out whether the connection still holds, or doesn't wait longer to make another. */
  check(): void {
    if (this.#retry !== undefined) {
      this.#open();
    } else if (this.#isLive && this.#pong === undefined) {
      this.#tell({ type: "ping" });
      this.#pong = setTimeout(() => this.#again(), PONG_MS);
    }
  }

  close(): void {
    clearInterval(this.#ping);
    this.#leave();
  }

  #leave(): void {
    clearTimeout(this.#retry);
    clearTimeout(this.#pong);
    this.#retry = undefined;
    this.#pong = undefined;
    this.#isLive = false;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }

  #tell(message: TerminalClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  #again(): void {
    this.#leave();
    this.#tries += 1;
    this.#on.state({ kind: "connecting", tries: this.#tries });
    this.#retry = setTimeout(() => this.#open(), RETRY_MS[this.#tries - 1] ?? RETRY_MS.at(-1));
  }

  #end(state: LinkState): void {
    this.#leave();
    this.#on.state(state);
  }

  #open(): void {
    this.#leave();
    this.#on.state({ kind: "connecting", tries: this.#tries });
    const asked = this.#size();
    const socket = this.#connect(asked);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      if (this.#socket !== socket) {
        return;
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with binaryType "arraybuffer" a frame is one of these.
      const data = event.data as string | ArrayBuffer;
      if (typeof data === "string") {
        this.#hear(data, asked);
      } else {
        this.#on.bytes(new Uint8Array(data));
        this.#tell({ type: "ack", bytes: data.byteLength });
      }
    });
    socket.addEventListener("close", ({ code }) => {
      if (this.#socket !== socket) {
        return;
      }
      if (code === TERMINAL_CLOSED.exited) {
        this.#end({ kind: "exited" });
      } else if (code === TERMINAL_CLOSED.elsewhere) {
        this.#end({ kind: "elsewhere" });
      } else if (code === TERMINAL_CLOSED.failed) {
        this.#end({ kind: "failed", reason: "The machine didn't start." });
      } else {
        this.#again();
      }
    });
  }

  #hear(data: string, asked: TerminalSize): void {
    const message: unknown = JSON.parse(data);
    if (!isJsonObject(message)) {
      return;
    }
    const { type } = message;
    if (type === "attached") {
      this.#on.attached();
    } else if (type === "live") {
      this.#isLive = true;
      this.#tries = 0;
      const now = this.#size();
      if (now.cols !== asked.cols || now.rows !== asked.rows) {
        this.resize(now);
      }
      this.#on.state({ kind: "live" });
    } else if (type === "exit") {
      this.#end({ kind: "exited" });
    } else if (type === "elsewhere") {
      this.#end({ kind: "elsewhere" });
    } else if (type === "failed") {
      this.#end({ kind: "failed", reason: String(message["reason"]) });
    } else if (type === "pong") {
      clearTimeout(this.#pong);
      this.#pong = undefined;
    }
  }
}
