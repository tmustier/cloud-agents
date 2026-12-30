import { describe, expect, it } from "vite-plus/test";
import { desktopFields, hitsField } from "../clients/pi-roam/shared/desktop-fields.ts";
import { HOLD_MS, Trackpad } from "../clients/pi-roam/shared/desktop-trackpad.ts";
import type { PadAct } from "../clients/pi-roam/shared/desktop-trackpad.ts";
import { followed, pinched, resting, UNZOOMED } from "../clients/pi-roam/shared/desktop-zoom.ts";

describe("desktop phone trackpad", () => {
  it("turns 1, 2 and 3 finger taps into left, right and middle clicks", () => {
    const acts: Array<PadAct> = [];
    const pad = new Trackpad((act) => acts.push(act));

    pad.down(1, { x: 100, y: 100 }, 10);
    pad.up(1, 60);
    expect(acts.at(-1)).toEqual({ do: "click", button: 0, clicks: 1 });

    // Double tap within AGAIN_MS
    pad.down(2, { x: 100, y: 100 }, 150);
    pad.up(2, 190);
    expect(acts.at(-1)).toEqual({ do: "click", button: 0, clicks: 2 });

    // Two-finger tap -> right click (button 2)
    pad.down(3, { x: 100, y: 100 }, 600);
    pad.down(4, { x: 140, y: 100 }, 610);
    pad.up(3, 660);
    pad.up(4, 670);
    expect(acts.at(-1)).toEqual({ do: "click", button: 2, clicks: 1 });

    // Three-finger tap -> middle click (button 1)
    pad.down(5, { x: 100, y: 100 }, 1100);
    pad.down(6, { x: 130, y: 100 }, 1110);
    pad.down(7, { x: 160, y: 100 }, 1120);
    pad.up(5, 1170);
    pad.up(6, 1180);
    pad.up(7, 1190);
    expect(acts.at(-1)).toEqual({ do: "click", button: 1, clicks: 1 });
  });

  it("moves cursor relatively on 1-finger drag and holds button after resting", () => {
    const acts: Array<PadAct> = [];
    const pad = new Trackpad((act) => acts.push(act));

    pad.down(1, { x: 50, y: 50 }, 0);
    pad.move(1, { x: 70, y: 50 }, 20);
    pad.move(1, { x: 90, y: 60 }, 40);
    pad.up(1, 50);
    const moves = acts.filter((act) => act.do === "by");
    expect(moves.length).toBeGreaterThan(0);
    expect(moves[0]?.do === "by" && moves[0].dx).toBeGreaterThan(20);

    acts.length = 0;
    pad.down(2, { x: 100, y: 100 }, 500);
    expect(pad.rested(500 + HOLD_MS)).toBe(false);
    expect(acts[0]).toEqual({ do: "hold" });
    pad.move(2, { x: 130, y: 110 }, 900);
    expect(acts.some((act) => act.do === "by")).toBe(true);
    pad.up(2, 950);
    expect(acts.at(-1)).toEqual({ do: "release" });
  });

  it("disambiguates two-finger scroll vs pinch zoom and clamps zoomed view", () => {
    const acts: Array<PadAct> = [];
    const pad = new Trackpad((act) => acts.push(act));

    pad.down(1, { x: 100, y: 200 }, 0);
    pad.down(2, { x: 160, y: 200 }, 5);
    pad.move(1, { x: 100, y: 160 }, 20);
    pad.move(2, { x: 160, y: 160 }, 20);
    pad.frame();
    expect(acts.at(-1)?.do).toBe("scroll");
    pad.up(1, 30);
    pad.up(2, 35);

    const room = { pane: { width: 375, height: 600 }, picture: { width: 375, height: 234 } };
    const zoomed = pinched(UNZOOMED, { x: 0, y: 0 }, { x: 0, y: 0 }, 2, room);
    expect(zoomed.scale).toBeCloseTo(2, 2);
    const settled = resting(zoomed, room);
    expect(settled.scale).toBeCloseTo(2, 2);
    const shifted = followed(settled, { x: 0.98, y: 0.5 }, room);
    expect(shifted.x).toBeLessThan(settled.x);
  });
});

describe("the desktop's editable areas", () => {
  it("keeps only geometry and compares in screen pixels even when the video changes resolution", () => {
    const fields = desktopFields(
      JSON.stringify({
        type: "desktop-fields",
        width: 1280,
        height: 800,
        rects: [
          [120, 350, 340, 100],
          [0, 0, 1, 1, "not geometry"],
          [null, 2, 3, 4],
        ],
        value: "sample password",
      }),
    );
    expect(fields).toEqual({
      type: "desktop-fields",
      width: 1280,
      height: 800,
      rects: [[120, 350, 340, 100]],
    });
    expect(hitsField(fields, { x: 0.2, y: 0.5 })).toBe(true);
    expect(hitsField(fields, { x: 0.2, y: 0.7 })).toBe(false);
    expect(hitsField(undefined, { x: 0.2, y: 0.5 })).toBe(false);
    for (const input of [
      "invalid",
      "{}",
      '{"type":"clipboard","width":1,"height":1,"rects":[]}',
      '{"type":"desktop-fields","width":0,"height":1,"rects":[]}',
    ]) {
      expect(desktopFields(input)).toBeUndefined();
    }
  });
});
