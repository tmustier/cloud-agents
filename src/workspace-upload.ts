// R2 requires uniform parts of at least 5 MiB except the last, and allows 10,000 parts.
const PART_BYTES = 5 * 1024 * 1024;

/** The caller drains stderr concurrently. verified resolves to the compressed byte count on process success and rejects on failure. */
export async function uploadArchive(
  files: R2Bucket,
  key: string,
  owner: string,
  agentId: string,
  stream: ReadableStream<Uint8Array>,
  verified: Promise<number>,
): Promise<number> {
  const metadata = {
    httpMetadata: { contentType: "application/zstd" },
    customMetadata: { owner, agentId },
  };
  const buffer = new Uint8Array(PART_BYTES);
  let used = 0;
  const parts: Array<R2UploadedPart> = [];
  let upload: R2MultipartUpload | undefined;
  // In workerd, aborting pipeTo with a pending stdout read can leave the pipe stalled.
  const reader = stream.getReader();
  let cancelled = false;
  async function drain() {
    while (!cancelled) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        return;
      }
      for (let offset = 0; !cancelled && offset < chunk.length;) {
        if (used === PART_BYTES) {
          if (parts.length + 1 === 10_000) {
            throw new Error("Workspace archive exceeds R2's 10,000 part limit");
          }
          upload ??= await files.createMultipartUpload(key, metadata);
          if (cancelled) {
            return;
          }
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
        const count = Math.min(chunk.length - offset, PART_BYTES - used);
        buffer.set(chunk.subarray(offset, offset + count), used);
        used += count;
        offset += count;
      }
    }
  }
  const draining = drain();
  try {
    const [, expected] = await Promise.all([draining, verified]);
    if (!used) {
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
      parts.push(await upload.uploadPart(parts.length + 1, last));
      await upload.complete(parts);
    } else {
      await files.put(key, last, metadata);
    }
    return size;
  } catch (error) {
    cancelled = true;
    await Promise.allSettled([reader.cancel(error), draining]);
    try {
      await upload?.abort();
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
