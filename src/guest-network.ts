import type { MachineProcess } from "./sandbox-machine";
import { guestTunnel } from "./guest-tunnel";

/** The returned stream reports liveness; all guest traffic stays within Egress. */
export async function serveGuestNetwork(
  process: MachineProcess,
  send: (request: Request) => Promise<Response>,
): Promise<Response> {
  const { stdout, stdin, exitCode } = process;
  if (!stdout || !stdin) {
    process.kill();
    throw new Error("No streams for the guest proxy");
  }
  const tunnel = guestTunnel(stdout, stdin, send);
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

export class GuestNetwork {
  readonly #connect: (id: string) => Promise<Response>;
  #opening?: Promise<void>;
  #active?: ReadableStreamDefaultReader<Uint8Array>;
  constructor(connect: (id: string) => Promise<Response>) {
    this.#connect = connect;
  }
  async ensure(id: string) {
    if (this.#active) {
      return;
    }
    this.#opening ??= this.#open(id).finally(() => {
      this.#opening = undefined;
    });
    await this.#opening;
  }
  async #open(id: string) {
    const response = await this.#connect(id);
    if (!response.ok || !response.body) {
      throw new Error("Could not start the guest network proxy");
    }
    const reader = response.body.getReader();
    this.#active = reader;
    const detach = () => {
      if (this.#active === reader) {
        this.#active = undefined;
      }
    };
    void reader.read().then(detach, detach);
  }
  async disconnect() {
    await this.#opening;
    const reader = this.#active;
    this.#active = undefined;
    await reader?.cancel();
  }
}
