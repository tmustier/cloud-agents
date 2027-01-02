import { DRAG_SURFACE } from "./haptics.ts";
import { note } from "./note.ts";
import { Stillness } from "./still.ts";

// agent-default (not a user rule): 2026-12-26 — how far a finger moves before it is clear which way it goes.
export const SLOP = 10;
// agent-default (not a user rule): 2026-12-28 — over how long before it lets go a finger's speed is taken.
const SPEED_MS = 50;
// agent-default (not a user rule): 2026-12-30 — how long after a finger's `pointerup` its `touchend` counts as lost.
const LOST_MS = 100;
// agent-default (not a user rule): 2026-12-30 — how long after a press acted a click still comes of it.
const CLICK_MS = 1000;

export const rowClosed = { byPress: false };

export type SwipePoint = { readonly x: number; readonly y: number; readonly at: number };

export type Swipes<T> = {
  edge?: number;
  sideways?: number;
  within?: (target: Element, x: number) => number;
  start: (target: Element) => T | undefined;
  goes: (what: T, by: number) => boolean;
  move: (what: T, by: number, point: SwipePoint) => void;
  rests?: (what: T, by: number) => boolean;
  end: (what: T, by: number, speed: number, point: SwipePoint | undefined) => void;
};

export function scrollsBack(target: Element, within: Element): boolean {
  for (
    let element: Element | null = target;
    element !== null && element !== within;
    element = element.parentElement
  ) {
    const { overflowX } = getComputedStyle(element);
    if (element.scrollLeft >= 1 && (overflowX === "auto" || overflowX === "scroll")) {
      return true;
    }
  }
  return false;
}

function isElement(target: EventTarget | null): target is Element {
  return target !== null && "closest" in target && typeof target.closest === "function";
}

function hasParentElement(target: EventTarget | null): target is Node {
  return target !== null && "parentElement" in target;
}

export function elementOf(target: EventTarget | null): Element | null {
  if (isElement(target)) {
    return target;
  }
  return hasParentElement(target) ? target.parentElement : null;
}

function isTouchEvent(event: Event): event is TouchEvent {
  return "touches" in event && "changedTouches" in event;
}

