import { ok } from "node:assert/strict";
import { it } from "vite-plus/test";
import { COLUMN, filling, startsFilled } from "../web/picture-fit.ts";
import type { Box, Fit } from "../web/picture-fit.ts";
import { fc } from "./property.ts";

const rooms = fc.record({
  width: fc.integer({ min: 280, max: 2600 }),
  height: fc.integer({ min: 200, max: 1500 }),
});
const ratios = fc.double({ min: 0.05, max: 20, noNaN: true });

/** The width that `.large` in `web/page.css` gives a picture with enough pixels. */
const widthAs = (fit: Fit, ratio: number, { width, height }: Box) =>
  ({
    whole: Math.min(width, ratio * height),
    down: Math.min(width, COLUMN),
    wide: width,
    across: ratio * height,
  })[fit];

it("always enlarges a picture that is pressed, unless the whole of it takes all of the room", () => {
  return fc.assert(
    fc.property(ratios, rooms, (ratio, room) => {
      const fit = filling(ratio, room);
      if (fit === undefined) {
        ok(Math.abs(ratio * room.height - room.width) < 1);
      } else {
        ok(widthAs(fit, ratio, room) >= widthAs("whole", ratio, room) + 1);
      }
    }),
  );
});

it("starts a picture larger only where all of it would be a narrow strip", () => {
  return fc.assert(
    fc.property(ratios, rooms, (ratio, room) => {
      const whole = widthAs("whole", ratio, room);
      ok(!startsFilled(ratio, room) || (whole < COLUMN && whole < room.width * 0.55));
    }),
  );
});
