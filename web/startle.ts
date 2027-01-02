/** The cloud of the bar as it notices that the list under it is pulled away, gets a fright, runs after it, and comes home. */

// agent-default (not a user rule): 2027-01-02 — how long its eyes are on the list before it is startled, how long that takes, and how long it takes to the heading and back.
const NOTICES_MS = 100;
const STARTLED_MS = 390;
const CHASE_MS = 240;
const HOME_MS = 460;

const STARTLED: Array<Keyframe> = [
  { transform: "none", easing: "ease-out" },
  { transform: "scale(1.12, 0.82)", offset: 0.14, easing: "cubic-bezier(0.2, 0.8, 0.4, 1)" },
  { transform: "translateY(-17px) scale(0.92, 1.14)", offset: 0.4, easing: "ease-in" },
  { transform: "scale(1.08, 0.9)", offset: 0.66, easing: "ease-out" },
  { transform: "scale(0.98, 1.03)", offset: 0.84, easing: "ease-in-out" },
  { transform: "none" },
];
const WIDE_EYES: Array<Keyframe> = [
  { scale: "1", easing: "ease-out" },
  { scale: "1.4", offset: 0.24 },
  { scale: "1.3", offset: 0.8, easing: "ease-in" },
  { scale: "1" },
];
const ALARM: Array<Keyframe> = [
  { opacity: 0, transform: "translateY(12px) scale(0.3)", offset: 0 },
  { opacity: 1, transform: "translateY(12px) scale(0.3)", offset: 0.12, easing: "ease-out" },
  { opacity: 1, transform: "translateY(-4px) scale(1.25)", offset: 0.36, easing: "ease-in-out" },
  { opacity: 1, transform: "none", offset: 0.52 },
  { opacity: 1, transform: "none", offset: 0.84, easing: "ease-in" },
  { opacity: 0, transform: "translateY(-6px) scale(0.8)", offset: 1 },
];
const RUNS: Array<Keyframe> = [
  { transform: "none", easing: "ease-out" },
  { transform: "scale(1.16, 0.78)", offset: 0.24, easing: "ease-in" },
  { transform: "rotate(6deg) scale(0.88, 1.18)", offset: 0.5 },
  { transform: "rotate(4deg) scale(0.9, 1.15)", offset: 0.86, easing: "ease-out" },
  { transform: "none" },
];

/** Returns the one that ends last. */
export function startle(body: Element, eyes: Element | null, alarm: Element | null): Animation {
  const timing = { duration: STARTLED_MS, delay: NOTICES_MS };
  eyes?.animate(WIDE_EYES, timing);
  alarm?.animate(ALARM, timing);
  return body.animate(STARTLED, timing);
}

/** It crouches, and is off to where the heading is. */
export function chase(cloud: Element, body: Element, from: string, to: string): Animation {
  const timing: KeyframeAnimationOptions = { duration: CHASE_MS, fill: "forwards" };
  body.animate(RUNS, { ...timing, fill: "none" });
  return cloud.animate(
    [
      { transform: from },
      { transform: from, offset: 0.24, easing: "cubic-bezier(0.5, 0, 0.7, 0.7)" },
      { transform: to, offset: 0.9 },
      { transform: to },
    ],
    timing,
  );
}

/** `pose` is how it leaned as it let go. */
export function flyHome(
  cloud: Element,
  body: Element,
  pose: string,
  from: string,
  to: string,
): Animation {
  const timing: KeyframeAnimationOptions = { duration: HOME_MS, fill: "forwards" };
  body.animate(
    [
      { transform: pose, easing: "ease-out" },
      { transform: "rotate(-5deg) scale(1.05, 0.94)", offset: 0.24, easing: "ease-in-out" },
      { transform: "rotate(3deg) scale(0.97, 1.05)", offset: 0.55, easing: "ease-in-out" },
      { transform: "scale(1.09, 0.9)", offset: 0.8, easing: "ease-in-out" },
      { transform: "none" },
    ],
    timing,
  );
  return cloud.animate(
    [
      { transform: from, easing: "cubic-bezier(0.3, 0.75, 0.4, 1)" },
      { transform: to, offset: 0.76 },
      { transform: to },
    ],
    timing,
  );
}
