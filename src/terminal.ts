import { formatError, isJsonObject } from "./parse.ts";

/**
 * The terminal socket's protocol, `GET /agents/:id/terminal?cols&rows`. Binary frames are the shell's bytes both ways.
 * Text frames are these messages. The server sends `attached`, the shell's recent output, then `live`.
 */
export type TerminalServerMessage =
  | { type: "attached" }
  | { type: "live" }
  | { type: "exit"; code: number }
  | { type: "failed"; reason: string }
  | { type: "pong" };

export type TerminalClientMessage =
  | { type: "resize"; cols: number; rows: number }
  /** Bytes shown since the last `ack`, the recent output included. */
  | { type: "ack"; bytes: number }
  | { type: "ping" };

export type TerminalSize = { cols: number; rows: number };

/** Close codes after which a client should not connect again by itself. */
export const TERMINAL_CLOSED = { exited: 4000, elsewhere: 4001, failed: 4002 } as const;

// agent-default (not a user rule): 2026-12-22 — recent output kept for whoever attaches next.
const REPLAY_BYTES = 256 * 1024;
// agent-default (not a user rule): 2026-12-22 — output in flight before the shell has to wait for its viewer.
const WINDOW_BYTES = 512 * 1024;
// agent-default (not a user rule): 2026-12-22 — a viewer this far behind for this long is dropped.
const STALLED_MS = 30_000;
// agent-default (not a user rule): 2026-12-22 — how long a shell outlives its last viewer.
const DETACHED_MS = 15 * 60 * 1000;
const KEEP_ALIVE_MS = 30_000;
const SIGHUP = 1;

export type ShellProcess = Pick<ExecProcess, "exitCode" | "kill" | "resize"> & {
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
};

type ViewerSocket = Pick<WebSocket, "send" | "close">;

type Attachment = {
  /** Settles once the shell shows, or could not. */
  shown: Promise<void>;
  receive: (data: string | ArrayBuffer) => void;
  leave: () => void;
};

type Viewer = { socket: ViewerSocket; size: TerminalSize; live: boolean; unacked: number };

type Shell = { process: ShellProcess; input: WritableStreamDefaultWriter<Uint8Array> };

