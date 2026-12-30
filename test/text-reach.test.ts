import { expect, test } from "vite-plus/test";
import type { Box } from "../web/pdf-text.ts";
import { reachesOf } from "../web/text-reach.ts";

const sheet: Box = { left: 0, right: 400, top: 0, bottom: 600 };
const run = (left: number, top: number, right: number, bottom: number): Box => ({
  left,
  top,
  right,
  bottom,
});
const holds = (box: Box, x: number, y: number): boolean =>
  x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/** Two columns under a heading; the first has a short last line and a gap before its next paragraph. */
const page = [
  run(40, 40, 200, 60),
  run(40, 80, 190, 92),
  run(40, 94, 110, 106),
  run(40, 130, 190, 142),
  run(210, 86, 360, 98),
  run(210, 100, 360, 112),
];

test("every point of a page is within reach of some line", () => {
  const reaches = reachesOf(page, sheet);
  for (let x = 0; x <= 400; x += 5) {
    for (let y = 0; y <= 600; y += 1) {
      expect(
        reaches.some((reach) => holds(reach, x, y)),
        `${x}, ${y}`,
      ).toBe(true);
    }
  }
});

test("no line reaches over the words of another", () => {
  const reaches = reachesOf(page, sheet);
  for (const [index, words] of page.entries()) {
    const x = (words.left + words.right) / 2;
    const y = (words.top + words.bottom) / 2;
    expect(
      reaches.flatMap((reach, at) => (holds(reach, x, y) ? [at] : [])),
      `run ${index}`,
    ).toEqual([index]);
  }
});
