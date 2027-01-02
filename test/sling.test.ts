import { describe, expect, it } from "vite-plus/test";
import { PUFFS } from "../src/cloud-shape.ts";
import { thinned } from "../web/drawn.ts";
import { burst } from "../web/poof.ts";
import { isSling, shoot } from "../web/sling.ts";

const ROOM = 77;
const HEIGHT = 65;
const pulls = [90, 110, 130, 150, 170, 220];
const shot = (pulled: number) =>
  shoot({ pulled, cloud: { height: HEIGHT, above: 7, stretched: 1.08, turned: 14, room: ROOM } });

describe("a list that is let go", () => {
  it("is a slingshot if it is far down and the finger doesn't scroll back up", () => {
    expect(isSling(60, 0, 500)).toBe(false);
    expect(isSling(120, 0, 500)).toBe(true);
    expect(isSling(150, 1, 8)).toBe(false);
    expect(isSling(150, 1, 300)).toBe(true);
    expect(isSling(150, -2, 8)).toBe(true);
  });

  it("comes to rest in its place, with the cloud on it or without", () => {
    for (const pulled of pulls) {
      for (const { moments } of [shot(pulled), shoot({ pulled })]) {
        const last = moments.at(-1);
        expect(last?.ms).toBeLessThan(1500);
        expect(Math.abs(last?.list ?? 99)).toBeLessThan(6);
      }
    }
  });

  // Thomas, 2 January 2027: "we should stay inside the application"; "it should probably be pushed into the small space as a cloud".
  it("squashes the cloud into the gap below the top of the page, and no further", () => {
    for (const pulled of pulls) {
      const { moments, hitsAt, force } = shot(pulled);
      expect(hitsAt).toBeGreaterThan(0);
      expect(force).toBeGreaterThan(0.4);
      for (const { foot, list, tall } of moments) {
        expect(foot - tall * HEIGHT).toBeGreaterThanOrEqual(-ROOM - 0.01);
        expect(foot).toBeLessThanOrEqual(list + 0.01);
        expect(tall).toBeLessThan(1.25);
      }
      const flattest = Math.min(
        ...moments.filter(({ ms }) => ms >= hitsAt).map(({ tall }) => tall),
      );
      expect(flattest).toBeGreaterThan(0.6);
      expect(flattest).toBeLessThan(0.85);
    }
  });
});

describe("a cloud that bursts", () => {
  const room = { left: 46, right: 370, up: 60, down: 33 };

  it("throws its puffs about the gap, and has every one back in the end", () => {
    const puffs = burst(0.9, room);
    expect(puffs).toHaveLength(PUFFS.length);
    for (const { x, y, size } of puffs) {
      expect(Math.max(...x.map(({ at }) => Math.abs(at)))).toBeGreaterThan(20);
      expect([x.at(0)?.at, y.at(0)?.at, size.at(0)?.at]).toEqual([0, 0, 1]);
      expect([x.at(-1)?.at, y.at(-1)?.at, size.at(-1)?.at]).toEqual([0, 0, 1]);
      // What is left of the way home is too little to see.
      expect(Math.abs(x.at(-2)?.at ?? 99)).toBeLessThan(2);
      expect(Math.abs(y.at(-2)?.at ?? 99)).toBeLessThan(2);
    }
  });

  it("keeps its puffs in the page", () => {
    for (const force of [0.5, 0.75, 1]) {
      for (const [which, { x }] of burst(force, room).entries()) {
        const seat = ((PUFFS[which]?.cx ?? 0) - 50) * (84 / 71);
        for (const { at } of x) {
          expect(seat + at).toBeGreaterThan(-room.left);
          expect(seat + at).toBeLessThan(room.right);
        }
      }
    }
  });

  it("is drawn close to what was reckoned", () => {
    for (const { x } of burst(0.9, room)) {
      const drawn = thinned(x, 0.5);
      for (const { ms, at } of x) {
        const after = Math.max(
          1,
          drawn.findIndex((one) => one.ms >= ms),
        );
        const [before, next] = [drawn[after - 1], drawn[after]];
        if (before === undefined || next === undefined) {
          throw new Error("No way was drawn.");
        }
        const way = (ms - before.ms) / (next.ms - before.ms);
        expect(Math.abs(before.at + (next.at - before.at) * way - at)).toBeLessThan(0.51);
      }
    }
  });
});
