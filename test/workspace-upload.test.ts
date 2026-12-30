import { scheduler } from "node:timers/promises";
import { describe, expect, it, vi } from "vite-plus/test";
import { abortPendingUpload, PART_BYTES as PART, uploadArchive } from "../src/workspace-upload";
const metadata = {
  httpMetadata: { contentType: "application/zstd" },
  customMetadata: { owner: "ada", agentId: "agent" },
};

function fakeBucket(parts: unknown): R2Bucket {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as R2Bucket;
}

type Upload = { key: string; uploadId: string };

function notes(...noted: Array<Upload | undefined>) {
  return { noted, get: () => noted.at(-1), set: (upload?: Upload) => void noted.push(upload) };
}

function forgotten() {
  return {
    abort: async () => {
      throw new Error(
        "abortMultipartUpload: The specified multipart upload does not exist. (10024)",
      );
    },
  };
}

function bucket() {
  const put = vi.fn(async (_key: string, _data: Uint8Array, _options: R2PutOptions) => {});
  const abort = vi.fn(async () => {});
  const complete = vi.fn(async (_parts: Array<R2UploadedPart>) => {});
  const uploadPart = vi.fn(async (partNumber: number, _data: Uint8Array) => ({
    partNumber,
    etag: `part-${partNumber}`,
  }));
  const createMultipartUpload = vi.fn(async () => ({
    uploadId: "upload-1",
    uploadPart,
    abort,
    complete,
  }));
  const files = fakeBucket({ put, createMultipartUpload });
  const pending = notes();
  function save(stream: ReadableStream<Uint8Array>, verified: Promise<number>) {
    return uploadArchive(files, "archive", "ada", "agent", stream, verified, pending);
  }
  return { save, put, abort, complete, uploadPart, createMultipartUpload, noted: pending.noted };
}

function chunks(...data: Array<Uint8Array>) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of data) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

