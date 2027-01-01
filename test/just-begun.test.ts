import { expect, it } from "vitest";
import { hasJustBegun } from "../web/just-begun.ts";

it.each([
  ["as its timeline says", false, 0, true],
  ["a hair after, by Chrome's rounding", false, 8.881784197001252e-13, true],
  ["a hair before, by Chrome's rounding", false, -1.7763568394002505e-12, true],
  ["a frame ago on a 240 Hz screen", false, 4.1, false],
  ["not yet, as it waits for the next frame", true, 0, false],
])("says whether a motion began in this frame: %s", (_, pending, currentTime, hasBegun) => {
  expect(hasJustBegun({ pending, currentTime })).toBe(hasBegun);
});
