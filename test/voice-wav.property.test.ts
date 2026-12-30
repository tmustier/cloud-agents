import { expect, it } from "vite-plus/test";
import { audioBlock, codexAudio } from "../src/audio.ts";
import { dictate } from "../src/voice.ts";
import { wav } from "../web/record.ts";
import { fc } from "./property.ts";

function upload(bytes: Uint8Array<ArrayBuffer>, size = bytes.length) {
  return new Request("https://example.test/transcribe", {
    method: "POST",
    body: bytes,
    headers: { "content-type": "audio/wav", "content-length": String(size) },
  });
}

it("sends exactly the recorded bytes for dictation and, from 25 ms on, for audio input", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(1, 599, 600, 601, 2400),
      fc.int16Array({ minLength: 1, maxLength: 64 }),
      fc.nat(20),
      fc.constantFrom("user", "function_call_output"),
      async (length, wave, offset, role) => {
        const samples = Float32Array.from(
          { length },
          (_, index) => (wave[index % wave.length] ?? 0) / 32_768,
        );
        const file = wav(samples);
        const storage = new Uint8Array(file.size + offset + 1).fill(255);
        const bytes = storage.subarray(offset, offset + file.size);
        bytes.set(new Uint8Array(await file.arrayBuffer()));
        const block = audioBlock(bytes, file.type);
        const sent: Array<string> = [];
        const response = await dictate(upload(bytes), async (data) => {
          sent.push(data);
          return "  Hello ";
        });
        const data = Buffer.from(bytes).toString("base64");
        expect(sent).toEqual([data]);
        expect(await response.text()).toBe("Hello");
        if (length < 600) {
          expect(block).toMatch(/25 ms/);
          return;
        }
        if (typeof block === "string") {
          throw new Error(block);
        }
        const key = role === "user" ? "content" : "output";
        const image = { type: "input_image", image_url: "data:image/png;base64,eA==" };
        const audio = {
          type: "input_image",
          image_url: `data:${block.mimeType};base64,${block.data}`,
        };
        expect(codexAudio({ input: [{ role, [key]: [image, audio] }] })).toEqual({
          input: [
            {
              role,
              [key]: [image, { type: "input_audio", audio_url: `data:audio/wav;base64,${data}` }],
            },
          ],
        });
      },
    ),
  );
});

it("refuses even a one-bit change to the WAV signature before sending audio upstream", async () => {
  const file = wav(new Float32Array(601));
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(0, 1, 2, 3, 8, 9, 10, 11),
      fc.nat(7),
      async (position, bit) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        bytes[position] = (bytes[position] ?? 0) ^ (1 << bit);
        let recognized = false;
        const result = await dictate(upload(bytes), async () => {
          recognized = true;
          return "Hello";
        });
        expect(recognized).toBe(false);
        expect(result.status).toBe(400);
        expect(audioBlock(bytes, file.type)).toMatch(/Invalid WAV/);
      },
    ),
  );
});
