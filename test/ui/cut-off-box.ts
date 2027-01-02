import { keyboardTop } from "./keyboard-top.ts";

// agent-default (not a user rule): 2027-01-01 — less than this of a line can't be read.
const LEAST_PX = 16;

type Span = { from: number; to: number };

function shownAround(inner: Element | null): Span {
  let from = 0;
  let to = keyboardTop();
  for (let up = inner; up !== null && up !== document.body; up = up.parentElement) {
    if (up.matches("main") || getComputedStyle(up).overflowY !== "visible") {
      const rect = up.getBoundingClientRect();
      from = Math.max(from, rect.top);
      to = Math.min(to, rect.bottom);
    }
  }
  return { from, to };
}

const say = (what: string, { top, bottom }: DOMRect, { from, to }: Span) =>
  `${location.pathname}: ${what}${Math.round(top)} to ${Math.round(bottom)}, shown from ${Math.round(from)} to ${Math.round(to)}`;

function isMoving(inner: Element): boolean {
  for (let up: Element | null = inner; up !== null; up = up.parentElement) {
    if (up.getAnimations().some(({ playState }) => playState === "running")) {
      return true;
    }
  }
  return false;
}

/** The message box being written in where it, or a button in it such as Send, is cut off or scrolled away. */
export function cutOffBox(): string | null {
  const { activeElement: box } = document;
  if (box === null || !box.matches(":is(.dock, .reply-box) [role='textbox']") || isMoving(box)) {
    return null;
  }
  const text = box.getBoundingClientRect();
  const around = shownAround(box.parentElement);
  const seen = Math.min(text.bottom, around.to) - Math.max(text.top, around.from);
  if (seen < Math.min(text.height, LEAST_PX)) {
    return say("", text, around);
  }
  const field = box.closest(".field");
  const aroundField = shownAround(field);
  for (const button of field?.querySelectorAll(":scope > button") ?? []) {
    const rect = button.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    if (button.checkVisibility() && (middle < aroundField.from || middle > aroundField.to)) {
      return say(`${button.ariaLabel ?? "a button"} `, rect, aroundField);
    }
  }
  return null;
}

/** The message box being written in where a finger can scroll it away: each scroller around it taken to either end. */
export function scrolledAway(): string | null {
  const { activeElement: box } = document;
  if (box === null || !box.matches(":is(.dock, .reply-box) [role='textbox']")) {
    return null;
  }
  for (let up = box.parentElement; up !== null && up !== document.body; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (up.scrollHeight - up.clientHeight < 1 || !["auto", "scroll"].includes(overflowY)) {
      continue;
    }
    const was = up.scrollTop;
    for (const [end, top] of [
      ["start", 0],
      ["end", up.scrollHeight],
    ] as const) {
      up.scrollTo({ top, behavior: "instant" });
      const cut = cutOffBox();
      if (cut !== null) {
        up.scrollTo({ top: was, behavior: "instant" });
        return `${cut}, once ${up.className || up.tagName} was scrolled to its ${end}`;
      }
    }
    up.scrollTo({ top: was, behavior: "instant" });
  }
  return null;
}
