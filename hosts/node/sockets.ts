import { gate } from "./gate.ts";

type Message = string | ArrayBuffer;
type Receiver = {
  message(data: Message): void;
  close(code: number, reason: string, wasClean: boolean): void;
  error(error: unknown): void;
};

const copy = (data: unknown): Message =>
  typeof data === "string"
    ? data
    : data instanceof ArrayBuffer
      ? data.slice(0)
      : ArrayBuffer.isView(data)
        ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
        : String(data);

/** One end of a socket in this process. What is sent before the other end listens waits for it. */
export class LocalSocket extends EventTarget {
  readyState = 1;
  binaryType = "arraybuffer";
  #other: LocalSocket | undefined;
  #receiver: Receiver | undefined;
  readonly #waiting: Array<(to: Receiver) => void> = [];
  #attachment: unknown = null;
  #closeSent = false;
  #held: Promise<void> | undefined;

  static pair(): [LocalSocket, LocalSocket] {
    const one = new LocalSocket();
    const two = new LocalSocket();
    one.#other = two;
    two.#other = one;
    return [one, two];
  }

  #deliver(event: (to: Receiver) => void): void {
    this.#waiting.push(event);
    if (this.#receiver !== undefined && this.#waiting.length === 1) {
      setImmediate(() => this.#drain());
    }
  }

  #drain(): void {
    const receiver = this.#receiver;
    while (receiver !== undefined && this.#waiting.length > 0) {
      const event = this.#waiting.shift();
      try {
        event?.(receiver);
      } catch (error) {
        console.error("A socket's listener failed", error);
      }
    }
  }

  /** Tells the other end, in order, once what this object wrote before is stored. */
  #tell(event: (to: Receiver) => void): void {
    const waits = gate.getStore()?.confirmed();
    if (waits === undefined && this.#held === undefined) {
      this.#other?.#deliver(event);
      return;
    }
    const held: Promise<void> = Promise.all([this.#held, waits]).then(() => {
      if (this.#held === held) {
        this.#held = undefined;
      }
      this.#other?.#deliver(event);
    });
    this.#held = held;
  }

  receiveWith(receiver: Receiver): void {
    this.#receiver = receiver;
    if (this.#waiting.length > 0) {
      setImmediate(() => this.#drain());
    }
  }

  accept(): void {
    this.receiveWith({
      message: (data) => this.dispatchEvent(new MessageEvent("message", { data })),
      close: (code, reason, wasClean) =>
        this.dispatchEvent(Object.assign(new Event("close"), { code, reason, wasClean })),
      error: (error) => this.dispatchEvent(Object.assign(new Event("error"), { error })),
    });
  }

  send(data: unknown): void {
    if (this.readyState !== 1) {
      throw new TypeError("Can't call WebSocket send() after close().");
    }
    const sent = copy(data);
    this.#tell((to) => to.message(sent));
  }

  close(code = 1005, reason = ""): void {
    if (this.#closeSent) {
      return;
    }
    this.#closeSent = true;
    const other = this.#other;
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 2;
    if (other === undefined) {
      return;
    }
    this.#tell((to) => {
      const answers = !other.#closeSent;
      other.readyState = 3;
      other.#closeSent = true;
      to.close(code, reason, true);
      if (answers) {
        this.#deliver((back) => {
          this.readyState = 3;
          back.close(code, reason, true);
        });
      }
    });
  }

  /** The far end went away without a goodbye. */
  lose(): void {
    this.#closeSent = true;
    this.readyState = 3;
    const other = this.#other;
    other?.#deliver((to) => {
      other.readyState = 3;
      other.#closeSent = true;
      to.close(1006, "", false);
    });
  }

  serializeAttachment(value: unknown): void {
    this.#attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.#attachment);
  }
}
