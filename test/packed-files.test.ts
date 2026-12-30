import { expect, it } from "vite-plus/test";
import { toSend } from "../web/draft.ts";
import { columnOf, lettersOf } from "../web/office.ts";
import { distanceTo, joined, paragraphAt } from "../web/pdf-text.ts";

const line = (top: number, left = 0, right = 400) => ({ left, right, top, bottom: top + 10 });

it("finds a paragraph by its gaps, also where the next one only has an indented line", () => {
  const page = [line(0, 150, 250), line(30), line(42), line(54), line(66, 20), line(78, 0, 90)];
  expect(paragraphAt(page, 0)).toEqual({ first: 0, last: 0 });
  expect(paragraphAt(page, 2)).toEqual({ first: 1, last: 3 });
  expect(paragraphAt(page, 5)).toEqual({ first: 4, last: 5 });
});

it("ends a paragraph at a short line and at another size of text", () => {
  const large = { left: 0, right: 200, top: 0, bottom: 20 };
  const page = [large, line(22), line(34, 0, 120), line(46), line(58)];
  expect(paragraphAt(page, 0)).toEqual({ first: 0, last: 0 });
  expect(paragraphAt(page, 1)).toEqual({ first: 1, last: 2 });
  expect(paragraphAt(page, 4)).toEqual({ first: 3, last: 4 });
});

it("keeps columns and the cells of a table apart", () => {
  const row = [line(0, 0, 60), line(0, 100, 160)];
  expect(paragraphAt(row, 0)).toEqual({ first: 0, last: 0 });
});

it("puts a paragraph's runs together as they read", () => {
  const said = joined([
    { box: line(0, 0, 10), text: "U" },
    { box: line(0, 10, 100), text: "niversity" },
    { box: line(0, 104, 400), text: "of the exam-" },
    { box: line(12, 0, 100), text: "ination  in" },
    { box: line(24, 0, 100), text: "May" },
  ]);
  expect(said).toBe("University of the exam-ination in May");
});

it("knows how far a finger is from a line", () => {
  expect(distanceTo(line(0), 50, 5)).toBe(0);
  expect(distanceTo(line(0), 403, 14)).toBe(5);
});

it("names a spreadsheet's columns as it does", () => {
  expect([1, 26, 27, 52, 703].map(lettersOf)).toEqual(["A", "Z", "AA", "AZ", "AAA"]);
  expect(["A", "Z", "AA", "AZ", "AAA"].map(columnOf)).toEqual([1, 26, 27, 52, 703]);
});

it("sends a comment on a spot without a quote", () => {
  const chip = {
    kind: "comment" as const,
    id: "comment:1",
    label: "Whose is it?",
    on: "`scan.pdf` page 2, 10% from the left and 40% from the top",
    code: "",
    text: "Whose is it?",
    isProse: true,
  };
  expect(toSend([chip]).text).toBe(
    "On `scan.pdf` page 2, 10% from the left and 40% from the top:\n\nWhose is it?",
  );
});
