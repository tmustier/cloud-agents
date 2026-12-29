import { describe, expect, it } from "vite-plus/test";
import { dayOf } from "../web/days.ts";

const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).getTime();

describe("dayOf", () => {
  const now = new Date(at(12, 29, 3, 33));

  it("goes by the calendar's days rather than by how many hours ago it was", () => {
    expect(dayOf(at(12, 29, 0), now)).toBe("Today");
    expect(dayOf(at(12, 28, 23, 59), now)).toBe("Yesterday");
    expect(dayOf(at(12, 27, 23, 59), now)).toBe("Last 7 days");
    expect(dayOf(at(12, 22, 0), now)).toBe("Last 7 days");
  });

  it("names the month of what is older, and puts what is ahead of the clock under today", () => {
    expect(dayOf(at(12, 21, 23, 59), now)).toBe("December 2026");
    expect(dayOf(at(11, 3, 12), now)).toBe("November 2026");
    expect(dayOf(now.getTime() + 60_000, now)).toBe("Today");
  });
});
