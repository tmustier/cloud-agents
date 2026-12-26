// agent-default (not a user rule): 2026-12-26 — how far a finger moves before it is clear which way it goes.
const SLOP = 10;
// agent-default (not a user rule): 2026-12-26 — how much more sideways than up or down a swipe has to start.
const SIDEWAYS = 1.5;
// agent-default (not a user rule): 2026-12-26 — pixels per millisecond from which a short swipe counts as meant.
const FLICK = 0.5;
// agent-default (not a user rule): 2026-12-26 — the screen's edges belong to the browser's own way back and forward.
const EDGE = 24;

export type Swipes<T> = {
  /** What a touch on `target` would move, or undefined for nothing. */
  start: (target: Element) => T | undefined;
  /** Whether `what` goes that way: `by` is below zero towards the left. */
  goes: (what: T, by: number) => boolean;
  move: (what: T, by: number) => void;
  /** `isFlick` when the finger was fast enough for a short swipe to count. */
  end: (what: T, by: number, isFlick: boolean) => void;
};

/** Whether a touch on `target` first scrolls something sideways, such as a block of code or a row of pills. */
export function scrollsSideways(target: Element, within: Element): boolean {
  for (
    let element: Element | null = target;
    element !== null && element !== within;
    element = element.parentElement
  ) {
    const { overflowX } = getComputedStyle(element);
    if (
      (overflowX === "auto" || overflowX === "scroll") &&
      element.scrollWidth > element.clientWidth
    ) {
      return true;
    }
  }
  return false;
}

/** Follows one finger's sideways swipes on `element`, leaving scrolling and the screen's edges alone. */
export function followSwipes<T>(element: HTMLElement, swipes: Swipes<T>): () => void {
  let from: { x: number; y: number; at: number; what: T } | undefined;
  let isSwiping = false;
  const ended = new AbortController();
  const listen = <K extends "touchstart" | "touchmove" | "touchend" | "touchcancel">(
    type: K,
    heard: (event: TouchEvent) => void,
  ) => element.addEventListener(type, heard, { passive: false, signal: ended.signal });

  listen("touchstart", ({ touches }) => {
    const touch = touches[0];
    if (from !== undefined && isSwiping) {
      swipes.end(from.what, 0, false);
    }
    from = undefined;
    isSwiping = false;
    const target =
      touch === undefined ? null : document.elementFromPoint(touch.clientX, touch.clientY);
    if (touches.length !== 1 || touch === undefined || target === null) {
      return;
    }
    if (touch.clientX < EDGE || touch.clientX > window.innerWidth - EDGE) {
      return;
    }
    const what = swipes.start(target);
    if (what !== undefined) {
      from = { x: touch.clientX, y: touch.clientY, at: Date.now(), what };
    }
  });
  listen("touchmove", (event) => {
    const touch = event.touches[0];
    if (from === undefined || touch === undefined) {
      return;
    }
    const by = touch.clientX - from.x;
    const down = touch.clientY - from.y;
    if (!isSwiping) {
      if (Math.abs(by) < SLOP && Math.abs(down) < SLOP) {
        return;
      }
      if (Math.abs(by) < Math.abs(down) * SIDEWAYS || !swipes.goes(from.what, by)) {
        from = undefined;
        return;
      }
      isSwiping = true;
    }
    if (event.cancelable) {
      event.preventDefault();
    }
    swipes.move(from.what, by);
  });
  const end = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    if (from !== undefined && isSwiping) {
      const by = event.type === "touchcancel" || touch === undefined ? 0 : touch.clientX - from.x;
      swipes.end(from.what, by, Math.abs(by) / Math.max(Date.now() - from.at, 1) > FLICK);
    }
    from = undefined;
    isSwiping = false;
  };
  listen("touchend", end);
  listen("touchcancel", end);
  return () => ended.abort();
}
