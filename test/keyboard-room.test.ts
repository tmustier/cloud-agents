import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { isRoomToWrite, roomAbove } from "../web/keyboard-room.ts";
import type { Told } from "../web/keyboard-room.ts";

/** Pages as an upright iPhone has them, each with the height its keyboard has there. */
const PAGES = [
  { whole: 812, kept: 396 },
  { whole: 874, kept: 386 },
  { whole: 667, kept: 260 },
];
/** Every height iOS could say is left, from a keyboard higher than the screen to none. */
const said = (whole: number) => Array.from({ length: whole + 200 }, (_, at) => at - 150);
const told = (more: Partial<Told> & Pick<Told, "whole" | "left">): Told => ({
  isIPhone: true,
  width: 402,
  bars: 0,
  kept: undefined,
  hasRealKeys: false,
  wasTurned: false,
  hasFocus: true,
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

  it("writes above the keyboard of an iPhone on its side whatever iOS says", () => {
    // Thomas, 1 January 2027, 10:20 UTC: 334 of 402 px, as for the bar above the keys alone, with a keyboard that left 110.
    expect(roomAbove(told({ whole: 402, left: 334, wasTurned: true })).height).toBe(108);
    for (const whole of [375, 402, 445]) {
      for (const left of [...said(whole), -33_554_432]) {
        for (const kept of [undefined, 292]) {
          for (const wasTurned of [true, false]) {
            expect(roomAbove(told({ whole, left, kept, wasTurned }))).toEqual({
              height: Math.floor(whole * 0.27),
              isOnGlass: false,
            });
          }
        }
      }
    }
  });

  it("has no room to write in a browser on an iPhone on its side, whose bars take what the keyboard leaves", () => {
    for (const screen of [375, 402, 440]) {
      expect(isRoomToWrite(screen, 0)).toBe(true);
      // Safari on an iPhone 18 Pro simulator: 338 px of page, or 292 with several tabs.
      for (const bars of [64, 110]) {
        expect(isRoomToWrite(screen - bars, bars)).toBe(false);
      }
    }
    // An iPhone Duo folded, in an app: the clock takes 21 px.
    expect(roomAbove(told({ width: 678, whole: 445, bars: 21, left: 169 })).height).toBe(104);
  });

  it("writes above the keyboard of an iPad or an open iPhone Duo that was turned, whatever iOS says", () => {
    for (const [width, whole, keyboard] of [
      [1376, 1000, 498],
      [1376, 900, 498],
      [1032, 1344, 403],
      [1133, 712, 408],
      [744, 1101, 368],
      [951, 648, 295],
      [669, 930, 364],
    ] as const) {
      const turned = { isIPhone: false, width, whole, wasTurned: true };
      for (const left of [...said(whole), -33_554_432]) {
        const { height } = roomAbove(told({ ...turned, left }));
        expect(height, `${width}x${whole}, ${left} left`).toBeLessThanOrEqual(whole - keyboard);
        expect(height, `${width}x${whole}, ${left} left`).toBeGreaterThan(60);
      }
      // With a real keyboard there is none, or just a bar.
      const typed = { ...turned, hasRealKeys: true };
      expect(roomAbove(told({ ...typed, left: whole })).height).toBeUndefined();
      expect(roomAbove(told({ ...typed, left: whole - 68 })).height).toBe(whole - 68);
    }
  });

  it("leaves a low window of another browser its height, and an Android phone whose keyboard made the page lower", () => {
    expect(roomAbove(told({ isIPhone: false, whole: 380, left: 380 })).height).toBeUndefined();
  });

  it("writes above the keyboard of a phone that was turned before iOS ever said how high that is", () => {
    for (const left of said(812).filter((one) => one < 812)) {
      const { height } = roomAbove(told({ whole: 812, left, wasTurned: true }));
      expect(height, `812 of which ${left} are left`).toBeLessThanOrEqual(812 - 396);
      expect(height, `812 of which ${left} are left`).toBeGreaterThan(60);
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

  it("gives the page all its height once the app lost the focus, and the keyboard with it", () => {
    // An iPhone Duo on 1 January 2027, opened and closed again with the caret in a reply; then turned on its side.
    for (const one of [
      { whole: 657, left: -33_554_432 },
      { whole: 657, left: 589 },
      { whole: 445, left: 377 },
    ]) {
      const { height } = roomAbove(told({ ...one, kept: 320, wasTurned: true, hasFocus: false }));
      expect(height).toBeUndefined();
    }
    // As it opens, the keyboard is still on its way out.
    expect(roomAbove(told({ whole: 648, left: 353, hasFocus: false })).height).toBe(353);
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

/** On 1 January 2027 every check passed while a reply lay under the keys: page and checks went by the same wrong number. */
it("is checked against the keyboard itself: nothing in test/ui goes by the height that iOS gives", () => {
  const folder = join(import.meta.dirname, "ui");
  const asking = readdirSync(folder)
    .filter((file) => file.endsWith(".ts") && file !== "keyboard-top.ts")
    .filter((file) =>
      /[vV]isualViewport\??\.height/.test(readFileSync(join(folder, file), "utf8")),
    );
  expect(asking).toEqual([]);
});
