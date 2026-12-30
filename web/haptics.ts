// agent-default (not a user rule): 2026-12-28 — how long Android vibrates for a tap.
const TAP_MS = 10;

const touch = window.matchMedia("(pointer: coarse)");
/** What `ticksDrags` was given. */
export const DRAG_SURFACE = ".drag-surface";
const canVibrate = "vibrate" in navigator;
const hasSwitch = "switch" in HTMLInputElement.prototype;

/**
 * A `ref` that lets a phone tick when a button or its tappable part is pressed.
 *
 * iOS has no vibration for pages, only the tick of its own switch, and that only for a finger's tap on the switch
 * or its label: https://bugs.webkit.org/show_bug.cgi?id=309082. So a clear label with a hidden switch covers the
 * button. The switch's click is the one that presses the button: the label's own comes first and does not get
 * there, as a button that goes away with it would take the tick along. Either is a click the browser has already
 * acted on, so a button that submits a form goes without.
 */
export function ticks(surface: HTMLElement | null): (() => void) | undefined {
  if (surface === null || !touch.matches) {
    return undefined;
  }
  const button = surface.closest("button");
  if (button?.type === "submit" && button.form !== null) {
    return undefined;
  }
  if (canVibrate) {
    const vibrate = () => navigator.vibrate(TAP_MS);
    surface.addEventListener("click", vibrate);
    return () => surface.removeEventListener("click", vibrate);
  }
  if (!hasSwitch) {
    return undefined;
  }
  const knob = document.createElement("input");
  knob.type = "checkbox";
  knob.setAttribute("switch", "");
  const label = document.createElement("label");
  label.className = "tick";
  label.ariaHidden = "true";
  label.append(knob);
  label.addEventListener("click", (event) => {
    if (event.target !== knob) {
      event.stopPropagation();
    }
  });
  surface.append(label);
  return () => label.remove();
}

// WebKit's switch follows a finger from 200 ms after it landed; asked to flip before, it doesn't tick.
const FOLLOWED_MS = 225;
// Wide enough that either half of it reaches past a finger anywhere on a button.
const TRACK_PX = 224;

export type HeldTicks = { readonly tick: () => void; readonly stop: () => void };

/**
 * Lets a phone tick while a finger that landed on `button` is held or slides, at each `tick`, and for a tap.
 *
 * iOS ticks when a finger pushes its switch over, as often as that happens in one touch. So the finger lands on a
 * clear switch over the button, which is moved along to keep the finger on the half it has, and at a `tick` moved to
 * have it on the other. WebKit looks where the finger is only when it moves, so the tick of a finger that lies still
 * waits until it stirs: https://github.com/WebKit/WebKit/blob/main/Source/WebCore/html/CheckboxSwitch.cpp
 */
export function ticksWhileHeld(button: HTMLButtonElement): HeldTicks {
  if (canVibrate) {
    return { tick: () => navigator.vibrate(TAP_MS), stop: () => {} };
  }
  if (!touch.matches || !hasSwitch) {
    return { tick: () => {}, stop: () => {} };
  }
  const knob = document.createElement("input");
  knob.type = "checkbox";
  knob.setAttribute("switch", "");
  knob.className = "tick-held";
  knob.tabIndex = -1;
  knob.ariaHidden = "true";
  knob.style.inlineSize = `${TRACK_PX}px`;
  let landedAt = 0;
  let isOn = false;
  let isDue = false;
  const follow = ({ clientX }: Touch) => {
    const { left, width } = button.getBoundingClientRect();
    const x = (clientX - left) * (button.offsetWidth / width);
    knob.style.left = `${x - TRACK_PX * (isOn ? 0.85 : 0.15)}px`;
    // WebKit goes by the layout it has.
    knob.getBoundingClientRect();
  };
  const land = ({ touches: [finger] }: TouchEvent) => {
    landedAt = performance.now();
    isOn = false;
    isDue = false;
    knob.checked = false;
    if (finger !== undefined) {
      follow(finger);
    }
  };
  const slide = ({ targetTouches: [finger] }: TouchEvent) => {
    if (isDue && performance.now() - landedAt >= FOLLOWED_MS) {
      isDue = false;
      isOn = !isOn;
    }
    if (finger !== undefined) {
      follow(finger);
    }
  };
  knob.addEventListener("touchstart", land, { passive: true });
  knob.addEventListener("touchmove", slide, { passive: true });
  button.append(knob);
  return {
    tick: () => {
      isDue = true;
    },
    stop: () => knob.remove(),
  };
}