/** One shell in an agent's sandbox, shown to one viewer at a time. It outlives its viewer for a while. */
export class SandboxTerminal {
  readonly #open: (size: TerminalSize) => Promise<ShellProcess>;
  readonly #onInput: () => void;
  readonly #onQuiet: () => Promise<void>;
  readonly #keepAlive: () => Promise<void>;
  #shell: Shell | undefined;
  #starting: Promise<Shell> | undefined;
  #viewer: Viewer | undefined;
  #replay: Array<Uint8Array> = [];
  #replayBytes = 0;
  #wake: (() => void) | undefined;
  #expiry: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(options: {
    open: (size: TerminalSize) => Promise<ShellProcess>;
    onInput: () => void;
    /** The viewer left or the shell ended. */
    onQuiet: () => Promise<void>;
    /** Called while a shell waits without a viewer, which alone would not keep its Durable Object in memory. */
    keepAlive: () => Promise<void>;
  }) {
    this.#open = options.open;
    this.#onInput = options.onInput;
    this.#onQuiet = options.onQuiet;
    this.#keepAlive = options.keepAlive;
  }

  /** Shows the shell on `socket`, starting one if there is none. The caller passes on what the socket receives. */
  attach(socket: ViewerSocket, size: TerminalSize): Attachment {
    this.#viewer?.socket.close(TERMINAL_CLOSED.elsewhere, "opened elsewhere");
    const viewer: Viewer = { socket, size, live: false, unacked: 0 };
    this.#viewer = viewer;
    this.#wake?.();
    this.#clearTimers();
    return {
      shown: this.#show(viewer),
      receive: (data) => this.#receive(viewer, data),
      leave: () => this.#leave(viewer),
    };
  }

  async #show(viewer: Viewer): Promise<void> {
    const { socket } = viewer;
    let shell: Shell;
    try {
      shell = await this.#running(viewer.size);
    } catch (error) {
      send(socket, { type: "failed", reason: formatError(error) });
      socket.close(TERMINAL_CLOSED.failed, "failed");
      return;
    }
    if (this.#viewer !== viewer || this.#shell !== shell) {
      return;
    }
    shell.process.resize(viewer.size.cols, viewer.size.rows);
    send(socket, { type: "attached" });
    for (const chunk of this.#replay) {
      sendRaw(socket, chunk);
      viewer.unacked += chunk.byteLength;
    }
    send(socket, { type: "live" });
    viewer.live = true;
  }

  /** Ends the shell and everything it runs in front. */
  end(): void {
    this.#clearTimers();
    this.#shell?.process.kill(SIGHUP);
  }

  async #running(size: TerminalSize): Promise<Shell> {
    if (this.#shell !== undefined) {
      return this.#shell;
    }
    if (this.#starting === undefined) {
      const starting = this.#start(size);
      this.#starting = starting;
      const done = () => {
        this.#starting = undefined;
      };
      starting.then(done, done);
    }
    return this.#starting;
  }

  async #start(size: TerminalSize): Promise<Shell> {
    const process = await this.#open(size);
    if (process.stdin === null || process.stdout === null) {
      throw new Error("Container exec did not expose stdio streams");
    }
    const input: WritableStreamDefaultWriter<Uint8Array> = process.stdin.getWriter();
    const shell: Shell = { process, input };
    this.#shell = shell;
    this.#replay = [];
    this.#replayBytes = 0;
    void this.#pump(shell, process.stdout);
    if (this.#viewer === undefined) {
      this.#waitForViewer();
    }
    return shell;
  }

  async #pump(shell: Shell, output: ReadableStream<Uint8Array>): Promise<void> {
    const reader = output.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        this.#remember(value);
        const viewer = this.#viewer;
        if (viewer?.live) {
          sendRaw(viewer.socket, value);
          viewer.unacked += value.byteLength;
        }
        await this.#caughtUp();
      }
    } catch {
      // The sandbox went away under the shell; its exit below says so.
    }
    const code = await shell.process.exitCode.catch(() => -1);
    this.#shell = undefined;
    this.#clearTimers();
    const viewer = this.#viewer;
    if (viewer !== undefined) {
      this.#viewer = undefined;
      send(viewer.socket, { type: "exit", code });
      viewer.socket.close(TERMINAL_CLOSED.exited, "exited");
    }
    await this.#onQuiet();
  }

  /** Waits while the viewer is too far behind, which in turn makes the program wait. */
  async #caughtUp(): Promise<void> {
    const viewer = this.#viewer;
    if (viewer === undefined || viewer.unacked <= WINDOW_BYTES) {
      return;
    }
    const stalled = setTimeout(() => {
      viewer.socket.close(1013, "too far behind");
      this.#leave(viewer);
    }, STALLED_MS);
    while (this.#viewer === viewer && viewer.unacked > WINDOW_BYTES) {
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
    this.#wake = undefined;
    clearTimeout(stalled);
  }

  #remember(chunk: Uint8Array): void {
    this.#replay.push(chunk);
    this.#replayBytes += chunk.byteLength;
    while (this.#replayBytes > REPLAY_BYTES && this.#replay.length > 1) {
      this.#replayBytes -= this.#replay.shift()?.byteLength ?? 0;
    }
  }

  #receive(viewer: Viewer, data: string | ArrayBuffer): void {
    if (this.#viewer !== viewer) {
      return;
    }
    if (typeof data !== "string") {
      if (viewer.live && this.#shell !== undefined) {
        this.#onInput();
        // A failed write means the shell ended, which its output's end reports.
        this.#shell.input.write(new Uint8Array(data)).catch(() => {});
      }
      return;
    }
    const message = parseTerminalMessage(data);
    if (message?.type === "resize") {
      viewer.size = { cols: message.cols, rows: message.rows };
      if (viewer.live) {
        this.#shell?.process.resize(message.cols, message.rows);
      }
    } else if (message?.type === "ack") {
      viewer.unacked = Math.max(0, viewer.unacked - message.bytes);
      this.#wake?.();
    } else if (message?.type === "ping") {
      send(viewer.socket, { type: "pong" });
    }
  }

  #leave(viewer: Viewer): void {
    if (this.#viewer !== viewer) {
      return;
    }
    this.#viewer = undefined;
    this.#wake?.();
    if (this.#shell !== undefined) {
      this.#waitForViewer();
      void this.#onQuiet();
    }
  }

  #waitForViewer(): void {
    this.#clearTimers();
    this.#expiry = setTimeout(() => this.end(), DETACHED_MS);
    this.#heartbeat = setInterval(() => {
      // Missing one beat is harmless; the next one tries again.
      this.#keepAlive().catch(() => {});
    }, KEEP_ALIVE_MS);
  }

  #clearTimers(): void {
    clearTimeout(this.#expiry);
    clearInterval(this.#heartbeat);
  }
}

function send(socket: ViewerSocket, message: TerminalServerMessage): void {
  sendRaw(socket, JSON.stringify(message));
}

function sendRaw(socket: ViewerSocket, data: string | Uint8Array): void {
  try {
    socket.send(data);
  } catch {
    // The socket closed first; its close event detaches the viewer.
  }
}

function isCellCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1000;
}

export function parseTerminalSize(cols: unknown, rows: unknown): TerminalSize | undefined {
  return isCellCount(cols) && isCellCount(rows) ? { cols, rows } : undefined;
}

export function parseTerminalMessage(text: string): TerminalClientMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isJsonObject(value)) {
    return undefined;
  }
  if (value["type"] === "ping") {
    return { type: "ping" };
  }
  if (value["type"] === "resize") {
    const size = parseTerminalSize(value["cols"], value["rows"]);
    return size === undefined ? undefined : { type: "resize", ...size };
  }
  const bytes = value["bytes"];
  if (value["type"] === "ack" && typeof bytes === "number" && bytes >= 0) {
    return { type: "ack", bytes };
  }
  return undefined;
}
