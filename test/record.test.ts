import { expect, it } from "vite-plus/test";
import { dictation, wav } from "../web/record.ts";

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
