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
  /** Another viewer took the shell. */
  | { type: "elsewhere" }
  | { type: "pong" };

export type TerminalClientMessage =
  | { type: "resize"; cols: number; rows: number }
  /** Bytes shown since the last `ack`, the recent output included. */
  | { type: "ack"; bytes: number }
  | { type: "ping" };

export type TerminalSize = { cols: number; rows: number };

/**
 * Close codes after which a client should not connect again by itself. Chrome can report 1006 instead, as Cloudflare may
 * close twice, so a message says the same before each.
 */
export const TERMINAL_CLOSED = { exited: 4000, elsewhere: 4001, failed: 4002 } as const;

// agent-default (not a user rule): 2026-12-22 — recent output kept for whoever attaches next.
export const REPLAY_BYTES = 256 * 1024;
// agent-default (not a user rule): 2026-12-22 — output in flight before the shell has to wait for its viewer.
const WINDOW_BYTES = 512 * 1024;
// agent-default (not a user rule): 2026-12-22 — a viewer this far behind for this long is dropped.
const STALLED_MS = 30_000;
// agent-default (not a user rule): 2026-12-22 — how long a shell outlives its last viewer.
const DETACHED_MS = 15 * 60 * 1000;
const KEEP_ALIVE_MS = 30_000;

export type ShellProcess = {
  readonly replay: Array<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  /** Undefined if the connection went away without a report from the shell. */
  readonly exitCode: Promise<number | undefined>;
  write(data: Uint8Array): void;
  close(): void;
  resize(cols: number, rows: number): void;
};

/** An attached viewer has no deadline, a detached shell has one, and an ended shell has no record. */
export type ShellDeadline = number | null | undefined;

type KeptShell = {
  remember: (until: ShellDeadline) => void;
  expire: () => Promise<void>;
};

type ViewerSocket = Pick<WebSocket, "send" | "close">;

type Attachment = {
  /** Settles once the shell shows, or could not. */
  shown: Promise<void>;
  receive: (data: string | ArrayBuffer) => void;
  leave: () => void;
};

type Viewer = { socket: ViewerSocket; size: TerminalSize; live: boolean; unacked: number };

export type TerminalPhaseKind =
  | "idle"
  | "starting"
  | "live"
  | "detachedGrace"
  | "expiring"
  | "closed";

type TerminalState =
  | { readonly kind: "idle"; readonly until: ShellDeadline }
  | {
      readonly kind: "starting";
      readonly until: ShellDeadline;
      readonly starting: Promise<ShellProcess>;
    }
  | { readonly kind: "live"; readonly shell: ShellProcess }
  | {
      readonly kind: "detachedGrace";
      readonly shell: ShellProcess | undefined;
      readonly until: number;
      readonly expiry: ReturnType<typeof setTimeout>;
      readonly heartbeat: ReturnType<typeof setInterval>;
    }
  | {
      readonly kind: "expiring";
      readonly until: ShellDeadline;
      readonly done: Promise<void>;
    }
  | { readonly kind: "closed" };

/** One shell in an agent's sandbox, shown to one viewer at a time. It outlives its viewer for a while. */
export class SandboxTerminal {
  readonly #open: (size: TerminalSize, resume: boolean) => Promise<ShellProcess>;
  readonly #kept: KeptShell;
  #until: ShellDeadline;
  readonly #onInput: () => void;
  readonly #onQuiet: () => Promise<void>;
  readonly #keepAlive: () => Promise<void>;
  #state: TerminalState = { kind: "idle", until: undefined };
  #viewer: Viewer | undefined;
  #replay: Array<Uint8Array> = [];
  #replayBytes = 0;
  #wake: (() => void) | undefined;

  constructor(options: {
    open: (size: TerminalSize, resume: boolean) => Promise<ShellProcess>;
    kept: KeptShell;
    onInput: () => void;
    /** The viewer left or the shell ended. */
    onQuiet: () => Promise<void>;
    /** Called while a shell waits without a viewer, which alone would not keep its Durable Object in memory. */
    keepAlive: () => Promise<void>;
  }) {
    this.#open = options.open;
    this.#kept = options.kept;
    this.#onInput = options.onInput;
    this.#onQuiet = options.onQuiet;
    this.#keepAlive = options.keepAlive;
  }

