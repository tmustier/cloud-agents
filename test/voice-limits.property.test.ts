import { expect, it, vi } from "vite-plus/test";
import { dictate, liveCall } from "../src/voice.ts";
import { wav } from "../web/record.ts";
import { chatGptSignIn } from "./chatgpt.ts";
import { fc } from "./property.ts";

const sdp = fc.record({
  end: fc.constantFrom("音", "👋", "é"),
  delta: fc.integer({ min: -1, max: 1 }),
});
function description({ end, delta }: { end: string; delta: number }) {
  const bytes = 262_144 + delta;
  return { text: "v=0" + "a".repeat(bytes - 3 - Buffer.byteLength(end)) + end, fits: delta <= 0 };
}

it("checks the voice offer before sign-in and the answer before forwarding it, in UTF-8 bytes", async () => {
  const credential = await chatGptSignIn().read("openai-codex");
  if (credential?.type !== "oauth") {
    throw new Error("Expected the test sign-in");
  }
  await fc.assert(
    fc.asyncProperty(sdp, sdp, async (first, second) => {
      const offer = description(first);
      const answer = description(second);
      let requested = false;
      const token = async () => {
        requested = true;
        return credential.access;
      };
      vi.stubGlobal(
        "fetch",
        async () => new Response(answer.text, { headers: { "set-cookie": "upstream" } }),
      );
      try {
        const response = await liveCall(offer.text, token);
        expect(requested).toBe(offer.fits);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.status).toBe(!offer.fits ? 400 : answer.fits ? 200 : 502);
        if (response.ok) {
          expect(await response.text()).toBe(answer.text);
        } else {
          expect(await response.text()).not.toContain("v=0");
        }
      } finally {
        vi.unstubAllGlobals();
      }
    }),
  );
});

it("refuses an oversized or missing recording before reading it, and mismatched lengths before recognition", async () => {
  const file = wav(new Float32Array(16));
  await fc.assert(
    fc.asyncProperty(
      fc.option(
        fc.oneof(
          fc.integer(),
          fc.constantFrom(
            0,
            44,
            45,
            file.size - 1,
            file.size,
            file.size + 1,
            7_999_999,
            8_000_000,
            8_000_001,
          ),
        ),
      ),
      async (declared) => {
        const headers = new Headers({ "content-type": "audio/wav" });
        if (declared !== null) {
          headers.set("content-length", String(declared));
        }
        const request = new Request("https://example.test/transcribe", {
          method: "POST",
          headers,
          body: file,
        });
        const recognize = vi.fn(async () => "Hello");
        const response = await dictate(request, recognize);
        expect(response.status).toBe(
          declared === file.size ? 200 : declared !== null && declared > 8_000_000 ? 413 : 400,
        );
        expect(request.bodyUsed).toBe(declared !== null && declared > 44 && declared <= 8_000_000);
        expect(recognize).toHaveBeenCalledTimes(declared === file.size ? 1 : 0);
      },
    ),
  );
});
