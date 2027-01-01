import type { MachineProcess } from "./sandbox-machine";
import type { BrokenRequest } from "./guest-tunnel";
import { guestTunnel } from "./guest-tunnel";
import { formatError } from "./parse";

/**
 * Where an agent's relay runs. Every frame crosses between it and the machine, so it belongs beside the machine, not
 * the agent. The name has the region in it, as Cloudflare places an object once, when it is first used.
 */
// agent-default (not a user rule): 2026-12-31 — E2B's and Sail's machines were 8–50 ms from Cloudflare's western US
// sites, 57–100 ms from its eastern ones and 137–170 ms from London, where relays used to run beside the agents.
const RELAY_REGION = "wnam";
export const relayName = (agentId: string): string => `${RELAY_REGION}:${agentId}`;

/** The agent's relay, or with `helper` one of the objects that make its upstream requests. */
export const guestRelay = <Relay extends Rpc.DurableObjectBranded>(
  relays: DurableObjectNamespace<Relay>,
  agentId: string,
  helper?: number,
) =>
  relays.getByName(relayName(agentId) + (helper === undefined ? "" : `:${helper}`), {
    locationHint: RELAY_REGION,
  });

/** Tells the guest's proxy to keep its output until the relay has it, for a provider that can lose some. */
export const KEEP_OUTPUT = "keep-output";

// https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections
const OPEN_CONNECTIONS = 6;

/**
 * Hands each upstream request to a helper object with a free connection. Were the relay to open them itself, a few
 * downloads that wait for room towards the machine would hold every connection it may have, and the one it needs to
 * write to the machine could never open: all of them would stand still.
 */
export function spread(
  send: (request: Request, helper: number) => Promise<Response>,
): (request: Request, ended: Promise<void>) => Promise<Response> {
  const open: Array<number> = [];
  return async (request, ended) => {
    const free = open.findIndex((count) => count < OPEN_CONNECTIONS);
    const helper = free === -1 ? open.length : free;
    open[helper] = (open[helper] ?? 0) + 1;
    void ended.finally(() => {
      open[helper] = (open[helper] ?? 1) - 1;
    });
    return send(request, helper);
  };
}

/**
 * How a machine's tunnel ended: its error, or the proxy's exit code, and the last the proxy wrote to stderr.
 * `stopped` tells one that `stop` ended, as before a pause, from one that ended by itself.
 */
export type GuestNetworkEnd = {
  ms: number;
  stopped: boolean;
  error?: unknown;
  exitCode?: number;
  stderr?: string;
};

type Tunnel = { readonly closed: Promise<number>; stop(): void; readonly stderr: () => string };

// agent-default (not a user rule): 2026-12-31 — room for a Python traceback.
const STDERR_TAIL = 4000;

const endsWithItsProcess = () => undefined;

// agent-default (not a user rule): 2026-12-31 — how long stopping a tunnel waits for its proxy to exit.
const KILL_WAIT_MS = 10_000;

function tailOf(stream: ReadableStream<Uint8Array> | null): () => string {
  let tail = "";
  const decoder = new TextDecoder();
  async function read(reader: ReadableStreamDefaultReader<Uint8Array>) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      tail = (tail + decoder.decode(value, { stream: true })).slice(-STDERR_TAIL);
    }
  }
  if (stream) {
    void read(stream.getReader()).catch(endsWithItsProcess);
  }
  return () => tail;
}

async function startGuestNetwork(
  process: MachineProcess,
  send: Parameters<typeof guestTunnel>[2],
  budget?: (bytes: number) => Promise<void> | undefined,
  broken?: (request: BrokenRequest) => void,
  lost?: (received: number) => void,
): Promise<Tunnel> {
  const { stdout, stdin, exitCode } = process;
  if (!stdout || !stdin) {
    process.kill();
    throw new Error("No streams for the guest proxy");
  }
  const stderr = tailOf(process.stderr);
  const tunnel = guestTunnel(stdout, stdin, send, budget, broken, lost);
  const closed = Promise.all([tunnel.closed, exitCode]).then(([, code]) => code);
  try {
    await Promise.race([
      tunnel.ready,
      closed.then(() => {
        throw new Error("Guest proxy stopped before startup");
      }),
    ]);
  } catch (error) {
    process.kill();
    const said = stderr();
    throw said === "" ? error : new Error(`${formatError(error)}: ${said}`, { cause: error });
  }
  void closed.catch(() => process.kill());
  return { closed, stop: () => process.kill(), stderr };
}