  get phase(): TerminalPhaseKind {
    return this.#state.kind;
  }

  #currentShell(): ShellProcess | undefined {
    return this.#state.kind === "live" || this.#state.kind === "detachedGrace"
      ? this.#state.shell
      : undefined;
  }

  /** Restarts the original grace period after a reset of the agent's object, without opening a shell. */
  recover(until: ShellDeadline): void {
    if (until === undefined) {
      return;
    }
    if (this.#state.kind !== "idle" && this.#state.kind !== "detachedGrace") {
      return;
    }
    const shell = this.#state.kind === "detachedGrace" ? this.#state.shell : undefined;
    this.#enterDetachedGrace(shell, until ?? undefined);
  }

  #rememberDeadline(until: ShellDeadline): void {
    this.#until = until;
    this.#kept.remember(until);
  }

  /** Shows the shell on `socket`, starting one if there is none. The caller passes on what the socket receives. */
  attach(socket: ViewerSocket, size: TerminalSize): Attachment {
    if (this.#viewer !== undefined) {
      send(this.#viewer.socket, { type: "elsewhere" });
      this.#viewer.socket.close(TERMINAL_CLOSED.elsewhere, "opened elsewhere");
    }
    const viewer: Viewer = { socket, size, live: false, unacked: 0 };
    this.#viewer = viewer;
    this.#wake?.();
    if (this.#state.kind === "detachedGrace") {
      clearTimeout(this.#state.expiry);
      clearInterval(this.#state.heartbeat);
      this.#state =
        this.#state.shell !== undefined
          ? { kind: "live", shell: this.#state.shell }
          : { kind: "idle", until: this.#state.until };
    }
    return {
      shown: this.#show(viewer),
      receive: (data) => this.#receive(viewer, data),
      leave: () => this.#leave(viewer),
    };
  }

  async #show(viewer: Viewer): Promise<void> {
    const { socket } = viewer;
    let shell: ShellProcess | undefined;
    try {
      shell = await this.#running(viewer);
    } catch (error) {
      if (this.#viewer === viewer) {
        this.#viewer = undefined;
      }
      send(socket, { type: "failed", reason: formatError(error) });
      socket.close(TERMINAL_CLOSED.failed, "failed");
      return;
    }
    if (shell === undefined || this.#viewer !== viewer || this.#currentShell() !== shell) {
      return;
    }
    this.#rememberDeadline(null);
    shell.resize(viewer.size.cols, viewer.size.rows);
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
    const shell = this.#currentShell();
    if (this.#state.kind === "detachedGrace") {
      clearTimeout(this.#state.expiry);
      clearInterval(this.#state.heartbeat);
    }
    this.#state = { kind: "closed" };
    this.#rememberDeadline(undefined);
    this.#wake?.();
    shell?.close();
  }

  async #running(viewer: Viewer): Promise<ShellProcess | undefined> {
    while (this.#state.kind === "expiring") {
      await this.#state.done;
      if (this.#viewer !== viewer) {
        return undefined;
      }
    }
    if (this.#state.kind === "live") {
      return this.#state.shell;
    }
    if (this.#state.kind === "starting") {
      return this.#state.starting;
    }
    if (this.#state.kind === "detachedGrace") {
      clearTimeout(this.#state.expiry);
      clearInterval(this.#state.heartbeat);
      if (this.#state.shell !== undefined) {
        const { shell } = this.#state;
        this.#state = { kind: "live", shell };
        return shell;
      }
      this.#state = { kind: "idle", until: this.#state.until };
    }
    const until = this.#state.kind === "idle" ? this.#state.until : undefined;
    const starting = this.#start(viewer.size, until);
    this.#state = { kind: "starting", until, starting };
    void starting.catch(() => {
      if (this.#state.kind === "starting" && this.#state.starting === starting) {
        this.#state = { kind: "idle", until };
        this.recover(until);
      }
    });
    return starting;
  }

  async #start(size: TerminalSize, until: ShellDeadline): Promise<ShellProcess> {
    const resume = until === null || (until !== undefined && until > Date.now());
    const shell = await this.#open(size, resume);
    if (this.#state.kind !== "starting") {
      shell.close();
      throw new Error("Terminal closed");
    }
    this.#replay = [];
    this.#replayBytes = 0;
    for (const bytes of shell.replay) {
      this.#remember(bytes);
    }
    if (this.#viewer === undefined) {
      this.#enterDetachedGrace(shell);
    } else {
      this.#state = { kind: "live", shell };
    }
    void this.#pump(shell);
    return shell;
  }

  async #pump(shell: ShellProcess): Promise<void> {
    const reader = shell.stdout.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (this.#currentShell() !== shell) {
          continue;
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
    const code = await shell.exitCode;
    if (this.#currentShell() !== shell) {
      return;
    }
    if (this.#state.kind === "detachedGrace") {
      clearTimeout(this.#state.expiry);
      clearInterval(this.#state.heartbeat);
    }
    const priorUntil = this.#until;
    this.#state = { kind: "idle", until: code === undefined ? priorUntil : undefined };
    const viewer = this.#viewer;
    this.#viewer = undefined;
    if (code === undefined) {
      this.recover(priorUntil);
      viewer?.socket.close(1011, "connection to shell lost");
    } else {
      this.#rememberDeadline(undefined);
      if (viewer !== undefined) {
        send(viewer.socket, { type: "exit", code });
        viewer.socket.close(TERMINAL_CLOSED.exited, "exited");
      }
    }
    await this.#onQuiet();
  }

  /** Pauses the daemon's output until the viewer catches up. */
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
    const shell = this.#currentShell();
    if (typeof data !== "string") {
      if (viewer.live && shell !== undefined) {
        this.#onInput();
        shell.write(new Uint8Array(data));
      }
      return;
    }
    const message = parseTerminalMessage(data);
    if (message?.type === "resize") {
      viewer.size = { cols: message.cols, rows: message.rows };
      if (viewer.live) {
        shell?.resize(message.cols, message.rows);
      }
    } else if (message?.type === "ack" && message.bytes <= viewer.unacked) {
      viewer.unacked -= message.bytes;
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
    if (this.#state.kind === "live") {
      this.#enterDetachedGrace(this.#state.shell);
      void this.#onQuiet();
    }
  }

  #enterDetachedGrace(shell: ShellProcess | undefined, until = Date.now() + DETACHED_MS): void {
    if (this.#state.kind === "detachedGrace") {
      clearTimeout(this.#state.expiry);
      clearInterval(this.#state.heartbeat);
    }
    this.#rememberDeadline(until);
    const expiry = setTimeout(
      () => {
        this.#beginExpire(until);
      },
      Math.max(0, until - Date.now()),
    );
    const heartbeat = setInterval(() => {
      // Missing one beat is harmless; the next one tries again.
      this.#keepAlive().catch(() => {});
    }, KEEP_ALIVE_MS);
    this.#state = { kind: "detachedGrace", shell, until, expiry, heartbeat };
  }

  #beginExpire(until: ShellDeadline): void {
    if (this.#state.kind !== "detachedGrace") {
      return;
    }
    clearTimeout(this.#state.expiry);
    clearInterval(this.#state.heartbeat);
    const shell = this.#state.shell;
    let done: Promise<void> = Promise.resolve();
    done = this.#expire(shell)
      .catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(JSON.stringify({ event: "shell_expiry_failed", error: formatError(error) }));
      })
      .finally(() => {
        if (this.#state.kind === "expiring" && this.#state.done === done) {
          this.#state = { kind: "idle", until: undefined };
        }
      });
    this.#state = { kind: "expiring", until, done };
  }

  async #expire(shell: ShellProcess | undefined): Promise<void> {
    shell?.close();
    if ((await shell?.exitCode) === undefined) {
      await this.#kept.expire();
    }
    this.#rememberDeadline(undefined);
    await this.#onQuiet();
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
  if (
    value["type"] === "ack" &&
    typeof bytes === "number" &&
    Number.isSafeInteger(bytes) &&
    bytes >= 0
  ) {
    return { type: "ack", bytes };
  }
  return undefined;
}