export function followSwipes<T>(element: HTMLElement, swipes: Swipes<T>): () => void {
  const { edge = 0, sideways = 1 } = swipes;
  let from:
    | { x: number; y: number; at: number; within: number; target: Element; what: T }
    | undefined;
  let trail: Array<{ x: number; at: number }> = [];
  let isSwiping = false;
  const ended = new AbortController();
  let touchEnded: AbortController | undefined;
  let lost: ReturnType<typeof setTimeout> | undefined;
  const still = new Stillness();
  let hasRested = false;
  const release = () => {
    clearTimeout(lost);
    still.over();
    hasRested = false;
    touchEnded?.abort();
    touchEnded = undefined;
    from = undefined;
    isSwiping = false;
  };
  // iOS sometimes fires no event for a lift. If the finger was only resting, the swipe goes on from where it is.
  const rest = (x: number, y: number) => {
    if (from === undefined || swipes.rests?.(from.what, x - from.x) === true) {
      return;
    }
    swipes.end(from.what, 0, 0, undefined);
    isSwiping = false;
    hasRested = true;
    from = { ...from, x, y, within: Infinity };
  };
  const move = (event: Event) => {
    if (!isTouchEvent(event)) {
      return;
    }
    clearTimeout(lost);
    still.over();
    const touch = event.touches[0];
    if (from === undefined || touch === undefined) {
      return;
    }
    trail = [
      ...trail.filter(({ at }) => event.timeStamp - at < SPEED_MS),
      { x: touch.clientX, at: event.timeStamp },
    ];
    // A finger that held a word is selecting text, and goes on to the words beside it.
    if (event.touches.length !== 1 || getSelection()?.isCollapsed === false) {
      if (isSwiping) {
        swipes.end(from.what, 0, 0, undefined);
      }
      release();
      return;
    }
    const by = touch.clientX - from.x;
    const down = touch.clientY - from.y;
    if (!isSwiping) {
      if (Math.abs(by) < SLOP && Math.abs(down) < SLOP) {
        return;
      }
      if (hasRested) {
        const what = swipes.start(from.target);
        if (what === undefined) {
          release();
          return;
        }
        from.what = what;
      }
      if (
        Math.abs(by) < Math.abs(down) * sideways ||
        event.timeStamp - from.at > from.within ||
        !swipes.goes(from.what, by)
      ) {
        release();
        return;
      }
      isSwiping = true;
    }
    if (event.cancelable && elementOf(event.target)?.closest(DRAG_SURFACE) === null) {
      event.preventDefault();
    }
    const { clientX: x, clientY: y } = touch;
    swipes.move(from.what, by, { x, y, at: event.timeStamp });
    still.moved(() => rest(x, y));
  };
  const settle = (letGo?: SwipePoint) => {
    if (from !== undefined && isSwiping) {
      const since = trail.find(({ at }) => letGo !== undefined && letGo.at - at < SPEED_MS);
      const speed =
        letGo !== undefined && since !== undefined
          ? (letGo.x - since.x) / Math.max(letGo.at - since.at, 1)
          : 0;
      swipes.end(from.what, letGo === undefined ? 0 : letGo.x - from.x, speed, letGo);
    }
    release();
  };
  const end = (event: Event) => {
    if (!isTouchEvent(event)) {
      return;
    }
    const touch = event.changedTouches[0];
    settle(
      event.type === "touchend" && event.touches.length === 0 && touch !== undefined
        ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp }
        : undefined,
    );
  };

  element.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];
      if (from !== undefined && isSwiping) {
        swipes.end(from.what, 0, 0, undefined);
      }
      release();
      const origin = event.target;
      const target = elementOf(origin);
      if (event.touches.length !== 1 || touch === undefined || origin === null || target === null) {
        return;
      }
      if (touch.clientX < edge || touch.clientX > window.innerWidth - edge) {
        return;
      }
      const what = swipes.start(target);
      if (what !== undefined) {
        from = {
          x: touch.clientX,
          y: touch.clientY,
          at: event.timeStamp,
          within: swipes.within?.(target, touch.clientX) ?? Infinity,
          target,
          what,
        };
        trail = [{ x: touch.clientX, at: event.timeStamp }];
        const current = new AbortController();
        touchEnded = current;
        // Detached touch targets keep receiving move, end and cancel directly, but stop bubbling them to element.
        origin.addEventListener("touchmove", move, { passive: false, signal: current.signal });
        origin.addEventListener("touchend", end, { passive: true, signal: current.signal });
        origin.addEventListener("touchcancel", end, { passive: true, signal: current.signal });
      }
    },
    { passive: true, signal: ended.signal },
  );
  // Other events that show a finger has lifted when its `touchend` never fires.
  const heard = { capture: true, signal: ended.signal };
  window.addEventListener(
    "pointerup",
    ({ isPrimary, pointerType, clientX: x, clientY: y, timeStamp: at }) => {
      if (isSwiping && isPrimary && pointerType !== "mouse") {
        clearTimeout(lost);
        lost = setTimeout(() => {
          note("lost lift", { by: "pointer" });
          settle({ x, y, at });
        }, LOST_MS);
      }
    },
    heard,
  );
  window.addEventListener(
    "click",
    ({ target }) => {
      // WebKit's switch that ticks a swipe fires its click while the finger is still down.
      if (isSwiping && elementOf(target)?.matches("input") !== true) {
        note("lost lift", { by: "click" });
        settle();
      }
    },
    heard,
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        settle();
      }
    },
    heard,
  );
  return () => {
    settle();
    ended.abort();
  };
}

// The browser still fires a click for a press that has already acted, on whatever is under the finger by then, which
// may be something the press brought there. This makes that click do nothing.
export function spendClick(): void {
  const over = new AbortController();
  const until = performance.now() + CLICK_MS;
  const heard = { capture: true, signal: over.signal };
  window.addEventListener("pointerdown", () => over.abort(), heard);
  window.addEventListener("keydown", () => over.abort(), heard);
  window.addEventListener(
    "click",
    (event) => {
      // The next press may click without a `pointerdown`, on iOS.
      if (performance.now() > until) {
        over.abort();
        return;
      }
      // WebKit fires an `<input type="checkbox" switch>` tap's click with `detail === 0`, and cancelling its default
      // action prevents the switch flip that triggers the iOS tap haptic.
      const isSwitch = elementOf(event.target)?.matches("input[switch]") === true;
      if (event.detail !== 0 || isSwitch) {
        if (!isSwitch) {
          event.preventDefault();
        }
        event.stopPropagation();
        over.abort();
      }
    },
    heard,
  );
}
