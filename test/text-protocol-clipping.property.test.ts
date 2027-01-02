import { expect, it } from "vite-plus/test";
import { head, shortened, tail } from "../src/clip.ts";
import { whyOf } from "../src/logins.ts";
import { whyFailed } from "../src/schedule.ts";
import { asTable, toolTable } from "../src/session-query.ts";
import { answerRoom, bytesOf } from "../src/answer-room.ts";
import { failuresText } from "../src/worker-failures.ts";
import { MOST_PUSHED, pushedWords } from "../src/web-push.ts";
import { noteIn } from "../src/work-views.ts";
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

const previews: Array<[number, (text: string) => string]> = [
  [MOST_PUSHED, pushedWords],
  [300, whyOf],
  [200, (text) => whyFailed({ exitCode: 1, output: "", errors: text })],
  [400, (text) => noteIn({ note: text }) ?? ""],
];

it("a notification, failed script or provider error marks a cut at a complete character", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("🪴", "𐐀", "🇨🇦", "👩🏾‍🚀"),
      fc.integer({ min: -4, max: 1 }),
      (special, offset) => {
        for (const [limit, render] of previews) {
          const text = "a".repeat(limit + offset) + special;
          const shown = render(text);
          expect(shown.isWellFormed()).toBe(true);
          expect(shown.length).toBeLessThanOrEqual(limit);
          if (text.length <= limit) {
            expect(shown).toBe(text);
          } else {
            expect(shown.endsWith("…")).toBe(true);
            expect(text.startsWith(shown.slice(0, -1))).toBe(true);
          }
        }
      },
    ),
  );
});

it("log fields and query cells stop before a partial character and tell the agent when there's more", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("🪴", "𐐀", "🇨🇦", "👩🏾‍🚀"),
      fc.integer({ min: 1, max: 40 }),
      (letter, limit) => {
        const prefix = "a".repeat(limit - 1);
        expect(
          asTable({ columns: ["x"], rows: [[prefix + letter]], truncated: false }, limit),
        ).toBe(`x\n${prefix}…`);
        const log = "x".repeat(3999);
        const shown = failuresText({ worker: "garden" }, { result: [{ title: log + letter }] });
        expect(shown).toContain(`${log}… (cut)`);
        expect(shown.isWellFormed()).toBe(true);
      },
    ),
  );
});

it("a cut across query rows keeps whole rows within the room and says how to page", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: -4, max: 0 }),
      words,
      fc.constantFrom(answerRoom("antigravity"), answerRoom("anthropic")),
      (offset, suffix, room) => {
        const rows = Array.from({ length: 29 }, () => ["a".repeat(1999)]);
        rows.push(["x".repeat(1998 + offset) + "🪴" + suffix]);
        const query = { columns: ["x"], rows, truncated: false };
        const full = asTable(query, 2000);
        const shown = toolTable(query, room);
        expect(shown.isWellFormed()).toBe(true);
        expect(bytesOf(shown)).toBeLessThanOrEqual(room.bytes);
        if (bytesOf(full) <= room.bytes) {
          expect(shown).toBe(full);
        } else {
          const lines = shown.split("\n");
          const note = lines.pop() ?? "";
          expect(full.startsWith(`${lines.join("\n")}\n`)).toBe(true);
          expect(note).toBe(
            `(Rows 1–${lines.length - 1} of 30; the rest would not fit in one answer. Page with LIMIT and OFFSET, or select fewer columns, shorter substr() or aggregates.)`,
          );
        }
      },
    ),
  );
});
