import { createHash } from "node:crypto";
import type { Found, Piece } from "../src/workspace-pieces";
import { fake } from "./sandbox-fixture";

export const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export function found(path: string, size: number, contents = path): Found {
  return [path, size, sha(contents), 0o644, 0, 0, "1700000000000000000"];
}

export function piece(file: Found, pack: string, offset: number): Piece {
  return [...file, pack, offset, file[1], 0];
}

export function memory() {
  const objects = new Map<string, Uint8Array>();
  const calls: Array<string> = [];
  const files = fake<R2Bucket>({
    put: async (key: string, data: Uint8Array) => {
      calls.push(`put ${key}`);
      objects.set(key, data.slice());
    },
    createMultipartUpload: async (key: string) => {
      const parts: Array<Uint8Array> = [];
      calls.push(`create ${key}`);
      return {
        uploadId: "u1",
        uploadPart: async (partNumber: number, data: Uint8Array) => {
          parts[partNumber - 1] = data.slice();
          return { partNumber, etag: String(partNumber) };
        },
        complete: async () => {
          objects.set(key, new Uint8Array(Buffer.concat(parts)));
        },
        abort: async () => void calls.push(`abort ${key}`),
      };
    },
    get: async (key: string, options?: { range: { offset: number; length: number } }) => {
      const data = objects.get(key);
      if (data === undefined) {
        return null;
      }
      const { offset, length } = options?.range ?? { offset: 0, length: data.length };
      return { body: new Blob([data.slice(offset, offset + length)]).stream() };
    },
  });
  return { objects, calls, files };
}

/** What the machine's `send` writes for each file: its length, encoding, bytes in chunks, SHA-256 and flags. */
export function frames(
  ...files: Array<[contents: Uint8Array, flags?: number, stored?: Uint8Array]>
): Uint8Array {
  return new Uint8Array(
    Buffer.concat(
      files.flatMap(([contents, flags = 0, stored]) => {
        const header = Buffer.alloc(9);
        header.writeBigUInt64BE(BigInt(contents.length));
        header.writeUInt8(stored === undefined ? 0 : 1, 8);
        const bytes = stored ?? contents;
        const chunks = [];
        for (let at = 0; at < bytes.length; at += 1 << 20) {
          const part = bytes.subarray(at, at + (1 << 20));
          const size = Buffer.alloc(4);
          size.writeUInt32BE(part.length);
          chunks.push(size, part);
        }
        const digest = createHash("sha256").update(contents).digest();
        return [header, ...chunks, Buffer.alloc(4), digest, Buffer.from([flags])];
      }),
    ),
  );
}

export function chunked(data: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= data.length) {
        controller.close();
        return;
      }
      controller.enqueue(data.slice(at, at + size));
      at += size;
    },
  });
}

/** A byte stream as workerd's, with readAtLeast, which Node's lack. */
export function wholeStream(data: Uint8Array): ReadableStream<Uint8Array> {
  let at = 0;
  const take = (view: Uint8Array<ArrayBuffer>) => {
    const count = Math.min(view.byteLength, data.length - at);
    view.set(data.subarray(at, at + count));
    at += count;
    const transferred = structuredClone(view, { transfer: [view.buffer] });
    return count === 0
      ? { done: true, value: undefined }
      : { done: false, value: transferred.subarray(0, count) };
  };
  let locked = false;
  return fake({
    get locked() {
      return locked;
    },
    getReader() {
      locked = true;
      return {
        readAtLeast: async (_least: number, view: Uint8Array<ArrayBuffer>) => take(view),
        read: async (view: Uint8Array<ArrayBuffer>) => take(view),
        cancel: async () => {},
        releaseLock: () => {
          locked = false;
        },
      };
    },
  });
}
