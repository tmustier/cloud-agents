import { draw } from "./drawn.ts";
import type { Flight, Moment } from "./sling.ts";

// agent-default (not a user rule): 2027-01-02 — how long the cloud shakes itself and is annoyed, on the list and then in the bar, how long its eyes are shut by the blow, and how long the list takes the last px to its place.
const ANNOYED_MS = 1500;
const SHUT_MS = 380;
const SETTLES_MS = 160;
const ROOM_PX = 40;

const LEAPS_AT = 0.56;
const HOME_AT = 0.7;

const posed = (turned: number, wide = 1, tall = 1) =>
  `rotate(${turned.toFixed(1)}deg) scale(${wide}, ${tall})`;

const pointsOf = (moments: ReadonlyArray<Moment>, part: Exclude<keyof Moment, "ms">) =>
  moments.map((moment) => ({ ms: moment.ms, at: moment[part] }));

export function bounce(list: HTMLElement, { moments }: Flight): () => void {
  const ends = { ms: (moments.at(-1)?.ms ?? 0) + SETTLES_MS, at: 0 };
  list.style.marginBlockEnd = `${-ROOM_PX}px`;
  const animation = draw(list, [...pointsOf(moments, "list"), ends], {
    from: { transform: "translateY(0px)" },
    to: { transform: "translateY(100px)" },
    span: [0, 100],
    slack: 0.5,
  });
  const clear = () => {
    list.style.marginBlockEnd = "";
  };
  animation.addEventListener("finish", clear);
  return () => {
    animation.cancel();
    clear();
  };
}

export function widen(eyes: Element, ms: number): Animation {
  return eyes.animate([{ scale: "1" }, { scale: "1.4", offset: 0.4 }, { scale: "1.4" }], ms);
}

export const shut = (eyes: Element): Animation =>
  eyes.animate([{ scale: "1.1" }, { scale: "1" }], SHUT_MS);

/** Moves a cloud that has its place on the list at rest. */
export function ride(cloud: Element, body: Element, { moments }: Flight): void {
  const timing: KeyframeAnimationOptions = { fill: "forwards" };
  const ends = { ms: (moments.at(-1)?.ms ?? 0) + SETTLES_MS };
  draw(
    body,
    pointsOf(moments, "turned"),
    { from: { rotate: "0deg" }, to: { rotate: "100deg" }, span: [0, 100], slack: 0.5 },
    timing,
  );
  draw(
    body,
    [...pointsOf(moments, "tall"), { ...ends, at: 1 }],
    { from: { scale: "1.25 0.5" }, to: { scale: "0.75 1.5" }, span: [0.5, 1.5], slack: 0.01 },
    timing,
  );
  draw(
    cloud,
    [...pointsOf(moments, "foot"), { ...ends, at: 0 }],
    { from: { translate: "0 0" }, to: { translate: "0 100px" }, span: [0, 100], slack: 0.5 },
    timing,
  );
}

/** What a cloud in the bar does when the list hits that from below. */
export function squash(body: Element, delay: number): void {
  body.animate(
    [
      { transform: "none", easing: "ease-out" },
      { transform: posed(0, 1.18, 0.7), offset: 0.2, easing: "ease-in-out" },
      { transform: posed(0, 0.94, 1.08), offset: 0.6, easing: "ease-in-out" },
      { transform: "none" },
    ],
    { duration: 420, delay },
  );
}

// An iPhone doesn't paint what is transparent as its animation begins, nor later in it: so it begins as a speck.
const CROSS: Array<Keyframe> = [
  { opacity: 1, transform: "rotate(-25deg) scale(0.01)" },
  { opacity: 1, transform: "rotate(-25deg) scale(0.01)", offset: 0.12, easing: "ease-out" },
  { opacity: 1, transform: "rotate(4deg) scale(1.35)", offset: 0.2, easing: "ease-in-out" },
  { opacity: 1, transform: "scale(0.95)", offset: 0.27, easing: "ease-in-out" },
  { opacity: 1, transform: "scale(1.2)", offset: 0.35, easing: "ease-in-out" },
  { opacity: 1, transform: "scale(0.95)", offset: 0.43, easing: "ease-in-out" },
  { opacity: 1, transform: "scale(1.15)", offset: 0.51, easing: "ease-in-out" },
  { opacity: 1, transform: "none", offset: 0.59 },
  { opacity: 1, transform: "none", offset: 0.9, easing: "ease-in" },
  { opacity: 0, transform: "scale(0.4)" },
];

/** Shakes itself, sulks where it is under the sign of a cross one in a comic, and hops to where it belongs if that is elsewhere. */
export function sulk(
  cloud: Element,
  body: Element,
  cross: Element | null,
  way: { readonly from: string; readonly to: string },
): Animation {
  const timing: KeyframeAnimationOptions = { duration: ANNOYED_MS, fill: "forwards" };
  const easing = "ease-in-out";
  cross?.animate(CROSS, ANNOYED_MS);
  const leaps: Array<Keyframe> =
    way.from === way.to
      ? []
      : [
          { transform: posed(0, 1.08, 0.9), offset: LEAPS_AT, easing: "ease-out" },
          { transform: posed(0, 0.95, 1.07), offset: 0.62, easing },
          { transform: posed(0, 1.08, 0.9), offset: HOME_AT + 0.02, easing },
          { transform: posed(0), offset: 0.8 },
        ];
  body.animate(
    [
      { transform: posed(0, 1.1, 0.9), easing },
      { transform: posed(-6, 0.97, 1.04), offset: 0.05, easing },
      { transform: posed(6), offset: 0.1, easing },
      { transform: posed(-5), offset: 0.15, easing },
      { transform: posed(3), offset: 0.2, easing },
      { transform: posed(0), offset: 0.25, easing },
      { transform: posed(0, 0.96, 1.07), offset: 0.33, easing },
      { transform: posed(0, 1.06, 0.92), offset: 0.41, easing },
      { transform: posed(0, 1.03, 0.96), offset: 0.5, easing },
      ...leaps,
      { transform: posed(0) },
    ],
    timing,
  );
  return cloud.animate(
    [
      { transform: way.from },
      { transform: way.from, offset: LEAPS_AT, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
      { transform: way.to, offset: HOME_AT },
      { transform: way.to },
    ],
    timing,
  );
}
