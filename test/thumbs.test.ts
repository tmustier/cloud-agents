import { afterEach, expect, expectTypeOf, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { pictureAnswer } from "../src/downloads.ts";
import { entryImageCacheKey, fileCacheKey } from "../src/edge-cache.ts";
import {
  entryThumb,
  fileThumb,
  MIN_THUMB_BYTES,
  parseThumbVariant,
  thumbKey,
  thumbKeys,
} from "../src/thumbs.ts";
import type { ThumbVariant } from "../src/thumbs.ts";
import { thumbsOn } from "../web/cards-ahead.ts";
import type { Item } from "../web/focus.ts";
import { isWorkerImageUrl, thumbUrl } from "../web/media.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const BIG_BYTES = new Uint8Array(MIN_THUMB_BYTES + 1).fill(7);
const SMALL_BYTES = new Uint8Array(MIN_THUMB_BYTES).fill(3);
const WEBP_BYTES = new TextEncoder().encode("RIFFwebp");

const bigFile = {
  id: "shot",
  r2Key: "files/ada/shot",
  contentType: "image/png",
  size: BIG_BYTES.byteLength,
};

function makeImages(
  output: () => Promise<{ response: () => Response }>,
  calls: { transforms: Array<ImageTransform>; outputs: Array<ImageOutputOptions> } = {
    transforms: [],
    outputs: [],
  },
) {
  const input = vi.fn((_stream: ReadableStream<Uint8Array>) => ({
    transform: (to: ImageTransform) => {
      calls.transforms.push(to);
      return {
        output: (toOut: ImageOutputOptions) => {
          calls.outputs.push(toOut);
          return output();
        },
      };
    },
  }));
  return { IMAGES: { input }, input, calls };
}

function makeStorage(
  initial: ReadonlyArray<readonly [string, ArrayBuffer]>,
  output: () => Promise<{ response: () => Response }>,
) {
  const objects = new Map<string, { bytes: ArrayBuffer; contentType?: string }>(
    initial.map(([key, bytes]) => [key, { bytes }]),
  );
  const { IMAGES, input, calls } = makeImages(output);
  const get = vi.fn(async (key: string) => {
    const entry = objects.get(key);
    return entry === undefined
      ? null
      : {
          size: entry.bytes.byteLength,
          body: new Blob([entry.bytes]).stream(),
          arrayBuffer: async () => entry.bytes,
        };
  });
  const put = vi.fn(async (key: string, bytes: ArrayBuffer, options: R2PutOptions) => {
    const httpMetadata = options.httpMetadata;
    const contentType =
      httpMetadata !== undefined && "contentType" in httpMetadata
        ? httpMetadata.contentType
        : undefined;
    objects.set(key, { bytes, ...(contentType !== undefined && { contentType }) });
  });
  return {
    env: { FILES: { get, put }, IMAGES },
    get,
    put,
    input,
    calls,
    objects,
  };
}

it("builds thumbnail URLs for file and entry image routes and leaves non-matching or already-qualified URLs untouched", () => {
  expect(thumbUrl("/api/files/abc", "thumb")).toBe("/api/files/abc?as=thumb");
  expect(thumbUrl("/api/files/abc", "strip")).toBe("/api/files/abc?as=strip");
  expect(thumbUrl("/api/files/abc?agent=a1", "thumb")).toBe("/api/files/abc?agent=a1&as=thumb");
  expect(thumbUrl("/api/files/abc?agent=a1#top", "strip")).toBe(
    "/api/files/abc?agent=a1&as=strip#top",
  );
  expect(thumbUrl("/api/agents/a1/entries/4/images/0", "thumb")).toBe(
    "/api/agents/a1/entries/4/images/0?as=thumb",
  );
  expect(thumbUrl("/api/agents/a1/entries/4/images/0", "strip")).toBe(
    "/api/agents/a1/entries/4/images/0?as=strip",
  );

  expect(thumbUrl("/api/files/film?as=still", "thumb")).toBe("/api/files/film?as=still");
  expect(thumbUrl("/api/files/abc?as=thumb", "strip")).toBe("/api/files/abc?as=thumb");
  expect(thumbUrl("/api/files/abc?agent=a1&as=page", "thumb")).toBe(
    "/api/files/abc?agent=a1&as=page",
  );
  expect(thumbUrl("data:image/png;base64,AAAA", "thumb")).toBe("data:image/png;base64,AAAA");
  expect(thumbUrl("blob:https://agents.example/1", "strip")).toBe("blob:https://agents.example/1");
  expect(thumbUrl("https://cdn.example/pic.png", "thumb")).toBe("https://cdn.example/pic.png");

  expect(isWorkerImageUrl("/api/files/abc")).toBe(true);
  expect(isWorkerImageUrl("/api/agents/a1/entries/4/images/0")).toBe(true);
  expect(isWorkerImageUrl("data:image/png;base64,AAAA")).toBe(false);
  expect(isWorkerImageUrl("blob:https://agents.example/1")).toBe(false);
  expect(isWorkerImageUrl("https://cdn.example/pic.png")).toBe(false);
});

it("produces distinct R2 and edge-cache keys for thumb and strip variants", () => {
  expect(thumbKeys("files/ada/shot")).toEqual([
    "thumbs/thumb/files/ada/shot",
    "thumbs/strip/files/ada/shot",
  ]);
  expect(thumbKey("files/ada/shot", "thumb")).toBe("thumbs/thumb/files/ada/shot");
  expect(thumbKey("files/ada/shot", "strip")).toBe("thumbs/strip/files/ada/shot");
  expect(parseThumbVariant("thumb")).toBe("thumb");
  expect(parseThumbVariant("strip")).toBe("strip");
  expect(parseThumbVariant("still")).toBeUndefined();
  expect(parseThumbVariant(null)).toBeUndefined();

  expect(entryImageCacheKey("ada", "a1", 2, 0)).toBe(entryImageCacheKey("ada", "a1", 2, 0, "full"));
  expect(entryImageCacheKey("ada", "a1", 2, 0, "thumb")).toBe(
    `${entryImageCacheKey("ada", "a1", 2, 0)}/thumb`,
  );
  expect(entryImageCacheKey("ada", "a1", 2, 0, "strip")).toBe(
    `${entryImageCacheKey("ada", "a1", 2, 0)}/strip`,
  );
  expect(fileCacheKey("ada", "f1", "thumb")).not.toBe(fileCacheKey("ada", "f1", "strip"));
  expect(fileCacheKey("ada", "f1", "thumb")).not.toBe(fileCacheKey("ada", "f1", "full"));
});

it.each<[ThumbVariant, number, number]>([
  ["thumb", 900, 82],
  ["strip", 400, 80],
])(
  "transforms and caches R2 %s thumbnails once so later hits never re-bill",
  async (variant, width, quality) => {
    const { env, input, calls, objects } = makeStorage(
      [[bigFile.r2Key, BIG_BYTES.buffer]],
      async () => ({
        response: () => new Response(WEBP_BYTES, { headers: { "content-type": "image/webp" } }),
      }),
    );

    const first = await fileThumb(env, bigFile, variant);
    const second = await fileThumb(env, bigFile, variant);

    expect(new Uint8Array(first ?? new ArrayBuffer(0))).toEqual(WEBP_BYTES);
    expect(new Uint8Array(second ?? new ArrayBuffer(0))).toEqual(WEBP_BYTES);
    expect(input).toHaveBeenCalledTimes(1);
    expect(calls.transforms).toEqual([{ width, fit: "scale-down" }]);
    expect(calls.outputs).toEqual([{ format: "image/webp", quality }]);
    expect(objects.get(thumbKey(bigFile.r2Key, variant))?.contentType).toBe("image/webp");
  },
);

it("bypasses R2 thumbnailing for missing binding, small files, SVGs, GIFs, and non-images", async () => {
  const { env, get, input } = makeStorage([[bigFile.r2Key, BIG_BYTES.buffer]], async () => ({
    response: () => new Response(WEBP_BYTES),
  }));

  expect(await fileThumb({ FILES: env.FILES }, bigFile, "thumb")).toBeUndefined();
  expect(
    await fileThumb(env, { ...bigFile, size: SMALL_BYTES.byteLength }, "thumb"),
  ).toBeUndefined();
  expect(
    await fileThumb(env, { ...bigFile, contentType: "image/svg+xml" }, "thumb"),
  ).toBeUndefined();
  expect(await fileThumb(env, { ...bigFile, contentType: "image/gif" }, "thumb")).toBeUndefined();
  expect(
    await fileThumb(env, { ...bigFile, contentType: "application/pdf" }, "thumb"),
  ).toBeUndefined();

  expect(get).not.toHaveBeenCalled();
  expect(input).not.toHaveBeenCalled();
});

it("falls back cleanly without writing to R2 when Cloudflare Images throws, fails, or times out", async () => {
  const throwing = makeStorage([[bigFile.r2Key, BIG_BYTES.buffer]], async () => {
    throw new Error("images unavailable");
  });
  expect(await fileThumb(throwing.env, bigFile, "thumb")).toBeUndefined();
  expect(throwing.objects.has(thumbKey(bigFile.r2Key, "thumb"))).toBe(false);

  const failing = makeStorage([[bigFile.r2Key, BIG_BYTES.buffer]], async () => ({
    response: () => new Response("bad image", { status: 415 }),
  }));
  expect(await fileThumb(failing.env, bigFile, "strip")).toBeUndefined();
  expect(failing.objects.has(thumbKey(bigFile.r2Key, "strip"))).toBe(false);

  vi.useFakeTimers();
  const hanging = makeStorage([[bigFile.r2Key, BIG_BYTES.buffer]], () => new Promise(() => {}));
  const pending = fileThumb(hanging.env, bigFile, "thumb");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await pending).toBeUndefined();
  expect(hanging.objects.has(thumbKey(bigFile.r2Key, "thumb"))).toBe(false);
});

