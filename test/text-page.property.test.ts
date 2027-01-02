import { expect, it } from "vite-plus/test";
import { toSend } from "../web/draft.ts";
import type { Message } from "../web/draft.ts";
import {
  contextText,
  contextWords,
  costText,
  dayText,
  figureLine,
  percentText,
  shareOf,
} from "../web/figure-text.ts";
import { marksOf, piecesOf, withoutLoneMarks } from "../src/marked-words.ts";
import { fc } from "./property.ts";

const attachment = fc.constantFrom(
  { name: "review.pdf", contentType: "application/pdf" },
  { name: "review.pdf].pdf", contentType: "application/pdf" },
  { name: "Plan [v2].md", contentType: "text/markdown" },
  { name: "מפה.png", contentType: "image/png" },
  { name: "IMG.jpg", contentType: "image/jpeg" },
  { name: "cafe\u0301 ☕.txt", contentType: "text/plain" },
);

it("recovers each file where the composer put it, even when two names are the same", async () => {
  await fc.assert(
    fc.property(
      fc.array(attachment),
      fc.constantFrom("", "See", "[draft]", "📎", "هنا", "[Image 99]"),
      fc.constantFrom("", "\n", "\n\n"),
      (attachments, words, gap) => {
        const files = attachments.map((file, index) => ({ ...file, id: `file-${index}`, size: 1 }));
        const message: Array<Message[number]> = [words];
        for (const file of files) {
          message.push({ kind: "file", id: file.id, label: file.name, file }, gap);
        }
        const { text } = toSend(message);
        const marks = marksOf(files);
        const pieces = piecesOf(text, marks);
        expect(pieces.filter((part) => typeof part !== "string")).toEqual(files);
        expect(
          pieces
            .filter((part) => typeof part === "string")
            .join("")
            .trim(),
        ).toBe(words);
        expect(withoutLoneMarks(text, marks)).toBe(words === "" ? "" : text);
        expect(piecesOf(text, marks)).toEqual(pieces);
        const seen = new Map<string, number>();
        const byParagraph = text.split("\n").flatMap((part) => piecesOf(part, marks, seen));
        expect(byParagraph.filter((part) => typeof part !== "string")).toEqual(files);
      },
    ),
  );
});

it("rounds costs and percentages at decimal midpoints and distinguishes small values from zero", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.nat(50_000_000),
        fc.nat(100),
        fc.nat(100).map((n) => 100 * n + 50),
      ),
      fc.oneof(
        fc.nat(10_000),
        fc.nat(99).map((n) => 100 * n + 50),
      ),
      (tenThousandths, basisPoints) => {
        const dollars = costText(tenThousandths / 10_000);
        if (tenThousandths > 0 && tenThousandths < 50) {
          expect(dollars).toBe("<$0.01");
        } else {
          expect(dollars).toMatch(/^\$[\d,]+\.\d\d$/);
          expect(Number(dollars.replaceAll(/\D/g, ""))).toBe(Math.round(tenThousandths / 100));
        }
        const percent = percentText(basisPoints / 10_000);
        expect(percent).toBe(
          basisPoints > 0 && basisPoints < 100 ? "<1%" : `${Math.round(basisPoints / 100)}%`,
        );
      },
    ),
  );
});

it("agrees on context in the chat header, details and meter, even over capacity", async () => {
  const counts = fc.oneof(fc.nat(2_000_000), fc.constantFrom(0, 1, 999, 1000, 999_999));
  await fc.assert(
    fc.property(
      fc.option(counts, { nil: undefined }),
      fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: undefined }),
      (context, size) => {
        const fill = { context, size };
        const [used, capacity] = contextText(fill).split("/");
        expect(used === "–").toBe(context === undefined);
        expect(capacity === undefined).toBe(size === undefined);
        expect(figureLine("Claude Example", "off", fill)).toBe(`${contextText(fill)} · Example`);
        const share = shareOf(fill);
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(1);
        if (context !== undefined && size !== undefined) {
          expect(share * size).toBeCloseTo(Math.min(context, size));
        }
        expect(contextWords(fill)).toBe(
          size === undefined ? used : `${used} of ${capacity} tokens (${percentText(share)})`,
        );
      },
    ),
  );
});

it("names the UTC billing day even across local midnight and leap days", async () => {
  await fc.assert(
    fc.property(
      fc.date({ min: new Date("2020-01-01"), max: new Date("2030-12-31"), noInvalidDate: true }),
      (date) => {
        const [weekday, day, month] = date.toUTCString().replace(",", "").split(" ");
        expect(dayText(date.toISOString().slice(0, 10)).replace("Sept", "Sep")).toBe(
          `${weekday} ${Number(day)} ${month}`,
        );
      },
    ),
  );
});
