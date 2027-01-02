import { describe, expect, it } from "vite-plus/test";
import { forceOf } from "../web/sling.ts";

describe("a list that is let go", () => {
  it("shoots up harder the further down it is", () => {
    expect(forceOf(60, 0, 500)).toBeUndefined();
    expect(forceOf(120, 0, 500)).toBeGreaterThan(0);
    expect(forceOf(150, 0, 500)).toBeGreaterThan(forceOf(120, 0, 500) ?? 1);
    expect(forceOf(400, 0, 500)).toBe(1);
  });

  it("just scrolls under a finger that is on its way up", () => {
    expect(forceOf(150, 1, 8)).toBeUndefined();
    expect(forceOf(150, 1, 300)).toBeDefined();
    expect(forceOf(150, -2, 8)).toBeDefined();
  });
});
