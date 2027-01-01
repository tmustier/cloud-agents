import { SharedNetwork } from "./network.ts";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatError } from "../src/parse.ts";
import type { RunnerControlMessage } from "../src/runner-protocol.ts";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  parseRunnerControlMessage,
} from "../src/runner-protocol.ts";

// agent-default (not a user rule): 2026-12-09 — heartbeat interval and reconnect backoff caps for the outbound runner daemon.
const PING_INTERVAL_MS = Number(process.env["CLOUD_AGENTS_RUNNER_PING_MS"] ?? 25_000);
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
// agent-default (not a user rule): 2026-12-31 — for the Worker to answer a goodbye; over a dead connection none comes.
const GOODBYE_MS = 2000;

export type StartRunnerOptions = {
  shareNetwork?: boolean;
  workerUrl: string;
  runnerId: string;
  token: string;
  cwd: string;
  /** Asked when no session runs: whether to end, so that a service manager starts the copy that replaced this one. */
  isReplaced?: () => boolean;
};

/** The helper of a runner that has its own copy of everything (`cli/runner-copy.ts`), beside its code. */
export const OWN_HELPER = join(import.meta.dirname, "..", "bin", "pi-env");

/**
 * Resolves the prebuilt native `pi-env` daemon binary: this copy's own, or the one shipped with
 * `@earendil-works/pi-env` for this OS/arch.
 */
export function resolveLocalPiEnvBinary(): string {
  if (existsSync(OWN_HELPER)) {
    return OWN_HELPER;
  }
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-env"));
  const pkgDir = join(dirname(entry), "..");
  const platform =
    process.platform === "darwin"
      ? "darwin"
      : process.platform === "linux"
        ? "linux"
        : process.platform === "win32"
          ? "windows"
          : process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const exe = platform === "windows" ? "pi-env.exe" : "pi-env";
  const candidate = join(pkgDir, "bin", `pi-env-${platform}-${arch}`, exe);
  if (!existsSync(candidate)) {
    throw new Error(`No prebuilt pi-env binary found at ${candidate}`);
  }
  return candidate;
}

/** What a failed start says, its code first: a reader may see only the beginning. */
export function startFailure(error: unknown, cwd: string): string {
  if (!existsSync(cwd)) {
    // Node blames the program when it is the folder that is missing.
    return `ENOENT: the folder ${cwd} is not on this machine`;
  }
  const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
  return `${code === undefined ? "" : `${code}: `}could not start pi-env: ${formatError(error)}`;
}

function detectCapabilities(): Array<string> {
  const caps = ["pi-env"];
  try {
    execFileSync("which", ["rex"], { stdio: "ignore" });
    caps.push("rex");
  } catch {
    // rex is optional on non-Rex hosts.
  }
  return caps;
}

function toWebSocketUrl(httpUrl: string, runnerId: string): string {
  const url = new URL(httpUrl);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.pathname = `/runners/${encodeURIComponent(runnerId)}/connect`;
  url.search = "";
  return url.toString();
}

/**
 * Runs, until told to stop, an outbound runner daemon that connects to the Worker's `Runner` Durable Object,
 * multiplexes `pi-env serve` child processes per session, and reconnects automatically with backoff.
 */
