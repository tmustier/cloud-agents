import { expect, it } from "vite-plus/test";
import { filterRoomCommand } from "../src/speech-protocol.ts";
import { Pcm16kResampler } from "../web/voice/barge-in.ts";
import { sendMicrophone, speechParts } from "../web/voice/protocol.ts";
import { fc } from "./property.ts";

const rate = fc.constantFrom(44_100, 48_000, 16_000, 22_050, 8000, 96_000);
const waveform = fc.array(fc.integer({ min: -128, max: 128 }), { minLength: 1, maxLength: 16 });

it("resamples to 16 kHz identically whatever size blocks the browser delivers", async () => {
  await fc.assert(
    fc.property(
      rate,
      waveform,
      fc.integer({ min: 1, max: 20 }),
      fc.constantFrom(128, 1024, 441),
      (hz, wave, periods, block) => {
        const source = Float32Array.from(
          { length: (hz * periods) / 50 },
          (_, index) => (wave[index % wave.length] ?? 0) / 128,
        );
        const whole = new Pcm16kResampler().push(source, hz);
        const live = new Pcm16kResampler();
        const pieces: Array<Buffer> = [];
        for (let i = 0; i < source.length; i += block) {
          const pcm = live.push(source.subarray(i, i + block), hz);
          pieces.push(Buffer.copyBytesFrom(pcm));
        }
        expect(whole.length).toBe(320 * periods);
        expect(Buffer.concat(pieces).equals(Buffer.copyBytesFrom(whole))).toBe(true);
      },
    ),
  );
});

it("delivers the whole mic buffer in order in nonempty frames pi-speech accepts", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 3 }),
      fc.integer({ min: -1, max: 1 }),
      fc.nat(16),
      (blocks, delta, offset) => {
        const count = Math.max(0, blocks * 8000 + delta);
        const pcm = Int16Array.from(
          { length: offset + count },
          (_, index) => index - 12_000,
        ).subarray(offset);
        const received: Array<Buffer> = [];
        sendMicrophone(
          {
            send(frame: Int16Array) {
              expect(frame.byteLength).toBeGreaterThan(0);
              expect(frame.byteLength).toBeLessThanOrEqual(16_000);
              received.push(Buffer.copyBytesFrom(frame));
            },
          },
          pcm,
        );
        expect(Buffer.concat(received).equals(Buffer.copyBytesFrom(pcm))).toBe(true);
      },
    ),
  );
});

const command = (part: string) => JSON.stringify({ type: "speak", id: "room-1", text: part });
const word = fc
  .tuple(
    fc.constantFrom(0, 1, 1998, 1999, 2000, 2001),
    fc.constantFrom("a", "🎧", "漢", "e\u0301", "مرحبا"),
  )
  .map(([prefix, tail]) => "x".repeat(prefix) + tail);

it("sends a long sentence without splitting a code point or losing words at the Worker limit", async () => {
  await fc.assert(
    fc.property(fc.array(word, { minLength: 1 }), (words) => {
      const text = words.join(" ");
      expect(filterRoomCommand(command(text))).toBe(
        text.length <= 2000 ? command(text) : undefined,
      );
      let remaining = text;
      for (const part of speechParts(text)) {
        expect(part.isWellFormed()).toBe(true);
        expect(filterRoomCommand(command(part))).toBe(command(part));
        expect(remaining.startsWith(part)).toBe(true);
        remaining = remaining.slice(part.length).trimStart();
      }
      expect(remaining).toBe("");
    }),
  );
});
