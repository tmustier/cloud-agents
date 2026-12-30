// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Limits } from "../../src/plan-limits.ts";
import { PlanLeft, PlansRead } from "../../web/plan-limits.tsx";
import { fc } from "../property.ts";

const value = vi.hoisted<{ plans: Limits["plans"] }>(() => ({ plans: {} }));
vi.mock("../../web/hooks.ts", () => ({ useAnswer: () => ({ value }) }));
vi.mock("../../web/answers.ts", () => ({ answers: { limits: {} } }));
vi.mock("../../web/agent-list.tsx", () => ({ ago: () => "now" }));

const MINUTE = 60_000;
const start = Date.UTC(2028, 1, 29, 23, 58);
const meter = fc.record({
  used: fc.nat(100),
  resets: fc.integer({ min: 1, max: 6 }),
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("an open model picker shows only the tightest unexpired allowance after each minute or return to the page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await fc.assert(
    fc.property(
      fc.array(meter, { minLength: 1, maxLength: 3 }),
      meter,
      fc.nat(5),
      (meters, seat, away) => {
        vi.setSystemTime(start);
        const box = document.createElement("div");
        const root = createRoot(box);
        const window = ({ used, resets }: { used: number; resets: number }) => ({
          used: used / 100,
          resetsAt: start + resets * MINUTE,
        });
        value.plans = {
          example: {
            at: start,
            windows: meters.map((one, i) => ({ ...window(one), hours: (i + 1) * 5 })),
          },
          radius: {
            at: start,
            windows: [{ ...window(seat), hours: 720, dollars: { used: seat.used, of: 100 } }],
          },
        };
        const check = (minute: number) => {
          const active = meters.filter(({ resets }) => resets > minute);
          const least = Math.min(...active.map(({ used }) => 100 - used));
          const expected = [
            ...(active.length > 0 ? [`${least}% left`] : []),
            ...(seat.resets > minute ? [`$${100 - seat.used}.00 left`] : []),
          ];
          expect(Array.from(box.querySelectorAll(".plan-left"), (row) => row.textContent)).toEqual(
            expected,
          );
        };
        try {
          act(() =>
            root.render(
              createElement(
                PlansRead,
                null,
                ["example", "radius", "missing"].map((provider) =>
                  createElement(PlanLeft, { key: provider, provider }),
                ),
              ),
            ),
          );
          check(0);
          for (let minute = 1; minute <= 6; minute++) {
            act(() => {
              if (minute === away + 1) {
                hidden.mockReturnValue(true);
                document.dispatchEvent(new Event("visibilitychange"));
              }
              vi.advanceTimersByTime(MINUTE);
              if (minute === away + 1) {
                hidden.mockReturnValue(false);
                document.dispatchEvent(new Event("visibilitychange"));
              }
            });
            check(minute);
          }
        } finally {
          hidden.mockReturnValue(false);
          act(() => root.unmount());
        }
      },
    ),
  );
});
