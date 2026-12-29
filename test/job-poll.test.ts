import { describe, expect, it } from "vite-plus/test";
import { isStarting, pollDelay } from "../src/job-poll.ts";

describe("looking at a running job", () => {
  it("looks every 2 s at first, then less often, and every 15 s from its first minute on", () => {
    expect([0, 4000, 8000, 20_000, 40_000, 60_000, 3_600_000].map(pollDelay)).toEqual([
      2000, 2000, 2000, 5000, 10_000, 15_000, 15_000,
    ]);
  });

  it("looks about a dozen times in a run's first minute, where it looked four times before", () => {
    let age = 0;
    let looks = 0;
    while (age < 60_000) {
      age += pollDelay(age);
      looks++;
    }
    expect(looks).toBeLessThanOrEqual(14);
    expect(looks).toBeGreaterThanOrEqual(10);
  });

  it("waits for a container that does not run yet, until it was seen to stop or had a minute to start", () => {
    expect(isStarting(2000, false)).toBe(true);
    expect(isStarting(59_000, false)).toBe(true);
    expect(isStarting(2000, true)).toBe(false);
    expect(isStarting(60_000, false)).toBe(false);
  });
});
