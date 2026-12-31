import { exports } from "cloudflare:workers";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { posix, win32 } from "node:path";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type {
  ConnectionOptions,
  RemoteInfo,
  Reply,
  RequestOptions,
  Transport,
  TransportEvents,
} from "@earendil-works/pi-env";
import { parseRunnerControlMessage, runnerDoName } from "./runner-protocol";
import { runnerReads } from "./runner-reads";

// agent-default (not a user rule): 2026-12-09 — close idle runner session WebSocket so the Agent DO can hibernate.
const CONNECTION_IDLE_MS = 2 * 60 * 1000;

type ConnectionPayload = Parameters<Connection["request"]>[1];

/** `folder` as a path on the runner's machine: `~` is its home, and the rest is relative to where the runner works. */
export function folderOnRunner(folder: string, info: Pick<RemoteInfo, "cwd" | "home" | "os">) {
  const paths = info.os === "windows" ? win32 : posix;
  const expanded = /^~(?=$|[\\/])/.test(folder) ? paths.join(info.home, folder.slice(1)) : folder;
  return paths.resolve(info.cwd, expanded);
}

class TrackedRunnerConnection extends Connection {
  readonly #folder: string;
  readonly #onFolder: (cwd: string) => void;
  readonly #onStart: () => void;
  readonly #onFinish: () => void;

  constructor(
    options: ConnectionOptions,
    folder: string,
    onFolder: (cwd: string) => void,
    onStart: () => void,
    onFinish: () => void,
  ) {
    super(options);
    this.#folder = folder;
    this.#onFolder = onFolder;
    this.#onStart = onStart;
    this.#onFinish = onFinish;
  }

  override async info(signal?: AbortSignal): Promise<RemoteInfo> {
    const info = await super.info(signal);
    const cwd = folderOnRunner(this.#folder, info);
    this.#onFolder(cwd);
    return { ...info, cwd };
  }

  override async request(
    op: string,
    json: ConnectionPayload,
    options?: RequestOptions,
  ): Promise<Reply> {
    this.#onStart();
    try {
      return await super.request(op, json, options);
    } finally {
      this.#onFinish();
    }
  }
}

export type RunnerTargetOptions = {
  loadOwner: () => Promise<string>;
  runnerId: string;
  cwd?: string;
};

/**
 * Swappable `ExecutionEnv` target that speaks `pi-env` over a WebSocket relayed through the
 * owner's paired `Runner` Durable Object to an outbound Mac/Rex runner daemon.
 */
export class RunnerTarget {
  readonly read = runnerReads(() => this.#current?.connection);
  readonly #loadOwner: () => Promise<string>;
  readonly #runnerId: string;
  readonly #cwd: string;
  #epoch = 0;
  #current: { gen: number; connection: Connection; env: ExecutionEnv } | undefined;
  #active = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;

  constructor(options: RunnerTargetOptions) {
    this.#loadOwner = options.loadOwner;
    this.#runnerId = options.runnerId;
    this.#cwd = options.cwd ?? ".";
  }

  get running(): boolean {
    return this.#current !== undefined;
  }

  env(): ExecutionEnv {
    if (this.#current === undefined) {
      const gen = ++this.#epoch;
      const connection = new TrackedRunnerConnection(
        { transport: (token, events) => this.#open(gen, token, events) },
        this.#cwd,
        (cwd) => {
          env.cwd = cwd;
        },
        () => {
          if (this.#current?.gen !== gen) {
            return;
          }
          this.#active++;
          this.#touch();
        },
        () => {
          if (this.#current?.gen !== gen) {
            return;
          }
          this.#active = Math.max(0, this.#active - 1);
          this.#touch();
        },
      );
      const env = new RemoteExecutionEnv({
        connection,
        id: `runner:${this.#runnerId}`,
        cwd: this.#cwd,
      });
      this.#current = { gen, connection, env };
      this.#active = 0;
    }
    this.#touch();
    return this.#current.env;
  }

  stop(): Promise<void> {
    this.#epoch++;
    this.#disconnect();
    return Promise.resolve();
  }

  #touch(): void {
    clearTimeout(this.#idle);
    if (this.#active > 0) {
      return;
    }
    this.#idle = setTimeout(() => {
      this.#disconnect();
    }, CONNECTION_IDLE_MS);
  }

  #disconnect(): void {
    clearTimeout(this.#idle);
    void this.#current?.connection.close();
    this.#current = undefined;
    this.#active = 0;
  }

  async #open(epoch: number, token: string, events: TransportEvents): Promise<Transport> {
    if (epoch !== this.#epoch) {
      throw new Error("Runner target was stopped while connecting");
    }
    const owner = await this.#loadOwner();
    const sessionId = crypto.randomUUID().slice(0, 12);
    const headers = new Headers({
      upgrade: "websocket",
      "x-session-id": sessionId,
      "x-pi-env-token": token,
    });
    const runner = exports.Runner.getByName(runnerDoName(owner, this.#runnerId));
    const response = await runner.fetch(
      new Request("https://runner.internal/session", { headers }),
    );
    const ws = response.webSocket;
    if (response.status !== 101 || ws === null) {
      const detail = await response.text().catch(() => `HTTP ${response.status}`);
      throw new Error(
        `Could not use runner "${this.#runnerId}": ${detail}.${response.status === 503 ? ` To be woken once it can run commands, call \`runner_watch({"action":"watch","runner":"${this.#runnerId}"})\` and end this turn.` : ""}`,
      );
    }
    if (epoch !== this.#epoch) {
      ws.accept();
      ws.close(1000, "stopped while connecting");
      throw new Error("Runner target was stopped while connecting");
    }
    // Deliver binary frames synchronously as ArrayBuffer (default is Blob) and attach listeners before accept().
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        const message = parseRunnerControlMessage(event.data);
        if (message?.type === "log") {
          events.log(message.line);
        } else if (message?.type === "close") {
          events.end(`runner session closed: ${message.reason ?? "no reason given"}`);
        }
      } else {
        const bytes = toUint8Array(event.data);
        if (bytes !== undefined) {
          events.data(bytes);
        }
      }
    });
    ws.addEventListener("close", (event) => {
      events.end(`runner session closed (${event.code}${event.reason ? `: ${event.reason}` : ""})`);
    });
    ws.addEventListener("error", () => {
      events.end("runner websocket error");
    });
    ws.accept();
    // Signal Runner DO that our listeners are attached so it can now spawn `pi-env serve` on the runner.
    ws.send("ready");
    return {
      write: (bytes) => {
        try {
          ws.send(bytes.slice());
        } catch {
          events.end("runner websocket write failed");
        }
      },
      close: () => {
        try {
          ws.close(1000, "closed");
        } catch {
          // Ignore already-closed socket.
        }
      },
    };
  }
}

function toUint8Array(value: unknown): Uint8Array | undefined {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  }
  if (Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.prototype.toString verified ArrayBuffer tag.
    return new Uint8Array(value as ArrayBuffer);
  }
  return undefined;
}
