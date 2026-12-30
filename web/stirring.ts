import { prefersReducedMotion } from "./held.tsx";
import { ownerSignal } from "./owner.ts";

type Habit = {
  /** The part of a cloud that moves. */
  part: string;
  /** How long after one cloud the next has its turn, and how long the only cloud there is waits for its own. */
  turnMs: number;
  aloneMs: number;
  frames: ReadonlyArray<Keyframe>;
  duration: number;
};

// agent-default (not a user rule): 2026-12-30 — how often clouds blink, and wave when they ask something.
const HABITS: ReadonlyArray<Habit> = [
  {
    part: ".blink",
    turnMs: 1300,
    aloneMs: 4500,
    frames: [{ scale: "1 1" }, { scale: "1 0.1" }, { scale: "1 1" }],
    duration: 240,
  },
  {
    part: ".arm",
    turnMs: 3600,
    aloneMs: 6000,
    frames: [0, -16, 16, -16, 16, 0].map((degrees) => ({
      rotate: `${degrees}deg`,
      easing: "ease-in-out",
    })),
    duration: 1700,
  },
];

function isInSight(part: Element): boolean {
  if (!part.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
    return false;
  }
  const { top, bottom, left, right } = part.getBoundingClientRect();
  return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
}

/**
 * Lets the clouds in sight blink and wave, one at a time and each at a moment of its own. A CSS animation that never
 * ends has the browser draw 60 times a second, also while the eyes just stay open.
 */
export function stirClouds(): void {
  for (const { part, turnMs, aloneMs, frames, duration } of HABITS) {
    let last: Element | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (clouds: number) => {
      const most = Math.max(turnMs, aloneMs / Math.max(clouds, 1));
      timer = setTimeout(stir, most * (0.7 + Math.random() * 0.6));
    };
    const stir = () => {
      const clouds = prefersReducedMotion()
        ? []
        : [...document.querySelectorAll(part)].filter(isInSight);
      const others = clouds.filter((one) => one !== last);
      last = others[Math.floor(Math.random() * others.length)] ?? clouds[0];
      last?.animate([...frames], duration);
      wait(clouds.length);
    };
    const look = () => {
      clearTimeout(timer);
      if (!document.hidden) {
        wait(0);
      }
    };
    document.addEventListener("visibilitychange", look, { signal: ownerSignal });
    ownerSignal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    look();
  }
}

function listenButForRounds(
  this: Element,
  ...given: Parameters<EventTarget["addEventListener"]>
): void {
  const [type, listener, capture] = given;
  if (
    (type === "animationiteration" || type === "animationstart" || type === "animationend") &&
    typeof capture === "boolean" &&
    typeof listener === "function" &&
    listener.name.startsWith("bound ") &&
    Object.keys(this).some((key) => key.startsWith("_reactListening"))
  ) {
    return;
  }
  EventTarget.prototype.addEventListener.call(this, ...given);
}

/**
 * Skips React's unused CSS animation listeners on the root and each portal. Even a start or end listener makes WebKit
 * wake for every round. React marks its containers before adding bound handlers for both capture and bubble.
 * https://github.com/facebook/react/blob/main/packages/react-dom-bindings/src/events/DOMPluginEventSystem.js
 * https://github.com/WebKit/WebKit/blob/main/Source/WebCore/animation/KeyframeEffect.cpp#L2897
 */
export function ignoreRounds(): void {
  Element.prototype.addEventListener = listenButForRounds;
}
