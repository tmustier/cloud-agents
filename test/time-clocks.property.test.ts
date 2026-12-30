import { expect, it, vi } from "vite-plus/test";
import { useMinute } from "../web/minute.ts";
import { onSecond } from "../web/seconds.ts";
import { fc } from "./property.ts";

type Subscribe = (tell: () => void) => () => void;
const minute = vi.hoisted<{ subscribe?: typeof onSecond }>(() => ({}));
vi.mock("react", () => ({
  useSyncExternalStore(subscribe: Subscribe, read: () => number) {
    minute.subscribe = (notify) => subscribe(() => notify(read()));
    return read();
  },
}));

const step = fc.constantFrom("subscribe", "subscribe", "stop", "hide", "return", "tick", "tick");

it.each(["second", "minute"])(
  "shares one %s clock and stops at the last subscriber, across hidden tabs and repeated callbacks",
  async (unit) => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 59_999 }),
        fc.array(fc.tuple(step, fc.nat(2)), { minLength: 2, maxLength: 30 }),
        (offset, steps) => {
          const page = Object.assign(new EventTarget(), { hidden: false });
          vi.stubGlobal("document", page);
          vi.useFakeTimers({ now: Date.UTC(2027, 2, 28) + offset });
          const ticks = new Array<number>();
          const listeners = [0, 1, 2].map((id) => (at: number) => {
            expect(at).toBe(Date.now());
            ticks.push(id);
          });
          const watches = new Array<{ id: number; stop: () => void }>();
          try {
            useMinute();
            for (const [op, id] of steps) {
              ticks.length = 0;
              let tick = false;
              if (op === "subscribe") {
                const notify = listeners[id];
                if (notify === undefined || minute.subscribe === undefined) {
                  throw new Error("No clock subscriber");
                }
                const stop = unit === "second" ? onSecond(notify) : minute.subscribe(notify);
                watches.push({ id, stop });
              } else if (op === "stop") {
                const [old] = watches.splice(id, 1);
                old?.stop();
                old?.stop();
              } else if (op === "tick") {
                const wait = unit === "second" ? 1000 : 60_000 - (Date.now() % 60_000);
                vi.advanceTimersByTime(wait - 1);
                expect(ticks).toEqual([]);
                vi.advanceTimersByTime(1);
                tick = !page.hidden;
              } else if (page.hidden !== (op === "hide")) {
                page.hidden = op === "hide";
                if (page.hidden) {
                  vi.setSystemTime(Date.now() + (id - 1) * 3_600_123);
                }
                page.dispatchEvent(new Event("visibilitychange"));
                tick = !page.hidden;
              }
              expect(ticks).toEqual(tick ? watches.map((w) => w.id) : []);
              expect(vi.getTimerCount()).toBe(page.hidden || !watches.length ? 0 : 1);
            }
            for (const { stop } of watches) {
              stop();
            }
            expect(vi.getTimerCount()).toBe(0);
          } finally {
            for (const { stop } of watches) {
              stop();
            }
            vi.useRealTimers();
            vi.unstubAllGlobals();
          }
        },
      ),
    );
  },
);
