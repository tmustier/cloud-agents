import { expect, it } from "vite-plus/test";
import { liveDictation } from "../web/dictation.ts";
import { RATE, wav } from "../web/record.ts";
import { fc } from "./property.ts";

const phrase = fc.record({
  strength: fc.constantFrom(-0.9, 0.03, 0.5, 1),
  samples: fc.constantFrom(RATE / 4, RATE - 1, RATE, RATE + 1, 4 * RATE + 1),
  pause: fc.constantFrom(0, RATE / 5, RATE / 4),
});

it("dictates through the last sound and previews each prefix once, or abandons the result after a failed upload", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(phrase, { minLength: 1, maxLength: 4 }),
      fc.constantFrom(128, 1024, 4096),
      fc.option(fc.integer({ min: 1, max: 3 })),
      async (phrases, block, failAt) => {
        const samples = new Float32Array(
          phrases.reduce((sum, part) => sum + part.samples + part.pause, 0),
        );
        let at = 0;
        for (const part of phrases) {
          for (let i = at; i < at + part.samples; i++) {
            samples[i] = part.strength * (1 - (i % 3) / 8);
          }
          at += part.samples + part.pause;
        }
        const previews: Array<string> = [];
        const files: Array<File> = [];
        const live = liveDictation(
          new AbortController().signal,
          async (file) => {
            files.push(file);
            if (files.length === failAt) {
              throw new Error("Offline");
            }
            return `  word${files.length}  `;
          },
          (text) => previews.push(text),
        );
        for (let i = 0; i < samples.length; i += block) {
          live.feed(samples.subarray(i, i + block));
          await Promise.resolve();
        }
        const result = await live.finish();
        const failed = failAt !== null && files.length >= failAt;
        const words = files.map((_, index) => `word${index + 1}`);
        if (failed) {
          expect(files.length).toBe(failAt);
          words.pop();
        }
        expect(previews).toEqual(words.map((_, index) => words.slice(0, index + 1).join(" ")));
        expect(result).toBe(failed ? undefined : words.join(" "));
        if (!failed) {
          const pcm = await Promise.all(
            files.map(async (file) => Buffer.from(await file.arrayBuffer()).subarray(44)),
          );
          const original = Buffer.from(await wav(samples).arrayBuffer()).subarray(44);
          const heard = Buffer.concat(pcm);
          expect(heard.equals(original.subarray(0, heard.length))).toBe(true);
          expect(original.subarray(heard.length).every((byte) => byte === 0)).toBe(true);
        }
      },
    ),
  );
});