export async function runOutboundRunner(options: StartRunnerOptions): Promise<void> {
  const capabilities = detectCapabilities();
  if (options.shareNetwork) {
    capabilities.push("network", "connect");
  }
  const wsUrl = toWebSocketUrl(options.workerUrl, options.runnerId);
  let stopping = false;
  let cancelBackoff: (() => void) | undefined;
  let leave: (() => void) | undefined;
  let backoffMs = INITIAL_BACKOFF_MS;

  const stop = () => {
    stopping = true;
    cancelBackoff?.();
    leave?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log(
    `[runner:${options.runnerId}] starting (cwd=${options.cwd}, capabilities=${capabilities.join(",")})`,
  );

  try {
    while (!stopping) {
      const connected = await connectOnce({
        wsUrl,
        capabilities,
        options,
        onReplaced: () => {
          console.log(`[runner:${options.runnerId}] a newer copy is in place; ending to start it`);
          stop();
        },
        onLeave: (leaving) => {
          leave = leaving;
        },
      });
      leave = undefined;
      if (stopping) {
        return;
      }
      if (connected) {
        backoffMs = INITIAL_BACKOFF_MS;
      }
      console.log(`[runner:${options.runnerId}] reconnecting in ${backoffMs}ms...`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, backoffMs);
        cancelBackoff = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      cancelBackoff = undefined;
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

type RunnerConnectionPhase = "connecting" | "open" | "closed";

type RunnerSession =
  | {
      readonly kind: "spawning";
      readonly child: ChildProcess;
      readonly pendingStdin: Array<Uint8Array>;
    }
  | { readonly kind: "opened"; readonly child: ChildProcess };

function safeSend(ws: WebSocket, data: string | Uint8Array): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(data);
    return true;
  } catch {
    return false;
  }
}

async function connectOnce(input: {
  wsUrl: string;
  capabilities: Array<string>;
  options: StartRunnerOptions;
  onLeave: (leave: () => void) => void;
  onReplaced: () => void;
}): Promise<boolean> {
  const network = input.options.shareNetwork ? new SharedNetwork() : undefined;
  const sessions = new Map<string, RunnerSession>();
  let phase: RunnerConnectionPhase = "connecting";
  let wasOpen = false;

  const cleanupSessions = () => {
    for (const session of sessions.values()) {
      session.child.kill();
    }
    sessions.clear();
  };

  return new Promise<boolean>((resolve) => {
    const ws = openAuthenticatedWebSocket(input.wsUrl, input.options.token);
    ws.binaryType = "arraybuffer";
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let goodbyeTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (phase === "closed") {
        return;
      }
      phase = "closed";
      if (pingTimer !== undefined) {
        clearInterval(pingTimer);
      }
      clearTimeout(goodbyeTimer);
      network?.disconnect();
      cleanupSessions();
      resolve(wasOpen);
    };
    input.onLeave(() => {
      ws.close(1000, "runner shutting down");
      if (phase !== "closed") {
        goodbyeTimer ??= setTimeout(finish, GOODBYE_MS);
      }
    });

    ws.addEventListener("open", () => {
      if (phase !== "connecting") {
        return;
      }
      phase = "open";
      wasOpen = true;
      console.log(`[runner:${input.options.runnerId}] connected to ${input.wsUrl}`);
      safeSend(
        ws,
        JSON.stringify({
          type: "hello",
          hostname: hostname(),
          platform: `${process.platform}-${process.arch}`,
          cwd: input.options.cwd,
          capabilities: input.capabilities,
        }),
      );
      let isAnswered = true;
      ws.addEventListener("message", () => {
        isAnswered = true;
      });
      pingTimer = setInterval(() => {
        if (sessions.size === 0 && input.options.isReplaced?.() === true) {
          input.onReplaced();
          return;
        }
        if (!isAnswered) {
          console.log(`[runner:${input.options.runnerId}] the Worker stopped answering`);
          ws.close();
          finish();
          return;
        }
        isAnswered = false;
        safeSend(ws, JSON.stringify({ type: "ping", ts: Date.now() }));
      }, PING_INTERVAL_MS);
    });

    const openSession = ({
      sessionId,
      cwd,
      token,
    }: Extract<RunnerControlMessage, { type: "open" }>) => {
      if (sessions.has(sessionId)) {
        return;
      }
      const notifyClosed = (reason: string) => {
        safeSend(ws, JSON.stringify({ type: "close", sessionId, reason }));
      };
      const folder = (cwd ?? input.options.cwd).replace(/^~(?=$|\/)/, homedir());
      const helperEnv: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (!key.startsWith("CLOUD_AGENTS_")) {
          helperEnv[key] = value;
        }
      }
      let child: ChildProcess;
      try {
        child = spawn(resolveLocalPiEnvBinary(), ["serve", "--token", token], {
          cwd: folder,
          stdio: ["pipe", "pipe", "pipe"],
          env: helperEnv,
        });
      } catch (error) {
        notifyClosed(startFailure(error, folder));
        return;
      }
      const spawning: RunnerSession = { kind: "spawning", child, pendingStdin: [] };
      sessions.set(sessionId, spawning);
      const isCurrent = () => sessions.get(sessionId)?.child === child;
      const active = () => isCurrent() && phase === "open" && ws.readyState === WebSocket.OPEN;
      const end = (reason: string) => {
        if (isCurrent()) {
          sessions.delete(sessionId);
          notifyClosed(reason);
        }
      };
      child.once("spawn", () => {
        const current = sessions.get(sessionId);
        if (current !== spawning || !active()) {
          return;
        }
        sessions.set(sessionId, { kind: "opened", child });
        safeSend(ws, JSON.stringify({ type: "opened", sessionId }));
        for (const bytes of spawning.pendingStdin.splice(0)) {
          if (sessions.get(sessionId)?.kind !== "opened" || !child.stdin || child.stdin.destroyed) {
            break;
          }
          child.stdin.write(bytes);
        }
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        if (active()) {
          safeSend(ws, encodeRunnerDataFrame(sessionId, chunk));
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (active()) {
          safeSend(ws, JSON.stringify({ type: "log", sessionId, line: chunk.toString("utf8") }));
        }
      });
      let inputError: string | undefined;
      child.on("close", (code, signal) =>
        end(
          code === null && inputError !== undefined
            ? inputError
            : `pi-env exited (${code ?? signal})`,
        ),
      );
      child.on("error", (err) => end(startFailure(err, folder)));
      // Node can report EPIPE on stdin before the exit of a helper that quit by itself: its close says why.
      child.stdin?.on("error", (err) => {
        if (isCurrent()) {
          inputError = `pi-env input error: ${err.message}`;
          child.kill();
        }
      });
    };

    ws.addEventListener("message", (event) => {
      if (phase === "closed") {
        return;
      }
      if (typeof event.data === "string") {
        const msg = parseRunnerControlMessage(event.data);
        if (msg && "id" in msg) {
          network?.control(ws, msg);
          return;
        }
        if (msg === undefined) {
          return;
        }
        if (msg.type === "open") {
          openSession(msg);
          return;
        }
        if (msg.type === "close") {
          const session = sessions.get(msg.sessionId);
          if (session !== undefined) {
            sessions.delete(msg.sessionId);
            session.child.kill();
          }
          return;
        }
        return;
      }

      const bytes = toUint8Array(event.data);
      if (bytes !== undefined) {
        const decoded = decodeRunnerDataFrame(bytes);
        if (decoded === undefined) {
          return;
        }
        if (decoded.sessionId.startsWith("net:")) {
          network?.data(decoded.sessionId, decoded.payload);
          return;
        }
        const session = sessions.get(decoded.sessionId);
        if (session === undefined) {
          return;
        }
        if (session.kind === "spawning") {
          session.pendingStdin.push(decoded.payload);
        } else if (session.child.stdin && !session.child.stdin.destroyed) {
          session.child.stdin.write(decoded.payload);
        }
      }
    });

    ws.addEventListener("close", (event) => {
      console.log(
        `[runner:${input.options.runnerId}] disconnected (${event.code}${event.reason ? `: ${event.reason}` : ""})`,
      );
      finish();
    });

    ws.addEventListener("error", () => {
      finish();
    });
  });
}

export function openAuthenticatedWebSocket(url: string, token: string): WebSocket {
  const init = {
    headers: { authorization: `Bearer ${token}` },
  };
  // Node 22+ undici WebSocket accepts `{ headers }` as the second constructor argument (shadowed by workers-types).
  const constructed: unknown = Reflect.construct(WebSocket, [url, init]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Reflect.construct(WebSocket, ...) returns a WebSocket instance.
  return constructed as WebSocket;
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
