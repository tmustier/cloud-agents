// R2 requires uniform parts of at least 5 MiB except the last, and allows 10,000 parts.
// agent-default (not a user rule): 2026-12-30 — each part in flight held about its own size of the isolate's memory, as
// measured on Cloudflare; 16 MiB takes a third of the operations of 5 MiB and leaves room for other agents' backups.
export const PART_BYTES = 16 * 1024 * 1024;

/** Where an unfinished multipart upload is noted, so that one cut off with its Durable Object can be aborted later. */
export type PendingUpload = {
  get(): { key: string; uploadId: string } | undefined;
  set(upload: { key: string; uploadId: string } | undefined): void;
};

/** Aborts the upload a reset Durable Object left behind, whose parts R2 bills until it is aborted. */
export async function abortPendingUpload(files: R2Bucket, pending: PendingUpload): Promise<void> {
  const left = pending.get();
  if (left === undefined) {
    return;
  }
  // R2 aborts what is completed or aborted already without complaint.
  await files
    .resumeMultipartUpload(left.key, left.uploadId)
    .abort()
    .catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "upload_not_aborted", error: String(error) }));
    });
  pending.set(undefined);
}

/** Lets the runtime fill whole parts, as a container's output otherwise arrives here in some 100,000 pieces per GB. */
function wholeParts(stream: ReadableStream<Uint8Array>): ReadableStreamBYOBReader | undefined {
  let reader: ReadableStreamBYOBReader;
  try {
    reader = stream.getReader({ mode: "byob" });
  } catch {
    // Only byte streams can; E2B's output is a stream of our own.
    return undefined;
  }
  if (Reflect.has(reader, "readAtLeast")) {
    return reader;
  }
  // Node's byte streams, in tests, have no such method of workerd's.
  reader.releaseLock();
  return undefined;
}

/** The caller drains stderr concurrently. verified resolves to the compressed byte count on process success and rejects on failure. */
export async function uploadArchive(
  files: R2Bucket,
  key: string,
  owner: string,
  agentId: string,
  stream: ReadableStream<Uint8Array>,
  verified: Promise<number>,
  pending: PendingUpload,
): Promise<number> {
  const metadata = {
    httpMetadata: { contentType: "application/zstd" },
    customMetadata: { owner, agentId },
  };
  let buffer = new Uint8Array(PART_BYTES);
  let used = 0;
  const parts: Array<R2UploadedPart> = [];
  let upload: R2MultipartUpload | undefined;
  let cancelled = false;
  async function sendFull() {
    if (parts.length + 1 === 10_000) {
      throw new Error("Workspace archive exceeds R2's 10,000 part limit");
    }
    if (upload === undefined) {
      upload = await files.createMultipartUpload(key, metadata);
      pending.set({ key, uploadId: upload.uploadId });
    }
    if (!cancelled) {
      parts.push(await upload.uploadPart(parts.length + 1, buffer));
      used = 0;
    }
  }
  async function drainWhole(from: ReadableStreamBYOBReader) {
    while (!cancelled) {
      // Fewer bytes than asked for arrive only at the end of the stream.
      const { value } = await from.readAtLeast(PART_BYTES, buffer);
      used = value?.byteLength ?? 0;
      if (value === undefined || used < PART_BYTES) {
        buffer = value ?? new Uint8Array();
        return;
      }
      buffer = value;
      await sendFull();
    }
  }
  async function drainChunks(from: ReadableStreamDefaultReader<Uint8Array>) {
    while (!cancelled) {
      const { done, value: chunk } = await from.read();
      if (done) {
        return;
      }
      for (let offset = 0; !cancelled && offset < chunk.length;) {
        if (used === PART_BYTES) {
          await sendFull();
          if (cancelled) {
            return;
          }
        }
        const count = Math.min(chunk.length - offset, PART_BYTES - used);
        buffer.set(chunk.subarray(offset, offset + count), used);
        used += count;
        offset += count;
      }
    }
  }
  // In workerd, aborting pipeTo with a pending stdout read can leave the pipe stalled.
  const read = () => {
    const whole = wholeParts(stream);
    if (whole !== undefined) {
      return { reader: whole, draining: drainWhole(whole) };
    }
    const reader = stream.getReader();
    return { reader, draining: drainChunks(reader) };
  };
  const { reader, draining } = read();
  try {
    const [, expected] = await Promise.all([draining, verified]);
    if (!used && !parts.length) {
      throw new Error("Empty workspace archive");
    }
    const size = parts.length * PART_BYTES + used;
    if (size !== expected) {
      throw new Error(
        `Workspace archive size mismatch: received ${size} bytes, expected ${expected}`,
      );
    }
    const last = buffer.subarray(0, used);
    if (upload) {
      if (used) {
        parts.push(await upload.uploadPart(parts.length + 1, last));
      }
      await upload.complete(parts);
      pending.set(undefined);
    } else {
      await files.put(key, last, metadata);
    }
    return size;
  } catch (error) {
    cancelled = true;
    await Promise.allSettled([reader.cancel(error), draining]);
    try {
      if (upload) {
        await upload.abort();
        pending.set(undefined);
      }
    } catch (abortError) {
      throw new AggregateError([error, abortError], "Workspace upload and abort failed", {
        cause: abortError,
      });
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}
