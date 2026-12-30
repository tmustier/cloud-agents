import { expect, it, vi } from "vite-plus/test";
import { onSecond } from "../web/seconds.ts";

it("shares a clock between visible times, pauses in the background and stops at the last one", () => {
  vi.useFakeTimers({ now: 0 });
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const first: Array<number> = [];
  const second: Array<number> = [];
  const stopFirst = onSecond((now) => first.push(now));
  const stopSecond = onSecond((now) => second.push(now));
  try {
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2500);
    expect(first).toEqual([1000]);
    stopFirst();
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(first).toEqual([1000]);
    expect(second).toEqual([1000, 3500, 4500]);
    stopSecond();
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stopFirst();
    stopSecond();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
