import { describe, expect, it } from "vite-plus/test";
import { withoutLongRuns } from "../src/repeats.ts";

/** `text` as it was before `withoutLongRuns`. */
const restored = (text: string) =>
  text.replaceAll(
    /\[… the last (?:character|(\d+) characters) ([\d,]+) more times …\]/g,
    (_note, piece: string | undefined, more: string, at: number) =>
      text.slice(at - Number(piece ?? 1), at).repeat(Number(more.replaceAll(",", ""))),
  );

describe("a long run of one short piece", () => {
  it("is written once, with how often it comes", () => {
    const text = `{"task":"Write slowly ${"word ".repeat(3000)}","status":"running"}`;
    expect(withoutLongRuns(text)).toMatch(
      /^\{"task":"Write slowly( word|word )\[… the last 5 characters 2,999 more times …\] ?","status":"running"\}$/,
    );
  });

  it.each([1, 3, 17, 131, 200])("loses nothing, for a piece of %i characters", (length) => {
    const piece = Array.from({ length }, (_, at) => String.fromCodePoint(0x4e_00 + at)).join("");
    for (const lead of ["", "a", "Some lines"]) {
      const text = `${lead}${piece.repeat(Math.ceil(2400 / length))}${piece.slice(0, 2)} and after\n${piece.repeat(3)}`;
      const short = withoutLongRuns(`${text}${text}`);
      expect(short.length).toBeLessThan(2500);
      expect(restored(short)).toBe(`${text}${text}`);
    }
  });

  it("is left alone while it is short, and so is text that varies", () => {
    const rows = Array.from({ length: 3000 }, (_, row) => `row ${row}: ok`).join("\n");
    for (const text of ["", "one", "-".repeat(1500), `${"=".repeat(300)}\n${rows}`]) {
      expect(withoutLongRuns(text)).toBe(text);
    }
  });
});
