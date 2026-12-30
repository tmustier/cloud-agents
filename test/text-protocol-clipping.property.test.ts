import { expect, it } from "vite-plus/test";
import { head, shortened, tail } from "../src/clip.ts";
import { fc } from "./property.ts";

const words = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 4 }),
      fc.constantFrom("🪴", "🇨🇦", "👩🏾‍🚀", "a\u0301", "١"),
    ),
  )
  .map((parts) => parts.join(""));

function fit(chars: Array<string>, room: number) {
  const kept = [];
  for (const char of chars) {
    if (char.length > room) {
      break;
    }
    kept.push(char);
    room -= char.length;
  }
  return kept;
}

it("each end keeps as many complete code points as will fit, with an ellipsis only for a cut", async () => {
  await fc.assert(
    fc.property(words, fc.integer({ min: 1, max: 40 }), (text, limit) => {
      expect(head(text, limit)).toBe(fit(Array.from(text), limit).join(""));
      expect(tail(text, limit)).toBe(fit(Array.from(text).reverse(), limit).reverse().join(""));
      expect(shortened(text, limit)).toBe(
        text.length <= limit ? text : fit(Array.from(text), limit - 1).join("") + "…",
      );
    }),
  );
});
