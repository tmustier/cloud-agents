import { expect, it } from "vite-plus/test";
import { withoutImageMarks } from "../src/image-marks.ts";
import { marksOf, piecesOf, withoutLoneMarks } from "../web/marked-words.ts";

const file = (id: string, name: string, contentType: string) => ({
  id,
  name,
  contentType,
  size: 1,
});
const one = file("1", "image.png", "image/png");
const report = file("2", "report.pdf", "application/pdf");
const two = file("3", "image.png", "image/jpeg");
const marks = marksOf([one, report, two]);

it("puts files back where they stood between the words of a message", () => {
  expect(piecesOf("Make [Image 2] like [Image 1] and [report.pdf].", marks)).toEqual([
    "Make ",
    two,
    " like ",
    one,
    " and ",
    report,
    ".",
  ]);
  expect(piecesOf("See [Image 3]", marks)).toEqual(["See [Image 3]"]);
});

it("shows no words for a message of only files, which show above it", () => {
  expect(withoutLoneMarks("Look at this [Image 2]", marks)).toBe("Look at this [Image 2]");
  expect(withoutLoneMarks("[Image 1] [report.pdf]", marks)).toBe("");
  expect(withoutLoneMarks("[Image 1]", marksOf([]))).toBe("[Image 1]");
});

it("names an agent by its words, or as a picture without any", () => {
  expect(withoutImageMarks("Make [Image 1] like [Image 2]!")).toBe("Make image like image!");
  expect(withoutImageMarks("[Image 1] Match this [Image 2]")).toBe("Match this image");
  expect(withoutImageMarks("[Image 1]")).toBe("Image");
  expect(withoutImageMarks("")).toBe("");
});
