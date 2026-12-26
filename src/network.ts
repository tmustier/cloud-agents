import { encodeRunnerDataFrame } from "./runner-protocol.ts";
import type { NetworkMessage } from "./runner-protocol.ts";

// agent-default (not a user rule): 2026-12-26 — flow control per body or tunnel direction, not a download size limit.
export const WINDOW = 16;
export const FRAME_BYTES = 64 * 1024;

/** One duplex HTTP exchange. Empty frames finish a body; readers return credit as they drain it. */
export class NetworkStream {
  readonly body: ReadableStream<Uint8Array>;
  readonly #ws: WebSocket;
  readonly #id: string;
  #incoming?: ReadableStreamDefaultController<Uint8Array>;
  #credits = WINDOW;
  #wake?: () => void;
  #closed = false;
  #received = 0;

  constructor(ws: WebSocket, id: string, cancel: () => void) {
    this.#ws = ws;
    this.#id = id;
    this.body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#incoming = controller;
        },
        pull: () => {
          // With highWaterMark 1, pull runs when the queue empties, not once per frame.
          const drained = this.#received;
          this.#received = 0;
          for (let i = 0; i < drained && !this.#closed; i++) {
            this.send({ type: "credit", id });
          }
        },
        cancel: () => cancel(),
      },
      { highWaterMark: 1 },
    );
  }

  send(message: NetworkMessage): void {
    this.#ws.send(JSON.stringify(message));
  }

  credit(): void {
    if (this.#credits < WINDOW) {
      this.#credits++;
    }
    this.#wake?.();
  }

  async write(chunk: Uint8Array): Promise<void> {
    for (let offset = 0; offset < chunk.length; offset += FRAME_BYTES) {
      while (this.#credits === 0 && !this.#closed) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      }
      if (this.#closed) {
        throw new Error("Network stream closed");
      }
      this.#credits--;
      this.#ws.send(encodeRunnerDataFrame(this.#id, chunk.subarray(offset, offset + FRAME_BYTES)));
    }
  }

  end(): void {
    if (!this.#closed) {
      this.#ws.send(encodeRunnerDataFrame(this.#id, new Uint8Array()));
    }
  }

  receive(bytes: Uint8Array): void {
    const controller = this.#incoming;
    if (this.#closed || controller === undefined) {
      return;
    }
    if (bytes.length === 0) {
      controller.close();
    } else {
      this.#received++;
      if (this.#received > WINDOW || bytes.length > FRAME_BYTES) {
        throw new Error("Invalid network frame");
      }
      controller.enqueue(bytes);
    }
  }

  stopSending(): void {
    this.#closed = true;
    this.#wake?.();
  }

  close(): void {
    this.stopSending();
    this.#incoming?.error(new Error("Network disconnected"));
  }
}