it("transforms eligible entry images to no-store WebP and bypasses or falls back cleanly", async () => {
  const { IMAGES, input } = makeImages(async () => ({
    response: () => new Response(WEBP_BYTES, { headers: { "content-type": "image/webp" } }),
  }));

  const transformed = await entryThumb({ IMAGES }, pictureAnswer(BIG_BYTES, "image/png"), "thumb");
  expect(transformed.status).toBe(200);
  expect(transformed.headers.get("content-type")).toBe("image/webp");
  expect(transformed.headers.get("cache-control")).toBe("no-store");
  expect(transformed.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(transformed.headers.get("content-length")).toBe(String(WEBP_BYTES.byteLength));
  expect(new Uint8Array(await transformed.arrayBuffer())).toEqual(WEBP_BYTES);
  expect(input).toHaveBeenCalledTimes(1);

  const noBinding = await entryThumb({}, pictureAnswer(BIG_BYTES, "image/png"), "thumb");
  expect(noBinding.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await noBinding.arrayBuffer())).toEqual(BIG_BYTES);

  const small = await entryThumb({ IMAGES }, pictureAnswer(SMALL_BYTES, "image/png"), "thumb");
  expect(small.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await small.arrayBuffer())).toEqual(SMALL_BYTES);

  const gif = await entryThumb({ IMAGES }, pictureAnswer(BIG_BYTES, "image/gif"), "thumb");
  expect(gif.headers.get("content-type")).toBe("image/gif");
  expect(new Uint8Array(await gif.arrayBuffer())).toEqual(BIG_BYTES);

  const svg = await entryThumb(
    { IMAGES },
    new Response(BIG_BYTES, { headers: { "content-type": "image/svg+xml" } }),
    "thumb",
  );
  expect(svg.headers.get("content-type")).toBe("image/svg+xml");

  const missing = await entryThumb(
    { IMAGES },
    Response.json({ error: "missing" }, { status: 404 }),
    "thumb",
  );
  expect(missing.status).toBe(404);
  expect(input).toHaveBeenCalledTimes(1);

  const broken = makeImages(async () => {
    throw new Error("transform failed");
  });
  const fallback = await entryThumb(
    { IMAGES: broken.IMAGES },
    pictureAnswer(BIG_BYTES, "image/png"),
    "thumb",
  );
  expect(fallback.status).toBe(200);
  expect(fallback.headers.get("content-type")).toBe("image/png");
  expect(fallback.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await fallback.arrayBuffer())).toEqual(BIG_BYTES);
});