function lifetime(closed: Promise<unknown>, cancel?: () => void): Response {
  type StreamPhase = "open" | "closed" | "cancelled";
  let streamPhase: StreamPhase = "open";
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        void closed.then(
          () => {
            if (streamPhase === "open") {
              streamPhase = "closed";
              controller.close();
            }
          },
          () => {
            if (streamPhase === "open") {
              streamPhase = "closed";
              controller.error(new Error("Guest proxy disconnected"));
            }
          },
        );
      },
      cancel() {
        streamPhase = "cancelled";
        cancel?.();
      },
    }),
  );
}

/** Only the lifetime of the connection, not the traffic it carries, is visible to the Agent. */
export async function serveGuestNetwork(
  process: MachineProcess,
  send: Parameters<typeof guestTunnel>[2],
  budget?: (bytes: number) => Promise<void> | undefined,
): Promise<Response> {
  const tunnel = await startGuestNetwork(process, send, budget);
  return lifetime(tunnel.closed, () => tunnel.stop());
}

/**
 * A machine's tunnel, kept while it works: whoever asks for the same machine again watches the one that is open,
 * so a caller that lost its view of it does not replace a proxy that still carries requests. Only `stop` ends it.
 */
export class KeptGuestNetwork {
  #kept?: { readonly key: string; readonly tunnel: Promise<Tunnel> };
  readonly #ended: (key: string, end: GuestNetworkEnd) => void;
  constructor(ended: (key: string, end: GuestNetworkEnd) => void) {
    this.#ended = ended;
  }
  get key() {
    return this.#kept?.key;
  }
  async watch(
    key: string,
    start: () => Promise<Readonly<Parameters<typeof startGuestNetwork>>>,
  ): Promise<Response> {
    if (this.#kept?.key !== key) {
      await this.stop();
      const since = Date.now();
      const tunnel = start().then((parts) => startGuestNetwork(...parts));
      const kept = { key, tunnel };
      this.#kept = kept;
      const forget = (end: Omit<GuestNetworkEnd, "ms" | "stopped">) => {
        const stopped = this.#kept !== kept;
        if (!stopped) {
          this.#kept = undefined;
        }
        this.#ended(key, { ms: Date.now() - since, stopped, ...end });
      };
      void tunnel.then(
        ({ closed, stderr }) =>
          closed.then(
            (exitCode) => forget({ exitCode, stderr: stderr() }),
            (error: unknown) => forget({ error, stderr: stderr() }),
          ),
        (error: unknown) => forget({ error }),
      );
    }
    return lifetime((await this.#kept.tunnel).closed);
  }
  async stop(key = this.#kept?.key) {
    const kept = this.#kept;
    if (kept !== undefined && kept.key === key) {
      this.#kept = undefined;
      const tunnel = await kept.tunnel.catch(() => undefined);
      if (tunnel !== undefined) {
        tunnel.stop();
        // Returning ends the relay's call, and with it the kill still being sent to the machine.
        await Promise.race([
          tunnel.closed.catch(endsWithItsProcess),
          new Promise((resolve) => {
            setTimeout(resolve, KILL_WAIT_MS);
          }),
        ]);
      }
    }
  }
}

// agent-default (not a user rule): 2026-12-30 — reconnect at once, back off on flapping, bound even a stalled RPC.
const RETRY_MS = [0, 500, 2000, 5000];
const RECOVERY_MS = 20_000;

export type GuestNetworkPhaseKind =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "stopped";

type SessionPhase =
  | { readonly kind: "connecting"; readonly deadline: ReturnType<typeof setTimeout> }
  | { readonly kind: "connected"; readonly reader: ReadableStreamDefaultReader<unknown> }
  | {
      readonly kind: "reconnecting";
      readonly timer: ReturnType<typeof setTimeout>;
      readonly deadline: ReturnType<typeof setTimeout>;
    }
  | { readonly kind: "failed" }
  | { readonly kind: "stopped" };

type Session = {
  readonly id: string;
  readonly failure: AbortController;
  ready: PromiseWithResolvers<void>;
  phase: SessionPhase;
  retries: number;
  hasConnected: boolean;
};

export class GuestNetwork {
  readonly #connect: (id: string) => Promise<Response>;
  readonly #close?: (id: string) => Promise<void>;
  #session?: Session;
  constructor(connect: (id: string) => Promise<Response>, close?: (id: string) => Promise<void>) {
    this.#connect = connect;
    this.#close = close;
  }
  get phase(): GuestNetworkPhaseKind {
    return this.#session?.phase.kind ?? "idle";
  }
  get failure() {
    return this.#session?.failure.signal;
  }
  async ensure(id: string) {
    if (this.#session && this.#session.id !== id) {
      await this.disconnect();
    }
    if (!this.#session || this.#session.failure.signal.aborted) {
      const failure = new AbortController();
      const ready = Promise.withResolvers<void>();
      const session: Session = {
        id,
        failure,
        ready,
        phase: {
          kind: "connecting",
          deadline: setTimeout(
            () => this.#stop(session, new Error("Guest network startup timed out"), "failed"),
            RECOVERY_MS,
          ),
        },
        retries: 0,
        hasConnected: false,
      };
      this.#session = session;
      void this.#open(session);
    }
    const session = this.#session;
    await session.ready.promise;
    session.failure.signal.throwIfAborted();
  }
  async #open(session: Session) {
    let reader: ReadableStreamDefaultReader<unknown>;
    try {
      const response = await this.#connect(session.id);
      if (session.failure.signal.aborted || !response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error("Could not start the guest network proxy");
      }
      reader = response.body.getReader();
    } catch (error) {
      this.#retry(session, error);
      return;
    }
    if (session.phase.kind === "connecting") {
      clearTimeout(session.phase.deadline);
    } else if (session.phase.kind === "reconnecting") {
      clearTimeout(session.phase.timer);
      clearTimeout(session.phase.deadline);
    }
    session.phase = { kind: "connected", reader };
    session.hasConnected = true;
    session.ready.resolve();
    const started = Date.now();
    const lost = () => {
      if (session.phase.kind === "connected" && session.phase.reader === reader) {
        if (Date.now() - started >= RECOVERY_MS) {
          session.retries = 0;
        }
        this.#retry(session);
      }
    };
    const drain = async () => {
      while (!(await reader.read()).done) {
        continue;
      }
    };
    await drain().then(lost, lost);
  }
  #retry(session: Session, cause?: unknown) {
    if (session.failure.signal.aborted) {
      return;
    }
    const existingDeadline =
      session.phase.kind === "connecting" || session.phase.kind === "reconnecting"
        ? session.phase.deadline
        : undefined;
    if (existingDeadline === undefined) {
      session.ready = Promise.withResolvers();
    }
    const delay = RETRY_MS[session.retries++];
    const failed = () =>
      this.#stop(
        session,
        session.hasConnected || cause === undefined
          ? new Error("Guest network disconnected and could not reconnect", { cause })
          : cause,
        "failed",
      );
    if (delay === undefined) {
      failed();
      return;
    }
    const deadline = existingDeadline ?? setTimeout(failed, RECOVERY_MS);
    const timer = setTimeout(() => {
      if (session.phase.kind === "reconnecting") {
        session.phase = { kind: "connecting", deadline: session.phase.deadline };
        void this.#open(session);
      }
    }, delay);
    session.phase = { kind: "reconnecting", timer, deadline };
  }
  #stop(session: Session, error: unknown, terminal: "failed" | "stopped") {
    if (session.phase.kind === "connecting") {
      clearTimeout(session.phase.deadline);
    } else if (session.phase.kind === "reconnecting") {
      clearTimeout(session.phase.timer);
      clearTimeout(session.phase.deadline);
    }
    session.phase = { kind: terminal };
    session.failure.abort(error);
    session.ready.resolve();
  }
  /** Ends the tunnel of this machine, or of the one in use, also when this object never saw it open. */
  async disconnect(id?: string) {
    const session = this.#session;
    this.#session = undefined;
    if (session) {
      const reader = session.phase.kind === "connected" ? session.phase.reader : undefined;
      this.#stop(session, new Error("Guest network stopped"), "stopped");
      await reader?.cancel();
    }
    const machine = id ?? session?.id;
    if (machine !== undefined) {
      await this.#close?.(machine);
    }
  }
}
