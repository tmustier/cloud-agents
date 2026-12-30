import { expect, it } from "vite-plus/test";
import { HOLD_MS, Trackpad } from "../clients/pi-roam/shared/desktop-trackpad.ts";
import { followed, pinched, resting, UNZOOMED } from "../clients/pi-roam/shared/desktop-zoom.ts";
import { DESKTOP_VIEW_TYPE } from "../src/work-views.ts";
import { newestDesktop } from "../web/live-desktop.ts";
import { fc } from "./property.ts";

const pixel = fc.integer({ min: -2048, max: 2048 });
const point = fc.record({ x: pixel, y: pixel });
const dimension = fc.integer({ min: 1, max: 4096 });
const size = fc.record({ width: dimension, height: dimension });
const room = fc.tuple(size, size).map(([pane, video]) => {
  const fit = Math.min(pane.width / video.width, pane.height / video.height);
  return { pane, picture: { width: video.width * fit, height: video.height * fit } };
});
const fraction = fc.oneof(
  fc.constantFrom(0, 1),
  fc.nat(1000).map((n) => n / 1000),
);

it("keeps the pointer on screen after arbitrary pinches and a resize without exposing extra blank space", async () => {
  const pinch = fc.record({
    from: point,
    to: point,
    factor: fc.integer({ min: 1, max: 800 }).map((n) => n / 100),
  });
  await fc.assert(
    fc.property(room, fc.array(pinch), room, fraction, fraction, (before, moves, after, x, y) => {
      let zoom = UNZOOMED;
      for (const { from, to, factor } of moves) {
        zoom = pinched(zoom, from, to, factor, before);
      }
      const settled = resting(zoom, before);
      expect(resting(settled, before)).toEqual(settled);
      const view = followed(settled, { x, y }, after);
      expect(view.scale).toBe(settled.scale);
      const axis = (length: number, pane: number, offset: number, spot: number) => {
        const start = (pane - length * view.scale) / 2 + offset;
        const end = start + length * view.scale;
        const cursor = start + spot * (end - start);
        expect(Math.min(end, pane) - Math.max(start, 0)).toBeCloseTo(
          Math.min(length * view.scale, pane),
          7,
        );
        expect(cursor).toBeGreaterThanOrEqual(-1e-8);
        expect(cursor).toBeLessThanOrEqual(pane + 1e-8);
      };
      axis(after.picture.width, after.pane.width, view.x, x);
      axis(after.picture.height, after.pane.height, view.y, y);
    }),
  );
});

it("keeps the same picture point under a stationary pinch centre until the fingers lift", async () => {
  await fc.assert(
    fc.property(
      room,
      fraction,
      fraction,
      fc.integer({ min: 100, max: 600 }),
      ({ pane, picture }, x, y, percent) => {
        const at = { x: (x - 0.5) * picture.width, y: (y - 0.5) * picture.height };
        const zoom = pinched(UNZOOMED, at, at, percent / 100, { pane, picture });
        expect(zoom.scale).toBeCloseTo(percent / 100, 9);
        expect(zoom.x + at.x * zoom.scale).toBeCloseTo(at.x, 9);
        expect(zoom.y + at.y * zoom.scale).toBeCloseTo(at.y, 9);
      },
    ),
  );
});

it("ends every drag exactly once, including when a different finger lifts or the gesture is cancelled", async () => {
  const step = fc.record({
    finger: fc.nat(3),
    at: point,
    wait: fc.nat(HOLD_MS),
    action: fc.constantFrom("touch", "touch", "move", "rest", "frame", "cancel"),
  });
  await fc.assert(
    fc.property(fc.array(step, { minLength: 5, maxLength: 60 }), (steps) => {
      const touching = new Set<number>();
      let held: number | undefined;
      let time = 0;
      const pad = new Trackpad((act) => {
        if (act.do === "hold") {
          expect(held).toBeUndefined();
          expect(touching.size).toBe(1);
          held = [...touching][0];
        } else if (act.do === "release") {
          expect(held).toBeDefined();
          held = undefined;
        } else if (act.do === "click") {
          expect(held).toBeUndefined();
          expect(touching.size).toBe(0);
        }
      });
      for (const { finger, at, wait, action } of steps) {
        time += wait;
        if (action === "touch") {
          if (touching.delete(finger)) {
            pad.up(finger, time);
          } else {
            touching.add(finger);
            pad.down(finger, at, time);
          }
        } else if (action === "rest") {
          pad.rested(time);
        } else if (action === "move") {
          pad.move(finger, at, time);
        } else if (action === "frame") {
          pad.frame();
        } else {
          touching.clear();
          pad.cancel();
        }
        if (held !== undefined) {
          expect(touching.has(held)).toBe(true);
        }
      }
      pad.cancel();
      pad.cancel();
      expect(held).toBeUndefined();
    }),
  );
});

it("keeps just the latest desktop live when messages are grouped into turns", async () => {
  const batch = fc.array(fc.constantFrom(DESKTOP_VIEW_TYPE, "image/png", "text/plain"));
  await fc.assert(
    fc.property(
      fc.array(fc.record({ grouped: fc.boolean(), batches: fc.array(batch) })),
      (turns) => {
        let latest: string | undefined;
        const rows: Array<Parameters<typeof newestDesktop>[0][number]> = [];
        for (const [i, turn] of turns.entries()) {
          const made = turn.batches.map((files, j) => ({
            kind: "made" as const,
            files: files.map((contentType, k) => {
              const id = `${i}-${j}-${k}`;
              if (contentType === DESKTOP_VIEW_TYPE) {
                latest = id;
              }
              return { id, contentType };
            }),
          }));
          if (turn.grouped) {
            rows.push({ kind: "turn", rows: made });
          } else {
            rows.push(...made);
          }
          rows.push({ kind: "answer" });
        }
        expect(newestDesktop(rows)).toBe(latest);
      },
    ),
  );
});
