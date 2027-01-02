import { formatError } from "./parse";
import type { FileRecord } from "./protocol";

// agent-default (not a user rule): 2026-12-30 — as sharp as a phone shows the largest recording in a conversation.
const STILL_PX = 1000;
// https://developers.cloudflare.com/stream/transform-videos/#limitations
const MOST_BYTES = 100_000_000;
// agent-default (not a user rule): 2026-12-30 — how long the page may wait for a still; the largest seen took half a second.
const LONGEST_MS = 10_000;

type Files = {
  get: (key: string) => Promise<Pick<R2ObjectBody, "size" | "body" | "arrayBuffer"> | null>;
  put: (key: string, bytes: ArrayBuffer, options: R2PutOptions) => Promise<R2Object | null | void>;
};
type Cuts = {
  input: (media: ReadableStream<Uint8Array>) => {
    transform: (to: MediaTransformationInputOptions) => {
      output: (to: MediaTransformationOutputOptions) => { response: () => Promise<Response> };
    };
  };
};

export const stillKey = (r2Key: string): string => `stills/${r2Key}`;

export async function stillOf(
  { FILES, MEDIA }: { FILES: Files; MEDIA?: Cuts },
  { id, r2Key, contentType, size }: Pick<FileRecord, "id" | "r2Key" | "contentType" | "size">,
): Promise<ArrayBuffer | undefined> {
  if (!contentType.startsWith("video/")) {
    return undefined;
  }
  const kept = await FILES.get(stillKey(r2Key));
  if (kept !== null) {
    return await kept.arrayBuffer();
  }
  // Cloudflare Media Transformations read MP4s. Asked for a frame of a WebM on 30 December 2026, they never responded.
  if (MEDIA === undefined || size > MOST_BYTES || contentType.startsWith("video/webm")) {
    return undefined;
  }
  const recording = await FILES.get(r2Key);
  if (recording === null) {
    return undefined;
  }
  const bytes = recording.body.pipeThrough(new FixedLengthStream(recording.size));
  const from = Date.now();
  const said = { event: "still", file: id, contentType, size };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      MEDIA.input(bytes)
        .transform({ width: STILL_PX, height: STILL_PX, fit: "scale-down" })
        .output({ mode: "frame", time: "0s", format: "jpg" })
        .response(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer")), LONGEST_MS);
      }),
    ]);
    if (!answer.ok) {
      throw new Error(`${answer.status} ${await answer.text()}`);
    }
    const still = await answer.arrayBuffer();
    await FILES.put(stillKey(r2Key), still, { httpMetadata: { contentType: "image/jpeg" } });
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, bytes: still.byteLength, ms: Date.now() - from }));
    return still;
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, error: formatError(error), ms: Date.now() - from }));
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
