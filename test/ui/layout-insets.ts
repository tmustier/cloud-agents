import type { Insets } from "./devices.ts";

const CONTROLS = "button, a[href], summary, input, textarea, select, [role=textbox], [role=option]";
// agent-default (not a user rule): 2026-12-31 — rounding.
const MARGIN = 1;

const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";

const isShown = (one: Element): boolean =>
  one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
  one.closest("[inert], [aria-hidden=true], main[data-menu] .list") === null;

/** Whether a finger can move it out from under the edge. */
function isMovable(one: Element, isSideways: boolean): boolean {
  for (let up = one.parentElement; up !== null; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (
      isSideways
        ? scrolls(style.overflowX) && up.scrollWidth > up.clientWidth
        : scrolls(style.overflowY)
    ) {
      return true;
    }
  }
  return false;
}

type Box = { left: number; right: number; top: number; bottom: number };

/** What its padding leaves: a row may run on under the clock, with nothing but its colour there. */
function inside(one: Element): Box {
  const { left, right, top, bottom } = one.getBoundingClientRect();
  const style = getComputedStyle(one);
  return {
    left: left + Number.parseFloat(style.paddingLeft),
    right: right - Number.parseFloat(style.paddingRight),
    top: top + Number.parseFloat(style.paddingTop),
    bottom: bottom - Number.parseFloat(style.paddingBottom),
  };
}

/** The part of `box` that nothing around `one` cuts off. */
function shownOf(one: Element, box: Box): Box {
  let { left, right, top, bottom } = box;
  for (let up: Element | null = one; up !== null && up !== document.body; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.display === "inline") {
      continue;
    }
    const around = up.getBoundingClientRect();
    if (style.overflowX !== "visible") {
      left = Math.max(left, around.left);
      right = Math.min(right, around.right);
    }
    if (style.overflowY !== "visible") {
      top = Math.max(top, around.top);
      bottom = Math.min(bottom, around.bottom);
    }
  }
  return { left, right, top, bottom };
}

/** What is read or pressed keeps clear of the camera, the clock and the bar to swipe home by. */
export function checkInsets({ top, right, bottom, left }: Insets): Array<string> {
  const faults = new Set<string>();
  const report = (one: Element, box: Box) => {
    const words = (one.ariaLabel ?? one.textContent ?? "").trim().replaceAll(/\s+/g, " ");
    const about = `${[one.localName, ...one.classList].join(".")} “${words.slice(0, 40)}”`;
    if (box.left >= box.right || box.top >= box.bottom) {
      return;
    }
    if (box.left < left - MARGIN && box.right > 0 && !isMovable(one, true)) {
      faults.add(`${about} is ${Math.round(left - box.left)} px under the left edge`);
    }
    if (box.right > innerWidth - right + MARGIN && box.left < innerWidth && !isMovable(one, true)) {
      faults.add(
        `${about} is ${Math.round(box.right - innerWidth + right)} px under the right edge`,
      );
    }
    if (box.top < top - MARGIN && box.bottom > 0 && !isMovable(one, false)) {
      faults.add(`${about} is ${Math.round(top - box.top)} px under the clock`);
    }
    if (
      box.bottom > innerHeight - bottom + MARGIN &&
      box.top < innerHeight &&
      !isMovable(one, false)
    ) {
      faults.add(
        `${about} is ${Math.round(box.bottom - innerHeight + bottom)} px under the bottom edge`,
      );
    }
  };
  for (const one of document.querySelectorAll(CONTROLS)) {
    if (isShown(one) && !one.matches(".place-shade")) {
      report(one, shownOf(one, inside(one)));
    }
  }
  const range = new Range();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    const parent = text.parentElement;
    if (
      text.textContent?.trim() &&
      parent !== null &&
      !parent.matches("style, script, option") &&
      isShown(parent)
    ) {
      range.selectNodeContents(text);
      const box = shownOf(parent, range.getBoundingClientRect());
      if (box.right > box.left + 1 && box.bottom > box.top + 1) {
        report(parent, box);
      }
    }
  }
  return [...faults];
}
