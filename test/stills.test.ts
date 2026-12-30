import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { stillKey, stillOf } from "../src/stills.ts";

const recording = { id: "f", r2Key: "files/ada/f", contentType: "video/mp4", size: 3 };

beforeAll(() => {
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream {
      constructor(_length: number) {
        super();
      }
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
});

function storage(cut: () => Promise<Response>) {
  const objects = new Map<string, ArrayBuffer>([
    [recording.r2Key, new Uint8Array([1, 2, 3]).buffer],
  ]);
  const input = vi.fn(() => ({
    transform: () => ({ output: () => ({ response: cut }) }),
  }));
  const env = {
    FILES: {
      get: async (key: string) => {
        const bytes = objects.get(key);
        return bytes === undefined
          ? null
          : {
              size: bytes.byteLength,
              body: new Blob([bytes]).stream(),
              arrayBuffer: async () => bytes,
            };
      },
      put: async (key: string, bytes: ArrayBuffer) => void objects.set(key, bytes),
    },
    MEDIA: { input },
  };
  return { env, input, objects };
}

it("cuts a still from a recording once, and keeps it", async () => {
  const { env, input, objects } = storage(async () => new Response("still"));
  for (const _ of [1, 2]) {
    expect(new TextDecoder().decode(await stillOf(env, recording))).toBe("still");
  }
  expect(input).toHaveBeenCalledTimes(1);
  expect(objects.has(stillKey(recording.r2Key))).toBe(true);
});

it("has none for a recording that Cloudflare refuses, without a binding, or for another file", async () => {
  const { env, objects } = storage(async () => new Response("no such codec", { status: 415 }));
  expect(await stillOf(env, recording)).toBeUndefined();
  expect(objects.has(stillKey(recording.r2Key))).toBe(false);
  expect(await stillOf({ FILES: env.FILES }, recording)).toBeUndefined();
  expect(await stillOf(env, { ...recording, contentType: "image/png" })).toBeUndefined();
});

it("asks for none of a WebM, and gives up on a recording that Cloudflare says nothing of", async () => {
  vi.useFakeTimers();
  const { env, input } = storage(() => new Promise(() => {}));
  expect(await stillOf(env, { ...recording, contentType: "video/webm" })).toBeUndefined();
  expect(input).not.toHaveBeenCalled();
  const still = stillOf(env, recording);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await still).toBeUndefined();
});
