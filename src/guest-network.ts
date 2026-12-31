import type { MachineProcess } from "./sandbox-machine";
import { guestTunnel } from "./guest-tunnel";

/** Only the lifetime of the connection, not the traffic it carries, is visible to the Agent. */
export async function serveGuestNetwork(
  process: MachineProcess,
  send: (request: Request) => Promise<Response>,
  budget?: (bytes: number) => Promise<void> | undefined,
): Promise<Response> {
  const { stdout, stdin, exitCode } = process;
  if (!stdout || !stdin) {
    process.kill();
    throw new Error("No streams for the guest proxy");
  }
  const tunnel = guestTunnel(stdout, stdin, send, budget);
  const closed = Promise.all([tunnel.closed, exitCode]);
  try {
    await Promise.race([
      tunnel.ready,
      closed.then(() => {
        throw new Error("Guest proxy stopped before startup");
      }),
    ]);
  } catch (error) {
    process.kill();
    throw error;
  }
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
            process.kill();
            if (streamPhase === "open") {
              streamPhase = "closed";
              controller.error(new Error("Guest proxy disconnected"));
            }
          },
        );
      },
      cancel() {
        streamPhase = "cancelled";
        process.kill();
      },
    }),
  );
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
};

export class GuestNetwork {
  readonly #connect: (id: string) => Promise<Response>;
  #session?: Session;
  constructor(connect: (id: string) => Promise<Response>) {
    this.#connect = connect;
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
      if (session.retries) {
        this.#retry(session);
      } else {
        this.#stop(session, error, "failed");
      }
      return;
    }
    if (session.phase.kind === "connecting") {
      clearTimeout(session.phase.deadline);
    } else if (session.phase.kind === "reconnecting") {
      clearTimeout(session.phase.timer);
      clearTimeout(session.phase.deadline);
    }
    session.phase = { kind: "connected", reader };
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
  #retry(session: Session) {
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
        new Error("Guest network disconnected and could not reconnect"),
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
  async disconnect() {
    const session = this.#session;
    this.#session = undefined;
    if (session) {
      const reader = session.phase.kind === "connected" ? session.phase.reader : undefined;
      this.#stop(session, new Error("Guest network stopped"), "stopped");
      await reader?.cancel();
    }
  }
}
