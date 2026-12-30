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
  let cancelled = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        void closed.then(
          () => {
            if (!cancelled) {
              controller.close();
            }
          },
          () => {
            process.kill();
            if (!cancelled) {
              controller.error(new Error("Guest proxy disconnected"));
            }
          },
        );
      },
      cancel() {
        cancelled = true;
        process.kill();
      },
    }),
  );
}

// agent-default (not a user rule): 2026-12-30 — reconnect at once, back off on flapping, bound even a stalled RPC.
const RETRY_MS = [0, 500, 2000, 5000];
const RECOVERY_MS = 20_000;

type Session = {
  id: string;
  failure: AbortController;
  ready: PromiseWithResolvers<void>;
  reader?: ReadableStreamDefaultReader<unknown>;
  timer?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  retries: number;
};

export class GuestNetwork {
  readonly #connect: (id: string) => Promise<Response>;
  #session?: Session;
  constructor(connect: (id: string) => Promise<Response>) {
    this.#connect = connect;
  }
  get failure() {
    return this.#session?.failure.signal;
  }
  async ensure(id: string) {
    if (this.#session && this.#session.id !== id) {
      await this.disconnect();
    }
    if (!this.#session || this.#session.failure.signal.aborted) {
      const session: Session = {
        id,
        failure: new AbortController(),
        ready: Promise.withResolvers(),
        retries: 0,
      };
      this.#session = session;
      session.deadline = setTimeout(
        () => this.#stop(session, new Error("Guest network startup timed out")),
        RECOVERY_MS,
      );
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
        this.#stop(session, error);
      }
      return;
    }
    clearTimeout(session.deadline);
    session.deadline = undefined;
    session.reader = reader;
    session.ready.resolve();
    const started = Date.now();
    const lost = () => {
      session.reader = undefined;
      if (Date.now() - started >= RECOVERY_MS) {
        session.retries = 0;
      }
      this.#retry(session);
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
    if (session.deadline === undefined) {
      session.ready = Promise.withResolvers();
    }
    const delay = RETRY_MS[session.retries++];
    const failed = () =>
      this.#stop(session, new Error("Guest network disconnected and could not reconnect"));
    if (delay === undefined) {
      failed();
      return;
    }
    session.deadline ??= setTimeout(failed, RECOVERY_MS);
    session.timer = setTimeout(() => void this.#open(session), delay);
  }
  #stop(session: Session, error: unknown) {
    clearTimeout(session.timer);
    clearTimeout(session.deadline);
    session.failure.abort(error);
    session.ready.resolve();
  }
  async disconnect() {
    const session = this.#session;
    this.#session = undefined;
    if (session) {
      this.#stop(session, new Error("Guest network stopped"));
      await session.reader?.cancel();
    }
  }
}