/** Whether a drag ticks only when it starts on what `ticksDrags` was given, as on iOS. */
export const needsDragStrip = touch.matches && hasSwitch && !canVibrate;

type DragHandle = { readonly trigger: () => void; readonly destroy: () => void };

export type DragTouchEvent = Event & { readonly touches: { readonly length: number } };

export type DragSurface = { readonly style: { position: string } };

export type DragWrapper = {
  readonly style: {
    position: string;
    inset: string;
    overflow: string;
    pointerEvents: string;
    opacity: string;
  };
  readonly dataset: Record<string, string | undefined>;
  ariaHidden: string | null;
  remove: () => void;
};

export type DragInput = EventTarget & {
  type: string;
  tabIndex: number;
  checked: boolean;
  readonly style: {
    position: string;
    margin: string;
    top: string;
    left: string;
    width: string;
    height: string;
    direction: string;
    pointerEvents: string;
    touchAction: string;
  };
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  getBoundingClientRect: () => { readonly left: number };
  remove: () => void;
};

export type DragHost<S extends DragSurface, W extends DragWrapper, I extends DragInput> = {
  readonly isStatic: (surface: S) => boolean;
  readonly makeWrapper: () => W;
  readonly makeInput: () => I;
  readonly attachWrapper: (surface: S, wrapper: W) => void;
  readonly attachInput: (wrapper: W, input: I) => void;
  readonly document: EventTarget;
  readonly window: EventTarget;
  readonly scheduleFrame: (run: () => void) => number;
  readonly cancelFrame: (id: number) => void;
};

