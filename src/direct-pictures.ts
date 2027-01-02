import { Buffer } from "node:buffer";
import { tryParseJsonObject } from "./parse";

// agent-default (not a user rule): 2027-01-02 — a multiple of 3 so only the last piece needs base64 padding.
const PIECE = 48 * 1024;

export class DirectPictures {
  readonly #reader: ReadableStreamDefaultReader<unknown>;
  #pending: Uint8Array = new Uint8Array();
  readonly #sizes = new Map<string, number>();
  #remaining: number | undefined;

  constructor(body: ReadableStream<unknown>, length: string | null) {
    this.#reader = body.getReader();
    this.#remaining = length === null ? undefined : Number(length);
  }

  async #take(bytes: number): Promise<Uint8Array> {
    const result = new Uint8Array(bytes);
    let offset = 0;
    while (offset < bytes) {
      if (!this.#pending.length) {
        const next = await this.#reader.read();
        if (next.done || !ArrayBuffer.isView(next.value)) {
          throw new Error("Incomplete model request.");
        }
        const { buffer, byteOffset, byteLength } = next.value;
        this.#pending = new Uint8Array(buffer, byteOffset, byteLength);
      }
      const n = Math.min(this.#pending.length, bytes - offset);
      result.set(this.#pending.subarray(0, n), offset);
      this.#pending = this.#pending.subarray(n);
      offset += n;
    }
    return result;
  }

  async metadata(bytes: number) {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      (this.#remaining !== undefined && bytes > this.#remaining)
    ) {
      return undefined;
    }
    if (this.#remaining !== undefined) {
      this.#remaining -= bytes;
    }
    const decoder = new TextDecoder();
    let text = "";
    for (let left = bytes; left > 0; left -= PIECE) {
      text += decoder.decode(await this.#take(Math.min(left, PIECE)), { stream: true });
    }
    return tryParseJsonObject(text + decoder.decode());
  }

  add(bytes: number): string {
    if (this.#remaining !== undefined) {
      this.#remaining -= bytes;
    }
    const id = this.#sizes.size.toString(16).padStart(16, "0");
    this.#sizes.set(id, bytes);
    return `stored:${id}:${4 * Math.ceil(bytes / 3)}`;
  }

  get valid(): boolean {
    return this.#sizes.size > 0 && (this.#remaining === 0 || this.#remaining === undefined);
  }

  async warm(ids: Iterable<string>) {
    if ([...ids].join() !== [...this.#sizes.keys()].join()) {
      throw new Error("The provider changed the order of the pictures.");
    }
  }

  async *read(id: string) {
    const bytes = this.#sizes.get(id);
    if (!bytes) {
      throw new Error("Unexpected picture.");
    }
    this.#sizes.delete(id);
    for (let left = bytes; left > 0; left -= PIECE) {
      const piece = await this.#take(Math.min(left, PIECE));
      yield Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength).toString("base64");
    }
    if (!this.#sizes.size && (this.#pending.length || !(await this.#reader.read()).done)) {
      throw new Error("Unexpected bytes after the last picture.");
    }
  }
}
