import { expect, it, vi } from "vite-plus/test";
import { liveDictation } from "../web/dictation.ts";
import { dictation, wav, RATE } from "../web/record.ts";

it("writes signed mono 24 kHz PCM16 WAV, clipping extreme samples", async () => {
  const file = wav(new Float32Array([-2, -0.5, 0, 0.5, 2]));
  expect(file.type).toBe("audio/wav");
  const bytes = Buffer.from(await file.arrayBuffer());
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  expect(bytes.toString("ascii", 8, 16)).toBe("WAVEfmt ");
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(22)).toBe(1);
  expect(bytes.readUInt32LE(24)).toBe(24_000);
  expect(bytes.readUInt32LE(28)).toBe(48_000);
  expect(bytes.readUInt16LE(32)).toBe(2);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.toString("ascii", 36, 40)).toBe("data");
  expect(bytes.readUInt32LE(40)).toBe(10);
  expect([44, 46, 48, 50, 52].map((i) => bytes.readInt16LE(i))).toEqual([
    -32_768, -16_384, 0, 16_384, 32_767,
  ]);
});

it("splits long recordings near silence without dropping samples", () => {
  const samples = new Float32Array(130 * 24_000).fill(1);
  samples.fill(0, 90 * 24_000, 91 * 24_000);
  const files = [...dictation(samples)];
  expect(files).toHaveLength(2);
  expect(files[0]?.size).toBeLessThan(92 * 48_000);
  expect(files[0]?.size).toBeGreaterThan(90 * 48_000);
  expect(files.reduce((size, file) => size + file.size - 44, 0)).toBe(samples.length * 2);
});

it("previews a phrase during dictation and flushes the last words once, in order", async () => {
  const signal = new AbortController().signal;
  const previews: Array<string> = [];
  const files: Array<File> = [];
  const first = Promise.withResolvers<string>();
  const live = liveDictation(
    signal,
    async (file) => {
      files.push(file);
      return files.length === 1 ? first.promise : "at noon.";
    },
    (text) => previews.push(text),
  );
  live.feed(new Float32Array(RATE).fill(0.3));
  live.feed(new Float32Array(RATE / 4));
  expect(files).toHaveLength(1);
  live.feed(new Float32Array(RATE / 2).fill(0.6));
  first.resolve("Meet me");
  await vi.waitFor(() => expect(previews).toEqual(["Meet me"]));
  expect(await live.finish()).toBe("Meet me at noon.");
  expect(previews).toEqual(["Meet me", "Meet me at noon."]);
  expect(files.reduce((n, f) => n + f.size - 44, 0)).toBe(2 * RATE * 1.75);
});

it("splits uninterrupted speech without duplicating or losing samples", async () => {
  const files: Array<File> = [];
  const live = liveDictation(
    new AbortController().signal,
    async (file) => {
      files.push(file);
      return "word";
    },
    vi.fn(),
  );
  const samples = new Float32Array(RATE * 5 + 21).fill(0.3);
  samples.fill(0.04, RATE * 3.5, RATE * 3.5 + RATE / 20);
  for (let i = 0; i < samples.length; i += 128) {
    live.feed(samples.subarray(i, i + 128));
  }
  expect(files).toHaveLength(1);
  expect(await live.finish()).toBe("word word");
  const parts = await Promise.all(
    files.map(async (file) => Buffer.from(await file.arrayBuffer()).subarray(44)),
  );
  expect(
    Buffer.concat(parts).equals(Buffer.from(await wav(samples).arrayBuffer()).subarray(44)),
  ).toBe(true);
});

it("does not publish a result after Cancel", async () => {
  const stop = new AbortController();
  const pending = Promise.withResolvers<string>();
  const preview = vi.fn();
  const live = liveDictation(stop.signal, () => pending.promise, preview);
  live.feed(new Float32Array(4 * RATE).fill(0.1));
  stop.abort();
  pending.resolve("stale");
  await live.finish();
  expect(preview).not.toHaveBeenCalled();
});

it("falls back to the original recording if live requests fail or fall behind", async () => {
  for (const recognize of [
    async () => {
      throw new Error("offline");
    },
    () => Promise.withResolvers<string>().promise,
  ]) {
    const live = liveDictation(new AbortController().signal, recognize, vi.fn());
    live.feed(new Float32Array(8 * RATE).fill(0.1));
    expect(await live.finish()).toBeUndefined();
  }
});