const browserHost: DragHost<HTMLElement, HTMLDivElement, HTMLInputElement> = {
  isStatic: (surface) => getComputedStyle(surface).position === "static",
  makeWrapper: () => document.createElement("div"),
  makeInput: () => document.createElement("input"),
  attachWrapper: (surface, wrapper) => surface.append(wrapper),
  attachInput: (wrapper, input) => wrapper.append(input),
  document,
  window,
  scheduleFrame: (run) => requestAnimationFrame(run),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

const isTouchEvent = (event: Event): event is DragTouchEvent =>
  "touches" in event &&
  typeof event.touches === "object" &&
  event.touches !== null &&
  "length" in event.touches &&
  typeof event.touches.length === "number";

const drags = new WeakMap<DragSurface, DragHandle>();

/**
 * Keeps an invisible WebKit switch over `surface` so a horizontal drag can tick once it crosses the threshold.
 *
 * When a touch ends without ticking (such as a vertical scroll or tap), suppressing `touchend` or removing `switch` on
 * iOS WebKit leaves mouse-event capture stuck on that `<input>` node (even if removed and re-inserted), so the next tap
 * anywhere on the page sends its `mousedown`/`mouseup`/`click` to the switch instead of the tapped button. Replacing
 * the cancelled switch with a fresh `<input>` drops WebKit's capture immediately.
 */
export function dragHandle<S extends DragSurface, W extends DragWrapper, I extends DragInput>(
  surface: S,
  host: DragHost<S, W, I>,
): DragHandle {
  const existing = drags.get(surface);
  if (existing !== undefined) {
    return existing;
  }
  const previousPosition = surface.style.position;
  const wasStatic = host.isStatic(surface);
  if (wasStatic) {
    surface.style.position = "relative";
  }
  const wrapper = host.makeWrapper();
  wrapper.dataset["hapticDrag"] = "";
  wrapper.ariaHidden = "true";
  Object.assign(wrapper.style, {
    position: "absolute",
    inset: "0",
    overflow: "clip",
    pointerEvents: "none",
    opacity: "0.01",
  });
  host.attachWrapper(surface, wrapper);

  const ended = new AbortController();
  let knob: I | undefined;
  let knobEnded: AbortController | undefined;
  let activeTouch: AbortController | undefined;
  let startedAt = 0;
  let visual = false;
  let hasTriggered = false;
  let flipTimer: ReturnType<typeof setTimeout> | undefined;
  let swapFrame = 0;

  const place = (input: I, on: boolean) => {
    visual = on;
    input.style.left = on ? "-286%" : "-14%";
  };

  const clearTouch = () => {
    activeTouch?.abort();
    activeTouch = undefined;
    clearTimeout(flipTimer);
    flipTimer = undefined;
  };

  const flip = () => {
    flipTimer = undefined;
    if (activeTouch !== undefined && knob !== undefined) {
      place(knob, !visual);
      // WebKit reads the switch position from layout to decide whether the finger crossed it.
      knob.getBoundingClientRect();
      hasTriggered = true;
    }
  };

  const mount = () => {
    knobEnded?.abort();
    knob?.remove();
    if (ended.signal.aborted) {
      knob = undefined;
      knobEnded = undefined;
      return;
    }
    const next = host.makeInput();
    next.type = "checkbox";
    next.setAttribute("switch", "");
    next.tabIndex = -1;
    Object.assign(next.style, {
      position: "absolute",
      margin: "0",
      top: "0",
      left: "-14%",
      width: "400%",
      height: "100%",
      direction: "ltr",
      pointerEvents: "auto",
      touchAction: "none",
    });
    const own = new AbortController();
    const { signal } = own;
    next.addEventListener("click", (event) => event.stopPropagation(), { signal });
    next.addEventListener(
      "touchstart",
      (event) => {
        if (!isTouchEvent(event) || event.touches.length !== 1) {
          return;
        }
        clearTouch();
        host.cancelFrame(swapFrame);
        next.removeAttribute("switch");
        next.setAttribute("switch", "");
        place(next, next.checked);
        startedAt = performance.now();
        hasTriggered = false;
        activeTouch = new AbortController();
        const cancelOptions = { signal: activeTouch.signal, capture: true, passive: true };
        host.document.addEventListener("touchstart", clearTouch, cancelOptions);
        host.document.addEventListener("visibilitychange", clearTouch, cancelOptions);
        host.window.addEventListener("blur", clearTouch, cancelOptions);
      },
      { passive: true, signal },
    );
    const finish = (event: Event) => {
      const touches = isTouchEvent(event) ? event.touches.length : 0;
      const isCancelled =
        activeTouch === undefined || !hasTriggered || event.type === "touchcancel" || touches > 0;
      clearTouch();
      host.cancelFrame(swapFrame);
      if (isCancelled) {
        if (event.cancelable) {
          event.preventDefault();
        }
        next.removeAttribute("switch");
        mount();
      } else {
        swapFrame = host.scheduleFrame(() => {
          if (knob === next) {
            mount();
          }
        });
      }
    };
    next.addEventListener("touchend", finish, { passive: false, signal });
    next.addEventListener("touchcancel", finish, { passive: false, signal });
    knob = next;
    knobEnded = own;
    host.attachInput(wrapper, next);
  };

  mount();

  const handle: DragHandle = {
    trigger() {
      if (activeTouch === undefined || flipTimer !== undefined) {
        return;
      }
      const wait = FOLLOWED_MS - (performance.now() - startedAt);
      if (wait > 0) {
        flipTimer = setTimeout(flip, wait);
      } else {
        flip();
      }
    },
    destroy() {
      if (ended.signal.aborted) {
        return;
      }
      ended.abort();
      clearTouch();
      host.cancelFrame(swapFrame);
      knobEnded?.abort();
      knob?.remove();
      wrapper.remove();
      if (wasStatic && surface.style.position === "relative") {
        surface.style.position = previousPosition;
      }
      drags.delete(surface);
    },
  };
  drags.set(surface, handle);
  return handle;
}

/**
 * A `ref` for what lies over the place where a drag that ticks starts. On iOS it holds a switch that the finger is
 * on all along, so WebKit scrolls nothing for a drag that starts there (`scrollsFrom` does), and does not tick in the
 * first quarter of a second, nor as the finger lets go.
 */
export function ticksDrags(surface: HTMLElement | null): (() => void) | undefined {
  return surface === null || !needsDragStrip ? undefined : dragHandle(surface, browserHost).destroy;
}

/** Ticks while a finger drags that went down on `target`. */
export function tickDrag(target: Element): void {
  if (canVibrate) {
    navigator.vibrate(TAP_MS);
    return;
  }
  const surface = target.closest<HTMLElement>(DRAG_SURFACE);
  if (surface !== null && needsDragStrip) {
    dragHandle(surface, browserHost).trigger();
  }
}
