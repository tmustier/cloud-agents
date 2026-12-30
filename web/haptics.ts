import { hapticDrag } from "ios-haptics";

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

/**
 * A `ref` for what lies over the place where a drag that ticks starts. On iOS it holds a switch that the finger is
 * on all along, so WebKit scrolls nothing for a drag that starts there (`scrollsFrom` does), and does not tick in the
 * first quarter of a second, nor as the finger lets go.
 */
export function ticksDrags(surface: HTMLElement | null): (() => void) | undefined {
  return surface === null ? undefined : hapticDrag(surface).destroy;
}

/** Ticks while a finger drags that went down on `target`. */
export function tickDrag(target: Element): void {
  if (canVibrate) {
    navigator.vibrate(TAP_MS);
    return;
  }
  const surface = target.closest<HTMLElement>(DRAG_SURFACE);
  if (surface !== null) {
    hapticDrag(surface).trigger();
  }
}
