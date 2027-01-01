// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import type { LimitWindow } from "../../src/plan-limits.ts";
import { backText, PlanBar } from "../../web/plan-limits.tsx";

vi.mock("../../web/hooks.ts", () => ({}));
vi.mock("../../web/answers.ts", () => ({ answers: {} }));
vi.mock("../../web/agent-list.tsx", () => ({}));

const resetsAt = new Date(2027, 0, 5, 14).getTime();
const window = (hours: number, left: number, more?: Partial<LimitWindow>): LimitWindow => ({
  hours,
  used: 1 - left,
  resetsAt,
  ...more,
});
const metersOf = (windows: Array<LimitWindow>, isOpen = false) => {
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(
    createElement(PlanBar, { limits: { at: 0, windows }, isOpen, isUnread: false }),
  );
  return Array.from(box.querySelectorAll(".plan-meter"), (meter) => meter.textContent);
};

const back = (windows: Array<LimitWindow>) => backText({ at: 0, windows });

it("leads with the week, whatever is left of the hours or of one model", () => {
  const week = window(168, 0.64);
  expect(metersOf([window(5, 0.25), week, window(168, 0.38, { models: "Fable" })])).toEqual([
    "Week 64% left, resets Tue 14:00",
    "Fable 38%",
    "5h 25%",
  ]);
  expect(metersOf([week])).toEqual(["Week 64% left, resets Tue 14:00"]);
});

it("leads with the scarcer of week and month, and with hours in a plan that has only those", () => {
  expect(metersOf([window(168, 0.5), window(720, 0.75)])).toEqual([
    "Week 50% left, resets Tue 14:00",
  ]);
  expect(metersOf([window(168, 0.5), window(720, 0.25)])).toEqual(["Month 25% left, resets 5 Jan"]);
  expect(metersOf([window(5, 0.5)])).toEqual(["5h 50% left, resets 14:00"]);
});

it("has the reset of every window once it is open, and what a plan in dollars began with", () => {
  const fable = window(168, 0.38, { models: "Fable" });
  expect(metersOf([window(5, 1), window(168, 0.64), fable], true)).toEqual([
    "Week 64% leftResets Tue 14:00",
    "Fable 38% leftResets Tue 14:00",
    "5h 100% left",
  ]);
  const month = window(720, 0.25, { dollars: { used: 30, of: 40 } });
  expect(metersOf([month], true)).toEqual(["Month $10.00 of $40 leftResets 5 Jan"]);
});

it("says when a plan that is used up is back, but not for one model alone", () => {
  expect(back([window(5, 0), window(168, 0.5)])).toBe("Back 14:00");
  const later = window(168, 0, { resetsAt: resetsAt + 3_600_000 });
  expect(back([window(5, 0), later])).toBe("Back Tue 15:00");
  expect(back([window(5, 0.01), window(168, 0, { models: "Fable" })])).toBeUndefined();
});
