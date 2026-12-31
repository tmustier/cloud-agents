import { SharedNetwork } from "./network.ts";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunnerControlMessage } from "../src/runner-protocol.ts";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  parseRunnerControlMessage,
} from "../src/runner-protocol.ts";

// agent-default (not a user rule): 2026-12-09 — heartbeat interval and reconnect backoff caps for the outbound runner daemon.
const PING_INTERVAL_MS = 25_000;
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

export type StartRunnerOptions = {
  shareNetwork?: boolean;
  workerUrl: string;
  runnerId: string;
  token: string;
  cwd: string;
};

/**
 * Resolves the prebuilt native `pi-env` daemon binary shipped with `@earendil-works/pi-env` for this OS/arch.
 */
export function resolveLocalPiEnvBinary(): string {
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
 * Runs a long-lived outbound runner daemon that connects to the Worker's `Runner` Durable Object,
 * multiplexes `pi-env serve` child processes per session, and reconnects automatically with backoff.
 */
export async function runOutboundRunner(options: StartRunnerOptions): Promise<void> {
  const piEnvBin = resolveLocalPiEnvBinary();
  const capabilities = detectCapabilities();
  if (options.shareNetwork) {
    capabilities.push("network", "connect");
  }
  const wsUrl = toWebSocketUrl(options.workerUrl, options.runnerId);
  let stopping = false;
  let cancelBackoff: (() => void) | undefined;
  let activeWs: WebSocket | undefined;
  let backoffMs = INITIAL_BACKOFF_MS;

  const stop = () => {
    stopping = true;
    cancelBackoff?.();
    activeWs?.close(1000, "runner shutting down");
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
        piEnvBin,
        capabilities,
        options,
        onSocket: (ws) => {
          activeWs = ws;
        },
      });
      activeWs = undefined;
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
  piEnvBin: string;
  capabilities: Array<string>;
  options: StartRunnerOptions;
  onSocket: (ws: WebSocket) => void;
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
    input.onSocket(ws);

    let pingTimer: ReturnType<typeof setInterval> | undefined;
    const finish = () => {
      if (phase === "closed") {
        return;
      }
      phase = "closed";
      if (pingTimer !== undefined) {
        clearInterval(pingTimer);
      }
      network?.disconnect();
      cleanupSessions();
      resolve(wasOpen);
    };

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
      pingTimer = setInterval(() => {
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
      let child: ChildProcess;
      try {
        child = spawn(input.piEnvBin, ["serve", "--token", token], {
          cwd: cwd ?? input.options.cwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: process.env,
        });
      } catch {
        notifyClosed("Could not start pi-env");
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
      child.on("close", (code) => end(`pi-env exited (${code ?? "signal"})`));
      child.on("error", (err) => end(`pi-env error: ${err.message}`));
      child.stdin?.on("error", (err) => {
        if (isCurrent()) {
          end(`pi-env input error: ${err.message}`);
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
