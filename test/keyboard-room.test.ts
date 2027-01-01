import { describe, expect, it } from "vite-plus/test";
import { roomAbove } from "../web/keyboard-room.ts";
import type { Told } from "../web/keyboard-room.ts";

/** Pages as an iPhone has them, upright and on its side, each with the height its keyboard has there. */
const PAGES = [
  { whole: 812, kept: 396 },
  { whole: 874, kept: 386 },
  { whole: 402, kept: 292 },
  { whole: 667, kept: 260 },
];
/** Every height iOS could say is left, from a keyboard higher than the screen to none. */
const said = (whole: number) => Array.from({ length: whole + 200 }, (_, at) => at - 150);
const told = (more: Partial<Told> & Pick<Told, "whole" | "left">): Told => ({
  kept: undefined,
  hasRealKeys: false,
  wasTurned: false,
  ...more,
});

describe("the room a page takes above a phone's keyboard", () => {
  it("is what an iPhone's records of 30 December 2026 call for", () => {
    const iPhone = { whole: 812, kept: 396 };
    // Upright, before it was turned.
    expect(roomAbove(told({ ...iPhone, left: 416 }))).toEqual({ height: 416, isOnGlass: true });
    // Turned on its side and back at 08:21 UTC: a keyboard as high as the screen.
    expect(roomAbove(told({ ...iPhone, left: -62, wasTurned: true })).height).toBe(416);
    // And at 08:36: the 68 px of the bar above the keys alone, which hid the box in Focus and in a new agent.
    expect(roomAbove(told({ ...iPhone, left: 744, wasTurned: true })).height).toBe(416);
    // The same before the page has heard of any turn, as after the reload of 08:38.
    expect(roomAbove(told({ ...iPhone, left: 744 })).height).toBe(416);
    // No keyboard.
    expect(roomAbove(told({ ...iPhone, left: 812 })).height).toBeUndefined();
  });

  it("keeps the page usable while a turn still reports the portrait keyboard", () => {
    const turning = { whole: 402, left: 402 - 396, wasTurned: true };
    expect(roomAbove(told(turning))).toEqual({ height: 201, isOnGlass: false });
    expect(roomAbove(told({ ...turning, kept: 292 }))).toEqual({ height: 110, isOnGlass: false });
    expect(roomAbove(told({ ...turning, left: 110 }))).toEqual({ height: 110, isOnGlass: true });
  });

  it("keeps room for the message box while a turn still reports the keyboard of the side before", () => {
    // The explorer, 1 January 2027: 49 px, in which a reply in Focus showed 5 px of its box.
    const turning = { whole: 445, left: 445 - 396, wasTurned: true };
    expect(roomAbove(told(turning))).toEqual({ height: 222.5, isOnGlass: false });
    for (const { whole } of PAGES) {
      for (const left of said(whole).filter((one) => one < whole)) {
        const { height } = roomAbove(told({ whole, left, wasTurned: true }));
        expect(height, `${whole} of which ${left} are left`).toBeGreaterThan(60);
      }
    }
  });

  it("is never under a keyboard as high as the one kept, whatever iOS says once the device was turned", () => {
    for (const { whole, kept } of PAGES) {
      for (const left of said(whole).filter((one) => one < whole)) {
        const { height } = roomAbove(told({ whole, left, kept, wasTurned: true }));
        expect(height, `${whole} of which ${left} are left`).toBeLessThanOrEqual(whole - kept);
        expect(height, `${whole} of which ${left} are left`).toBeGreaterThan(0);
      }
    }
  });

  it("believes a device that was not turned only when it tells of a keyboard that can be on the glass", () => {
    for (const { whole, kept } of PAGES) {
      for (const left of said(whole).filter((one) => one < whole)) {
        const { height, isOnGlass } = roomAbove(told({ whole, left, kept }));
        expect(height, `${whole} of which ${left} are left`).toBe(isOnGlass ? left : whole - kept);
        expect(isOnGlass).toBe(left > 0 && whole - left >= whole / 4);
      }
    }
  });

  it("takes the bar alone for what it is once a key was pressed that no keyboard on the glass has", () => {
    for (const { whole, kept } of PAGES) {
      expect(roomAbove(told({ whole, left: whole - 68, kept, hasRealKeys: true }))).toEqual({
        height: whole - 68,
        isOnGlass: false,
      });
      // But not a keyboard as high as the screen.
      expect(roomAbove(told({ whole, left: -62, kept, hasRealKeys: true })).height).toBe(
        whole - kept,
      );
    }
  });

  it("has a height to give before iOS ever said one that could be kept", () => {
    for (const { whole } of PAGES) {
      for (const left of said(whole)) {
        const { height } = roomAbove(told({ whole, left }));
        if (left >= whole) {
          expect(height).toBeUndefined();
        } else {
          expect(height).toBe(left > 0 ? left : whole / 2);
        }
      }
    }
  });
});