describe("workspace archive upload", () => {
  it("waits for process verification before a single put, including exactly one part", async () => {
    const r2 = bucket();
    const verified = Promise.withResolvers<number>();
    const input = new Uint8Array(PART).fill(42);
    const stream = chunks(input);
    const saving = r2.save(stream, verified.promise);
    await scheduler.yield();
    expect(r2.put).not.toHaveBeenCalled();
    verified.resolve(PART);
    await expect(saving).resolves.toBe(PART);
    expect(r2.createMultipartUpload).not.toHaveBeenCalled();
    const call = r2.put.mock.calls[0];
    expect(call?.[0]).toBe("archive");
    expect(call?.[1].every((byte) => byte === 42)).toBe(true);
    expect(call?.[2]).toEqual(metadata);
  });

  it("reassembles uneven chunks and sends the exact tail with ordered ETags", async () => {
    const r2 = bucket();
    const sent: Array<[number, number | undefined, number | undefined]> = [];
    r2.uploadPart.mockImplementation(async (partNumber, data) => {
      sent.push([data.length, data.at(0), data.at(-1)]);
      return { partNumber, etag: `tag-${partNumber}` };
    });
    const stream = chunks(
      new Uint8Array([1]),
      new Uint8Array(2 * PART).fill(2),
      new Uint8Array([3]),
    );
    await expect(r2.save(stream, Promise.resolve(2 * PART + 2))).resolves.toBe(2 * PART + 2);
    expect(sent).toEqual([
      [PART, 1, 2],
      [PART, 2, 2],
      [2, 2, 3],
    ]);
    expect(r2.createMultipartUpload).toHaveBeenCalledWith("archive", metadata);
    expect(r2.complete).toHaveBeenCalledWith(
      [1, 2, 3].map((partNumber) => ({ partNumber, etag: `tag-${partNumber}` })),
    );
    expect(r2.put).not.toHaveBeenCalled();
    expect(r2.abort).not.toHaveBeenCalled();
    expect(r2.noted).toEqual([{ key: "archive", uploadId: "upload-1" }, undefined]);
  });

  it("backpressures the producer and reuses one buffer for an archive larger than Worker memory", async () => {
    const r2 = bucket();
    const input = new Uint8Array(PART);
    let produced = 0;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++produced === 33) {
          controller.close();
        } else {
          controller.enqueue(input);
        }
      },
    });
    r2.uploadPart.mockImplementation(async (partNumber, data) => {
      expect(produced - sent).toBeLessThanOrEqual(3);
      expect(data.byteLength).toBe(PART);
      expect(data.buffer).toBe(r2.uploadPart.mock.calls[0]?.[1].buffer);
      await Promise.resolve();
      expect(++sent).toBe(partNumber);
      return { partNumber, etag: `p${partNumber}` };
    });
    await expect(r2.save(stream, Promise.resolve(32 * PART))).resolves.toBe(32 * PART);
    expect(sent).toBe(32);
  });

  it.each([
    ["a tail", 3 * PART + 7, [PART, PART, PART, 7]],
    ["whole parts only", 2 * PART, [PART, PART]],
  ])("asks a byte stream once for each part, with %s", async (_, size, sizes) => {
    const r2 = bucket();
    const sent: Array<number> = [];
    r2.uploadPart.mockImplementation(async (partNumber, data) => {
      sent.push(data.length);
      return { partNumber, etag: `p${partNumber}` };
    });
    let left = size;
    // Node's byte streams have no readAtLeast, which workerd's do.
    const readAtLeast = vi.fn(async (_least: number, view: Uint8Array) => {
      const count = Math.min(left, view.byteLength);
      left -= count;
      return count === 0
        ? { done: true, value: undefined }
        : { done: false, value: view.subarray(0, count) };
    });
    const stream = new ReadableStream<Uint8Array>();
    vi.spyOn(stream, "getReader").mockReturnValue(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
      { readAtLeast, cancel: async () => {}, releaseLock: () => {} } as never,
    );
    await expect(r2.save(stream, Promise.resolve(size))).resolves.toBe(size);
    expect(sent).toEqual(sizes);
    expect(readAtLeast).toHaveBeenCalledTimes(Math.floor(size / PART) + 1);
  });

  it("refuses empty output and failed small archives", async () => {
    const r2 = bucket();
    await expect(r2.save(chunks(), Promise.resolve(0))).rejects.toThrow("Empty workspace");
    await expect(
      r2.save(chunks(new Uint8Array([1])), Promise.reject(new Error("tar failed"))),
    ).rejects.toThrow("tar failed");
    expect(r2.put).not.toHaveBeenCalled();
  });

  it("aborts truncated stdout even with a successful exit", async () => {
    const r2 = bucket();
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(new Uint8Array(PART + 1));
        },
        pull(controller) {
          controller.error(new Error("lost connection"));
        },
      },
      { highWaterMark: 0 },
    );
    await expect(r2.save(stream, Promise.resolve(PART + 1))).rejects.toThrow("lost connection");
    expect(r2.abort).toHaveBeenCalledOnce();
    expect(r2.complete).not.toHaveBeenCalled();
  });

  it.each([
    [10, 11],
    [PART + 1, PART + 2],
    [PART + 1, PART],
  ])("refuses clean EOF at %i bytes when the process wrote %i", async (received, expected) => {
    const r2 = bucket();
    await expect(
      r2.save(chunks(new Uint8Array(received)), Promise.resolve(expected)),
    ).rejects.toThrow(`received ${received} bytes, expected ${expected}`);
    expect(r2.put).not.toHaveBeenCalled();
    expect(r2.complete).not.toHaveBeenCalled();
    expect(r2.abort).toHaveBeenCalledTimes(received > PART ? 1 : 0);
  });

  it("aborts a clean EOF followed by a failed exit", async () => {
    const r2 = bucket();
    const verified = Promise.withResolvers<number>();
    const stream = chunks(new Uint8Array(PART + 1));
    const saving = r2.save(stream, verified.promise);
    await scheduler.yield();
    expect(r2.complete).not.toHaveBeenCalled();
    verified.reject(new Error("exit 1"));
    await expect(saving).rejects.toThrow("exit 1");
    expect(r2.abort).toHaveBeenCalledOnce();
  });

  it.each(["process", "part"])(
    "cancels open stdout and aborts after %s failure",
    async (failure) => {
      const r2 = bucket();
      const verified = Promise.withResolvers<number>();
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(PART + 1));
        },
        cancel,
      });
      r2.uploadPart.mockImplementation(async (partNumber) => {
        if (failure === "part") {
          throw new Error("interrupted");
        }
        verified.reject(new Error("interrupted"));
        return { partNumber, etag: "one" };
      });
      await expect(r2.save(stream, verified.promise)).rejects.toThrow("interrupted");
      expect(cancel).toHaveBeenCalledOnce();
      expect(r2.abort).toHaveBeenCalledOnce();
      expect(r2.complete).not.toHaveBeenCalled();
    },
  );

  it("unblocks a stalled stdout read when the process fails", async () => {
    const r2 = bucket();
    const verified = Promise.withResolvers<number>();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const saving = r2.save(stream, verified.promise);
    await scheduler.yield();
    verified.reject(new Error("terminated"));
    await expect(saving).rejects.toThrow("terminated");
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    expect(r2.put).not.toHaveBeenCalled();
  });

  it("aborts when R2 cannot commit", async () => {
    const r2 = bucket();
    r2.complete.mockRejectedValue(new Error("commit failed"));
    await expect(
      r2.save(chunks(new Uint8Array(PART + 1)), Promise.resolve(PART + 1)),
    ).rejects.toThrow("commit failed");
    expect(r2.abort).toHaveBeenCalledOnce();
  });

  it("notes an upload until it ends, so that one cut off can be aborted later", async () => {
    const r2 = bucket();
    r2.uploadPart.mockImplementation(() => new Promise(() => {}));
    const saving = r2.save(chunks(new Uint8Array(2 * PART)), new Promise(() => {}));
    await vi.waitFor(() => expect(r2.uploadPart).toHaveBeenCalled());
    expect(r2.noted).toEqual([{ key: "archive", uploadId: "upload-1" }]);
    const abort = vi.fn(async () => {});
    const resumeMultipartUpload = vi.fn(() => ({ abort }));
    const pending = notes(...r2.noted);
    await abortPendingUpload(fakeBucket({ resumeMultipartUpload }), pending);
    expect(resumeMultipartUpload).toHaveBeenCalledWith("archive", "upload-1");
    expect(abort).toHaveBeenCalledOnce();
    expect(pending.get()).toBeUndefined();
    void saving;
  });

  it("forgets an upload R2 no longer has", async () => {
    const pending = notes({ key: "k", uploadId: "gone" });
    await abortPendingUpload(fakeBucket({ resumeMultipartUpload: forgotten }), pending);
    expect(pending.get()).toBeUndefined();
  });
});
