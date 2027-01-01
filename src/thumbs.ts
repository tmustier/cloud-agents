import { pictureAnswer } from "./downloads";
import { formatError } from "./parse";
import type { FileRecord } from "./protocol";

export const THUMB_VARIANTS = ["thumb", "strip"] as const;
export type ThumbVariant = (typeof THUMB_VARIANTS)[number];

// agent-default (not a user rule): 2027-01-01 — target widths and WebP qualities for Focus/chat cards (2-3x mobile DPR) and PictureStrip rows.
export const THUMB_SPECS: Readonly<Record<ThumbVariant, { width: number; quality: number }>> = {
  thumb: { width: 900, quality: 82 },
  strip: { width: 400, quality: 80 },
};

// agent-default (not a user rule): 2027-01-01 — small images already transfer quickly without a Cloudflare Images transform.
export const MIN_THUMB_BYTES = 80_000;

// agent-default (not a user rule): 2027-01-01 — how long a request may wait for Cloudflare Images before falling back to the original.
const LONGEST_MS = 10_000;

const TRANSFORMABLE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
]);

/** What it takes of an `R2Bucket` and an `ImagesBinding`. */
type Files = {
  get: (key: string) => Promise<Pick<R2ObjectBody, "size" | "body" | "arrayBuffer"> | null>;
  put: (key: string, bytes: ArrayBuffer, options: R2PutOptions) => Promise<R2Object | null | void>;
};
type ImageTransformBinding = {
  input: (stream: ReadableStream<Uint8Array>) => {
    transform: (to: ImageTransform) => {
      output: (to: ImageOutputOptions) => Promise<{ response: () => Response }>;
    };
  };
};

export function parseThumbVariant(value: string | null): ThumbVariant | undefined {
  return value === "thumb" || value === "strip" ? value : undefined;
}

export function isTransformableImage(contentType: string): boolean {
  const base = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
  return TRANSFORMABLE_TYPES.has(base);
}

/** Beside the file in R2, keyed by variant so repeated cold PoP hits never re-bill Cloudflare Images. */
export const thumbKey = (r2Key: string, variant: ThumbVariant): string =>
  `thumbs/${variant}/${r2Key}`;

/** All derived R2 thumbnail keys for `r2Key`, for cleanup when the file is deleted. */
export const thumbKeys = (r2Key: string): Array<string> =>
  THUMB_VARIANTS.map((variant) => thumbKey(r2Key, variant));

async function transformImage(
  images: ImageTransformBinding,
  stream: ReadableStream<Uint8Array>,
  variant: ThumbVariant,
): Promise<ArrayBuffer> {
  const { width, quality } = THUMB_SPECS[variant];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      images
        .input(stream)
        .transform({ width, fit: "scale-down" })
        .output({ format: "image/webp", quality }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer")), LONGEST_MS);
      }),
    ]);
    const response = result.response();
    if (!response.ok) {
      throw new Error(`${response.status} ${await response.text()}`);
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0) {
      throw new Error("empty transform output");
    }
    return bytes;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downscaled WebP thumbnail for an R2 file, persisted in R2 under `thumbs/${variant}/${r2Key}`.
 * Returns undefined when bypassed (missing `IMAGES`, non-raster/animated/SVG, `<= 80 KB`) or on transform failure.
 */
export async function fileThumb(
  { FILES, IMAGES }: { FILES: Files; IMAGES?: ImageTransformBinding },
  { id, r2Key, contentType, size }: Pick<FileRecord, "id" | "r2Key" | "contentType" | "size">,
  variant: ThumbVariant,
): Promise<ArrayBuffer | undefined> {
  if (IMAGES === undefined || !isTransformableImage(contentType) || size <= MIN_THUMB_BYTES) {
    return undefined;
  }
  const key = thumbKey(r2Key, variant);
  const kept = await FILES.get(key);
  if (kept !== null) {
    return await kept.arrayBuffer();
  }
  const original = await FILES.get(r2Key);
  if (original === null) {
    return undefined;
  }
  const from = Date.now();
  const said = { event: "thumb", variant, file: id, contentType, size };
  try {
    const stream = original.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>());
    const thumb = await transformImage(IMAGES, stream, variant);
    await FILES.put(key, thumb, { httpMetadata: { contentType: "image/webp" } }).catch(() => {});
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, bytes: thumb.byteLength, ms: Date.now() - from }));
    return thumb;
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, error: formatError(error), ms: Date.now() - from }));
    return undefined;
  }
}

function declaredSize(headers: Headers): number | undefined {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw.trim())) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

function bytesStream(bytes: ArrayBuffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
}

function withOriginalHeader(source: Response): Response {
  const headers = new Headers(source.headers);
  headers.set("x-image-original", "1");
  return new Response(source.body, {
    status: source.status,
    statusText: source.statusText,
    headers,
  });
}

function withBytes(source: Response, bytes: ArrayBuffer): Response {
  const headers = new Headers(source.headers);
  headers.set("content-length", String(bytes.byteLength));
  headers.set("x-image-original", "1");
  return new Response(bytes, {
    status: source.status,
    statusText: source.statusText,
    headers,
  });
}

/**
 * Transforms an Agent transcript entry image response into a downscaled WebP thumbnail,
 * falling back to the original response on bypass or transform error.
 */
export async function entryThumb(
  { IMAGES }: { IMAGES?: ImageTransformBinding },
  originalResponse: Response,
  variant: ThumbVariant,
): Promise<Response> {
  if (!originalResponse.ok) {
    return originalResponse;
  }
  if (IMAGES === undefined || originalResponse.body === null) {
    return withOriginalHeader(originalResponse);
  }
  const contentType = originalResponse.headers.get("content-type") ?? "";
  if (!isTransformableImage(contentType)) {
    return withOriginalHeader(originalResponse);
  }
  const knownSize = declaredSize(originalResponse.headers);
  if (knownSize !== undefined && knownSize <= MIN_THUMB_BYTES) {
    return withOriginalHeader(originalResponse);
  }
  const originalBytes = await originalResponse.arrayBuffer();
  if (originalBytes.byteLength <= MIN_THUMB_BYTES) {
    return withBytes(originalResponse, originalBytes);
  }
  const from = Date.now();
  const said = { event: "entry-thumb", variant, contentType, size: originalBytes.byteLength };
  try {
    const thumb = await transformImage(IMAGES, bytesStream(originalBytes), variant);
    const answer = pictureAnswer(thumb, "image/webp");
    answer.headers.set("content-length", String(thumb.byteLength));
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, bytes: thumb.byteLength, ms: Date.now() - from }));
    return answer;
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ ...said, error: formatError(error), ms: Date.now() - from }));
    return withBytes(originalResponse, originalBytes);
  }
}
