import { describe, expect, it } from "vite-plus/test";
import { isSling, shoot, thinned } from "../web/sling.ts";

const ROOM = 77;
const HEIGHT = 65;
const pulls = [90, 110, 130, 150, 170, 220];
const shot = (pulled: number) =>
  shoot({ pulled, cloud: { height: HEIGHT, above: 7, stretched: 1.08, turned: 14, room: ROOM } });

const deepest = (pulled: number) => {
  const { moments, hitsAt } = shot(pulled);
  return Math.max(...moments.filter(({ ms }) => ms > hitsAt).map(({ list }) => list));
};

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

  // Thomas, 2 January 2027: "we should stay inside the application. the physics of yours also dont make snense".
  it("keeps the cloud in the page, above the list and in its own shape", () => {
    for (const pulled of pulls) {
      const { moments, hitsAt } = shot(pulled);
      expect(hitsAt).toBeGreaterThan(0);
      for (const { foot, list, tall } of moments) {
        expect(foot - tall * HEIGHT).toBeGreaterThanOrEqual(-ROOM - 0.01);
        expect(foot).toBeLessThanOrEqual(list + 0.01);
        expect(tall).toBeGreaterThan(0.72);
        expect(tall).toBeLessThan(1.2);
      }
    }
  });

  it("throws the cloud harder the further it was pulled", () => {
    expect(deepest(130)).toBeGreaterThan(deepest(95));
    expect(deepest(165)).toBeGreaterThan(deepest(130));
  });

  it("is drawn close to what was reckoned", () => {
    for (const { foot, ms } of shot(150).moments) {
      const drawn = thinned(shot(150).moments, "foot");
      const after = drawn.findIndex((one) => one.ms >= ms);
      const [before, next] = [drawn[Math.max(0, after - 1)], drawn[after]];
      const way =
        ms === next?.ms ? 1 : (ms - (before?.ms ?? 0)) / ((next?.ms ?? 1) - (before?.ms ?? 0));
      const at = (before?.foot ?? 0) + ((next?.foot ?? 0) - (before?.foot ?? 0)) * way;
      expect(Math.abs(at - foot)).toBeLessThan(0.6);
    }
  });
});