it("prefetches Focus card images as thumbnails while keeping video stills intact", () => {
  const agent: AgentRow = {
    id: "a1",
    name: "a1",
    task: "a1",
    model: "m",
    status: "idle",
    pendingApprovals: 0,
    usageCost: 0,
    updatedAt: 1,
    createdAt: 1,
    asks: [
      {
        id: "ask-1",
        question: "Which?",
        pick: "pick",
        options: [
          {
            label: "film",
            shows: { id: "film", name: "film.mp4", contentType: "video/mp4", size: 1000 },
          },
          {
            label: "pick",
            shows: { id: "pick", name: "pick.png", contentType: "image/png", size: 200_000 },
          },
        ],
      },
    ],
  };
  const item: Item = { key: "a1", agent, head: agent, kind: "questions" };
  expect(thumbsOn(item)).toEqual(["/api/files/pick?as=thumb", "/api/files/film?as=still"]);
});

it("exposes optional IMAGES binding on Env compatible with fileThumb and entryThumb", () => {
  expectTypeOf<Env["IMAGES"]>().toEqualTypeOf<ImagesBinding | undefined>();
  expectTypeOf<Env>().toExtend<Parameters<typeof fileThumb>[0]>();
  expectTypeOf<Env>().toExtend<Parameters<typeof entryThumb>[0]>();
});
