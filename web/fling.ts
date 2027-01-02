import { thinned } from "./sling.ts";
import type { Flight, Moment } from "./sling.ts";

// agent-default (not a user rule): 2027-01-02 — how long the cloud is dazed on the list and in the bar before its head is clear, how long its eyes are shut by the blow, how long the list takes the last px to its place, and how long a cloud in the bar takes to hop when the list hits that.
const DAZED_MS = 1250;
const SHUT_MS = 260;
const SETTLES_MS = 160;
const HOPS_MS = 420;
const ROOM_PX = 40;

const LEAPS_AT = 0.46;
const HOME_AT = 0.62;

const down = (px: number) => `translateY(${px.toFixed(1)}px)`;
const posed = (turned: number, wide = 1, tall = 1) =>
  `rotate(${turned.toFixed(1)}deg) scale(${wide}, ${tall})`;

const lastsOf = ({ moments }: Flight) => Math.max(1, moments.at(-1)?.ms ?? 1);

// As an easing and not as keyframes, each of which an iPhone works out before it draws the first.
const easingOf = (
  moments: ReadonlyArray<Moment>,
  part: "list" | "foot" | "tall" | "turned",
  toOne: (value: number) => number,
  lasts: number,
) =>
  `linear(${thinned(moments, part)
    .map((moment) => `${toOne(moment[part]).toFixed(4)} ${((moment.ms / lasts) * 100).toFixed(2)}%`)
    .join(", ")})`;

const PX = 100;
const pxToOne = (px: number) => px / PX;
const TALL = { least: 0.5, most: 1.5 };
const scaled = (tall: number) => `${(1.5 - tall / 2).toFixed(3)} ${tall}`;

export function bounce(list: HTMLElement, flight: Flight): () => void {
  const lasts = lastsOf(flight) + SETTLES_MS;
  const moments = [...flight.moments, { ms: lasts, list: 0, foot: 0, tall: 1, turned: 0 }];
  list.style.marginBlockEnd = `${-ROOM_PX}px`;
  const animation = list.animate([{ transform: down(0) }, { transform: down(PX) }], {
    duration: lasts,
    easing: easingOf(moments, "list", pxToOne, lasts),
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
export function ride(cloud: Element, body: Element, flight: Flight): Animation {
  const lasts = lastsOf(flight);
  const moves = (
    one: Element,
    frames: Array<Keyframe>,
    part: "foot" | "tall" | "turned",
    toOne: (value: number) => number,
  ) =>
    one.animate(frames, {
      duration: lasts,
      fill: "forwards",
      easing: easingOf(flight.moments, part, toOne, lasts),
    });
  moves(body, [{ rotate: "0deg" }, { rotate: `${PX}deg` }], "turned", pxToOne);
  moves(
    body,
    [{ scale: scaled(TALL.least) }, { scale: scaled(TALL.most) }],
    "tall",
    (tall) => (tall - TALL.least) / (TALL.most - TALL.least),
  );
  return moves(cloud, [{ translate: "0 0" }, { translate: `0 ${PX}px` }], "foot", pxToOne);
}

/** Sways on the list until it finds its feet, and hops back into the bar. */
export function comeRound(
  cloud: Element,
  body: Element,
  way: { readonly from: string; readonly heading: string; readonly to: string },
): Animation {
  const timing: KeyframeAnimationOptions = { duration: DAZED_MS, fill: "forwards" };
  const easing = "ease-in-out";
  body.animate(
    [
      { transform: posed(0), easing },
      { transform: posed(-8), offset: 0.13, easing },
      { transform: posed(7), offset: 0.27, easing },
      { transform: posed(0, 1.08, 0.9), offset: LEAPS_AT, easing: "ease-out" },
      { transform: posed(0, 0.95, 1.07), offset: 0.53, easing },
      { transform: posed(0, 1.08, 0.9), offset: HOME_AT + 0.02, easing },
      { transform: posed(-7), offset: 0.76, easing },
      { transform: posed(4), offset: 0.88, easing },
      { transform: posed(0) },
    ],
    timing,
  );
  return cloud.animate(
    [
      { transform: way.from },
      { transform: way.heading, offset: SETTLES_MS / DAZED_MS },
      { transform: way.heading, offset: LEAPS_AT, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
      { transform: way.to, offset: HOME_AT },
      { transform: way.to },
    ],
    timing,
  );
}

/** What a cloud that sits in the bar does when the list hits that from below. */
export function hop(body: Element, eyes: Element | null, hitsAt: number): Animation {
  const timing = { duration: HOPS_MS, delay: hitsAt };
  eyes?.animate(
    [{ scale: "1" }, { scale: "1.4", offset: 0.15 }, { scale: "1.3", offset: 0.7 }, { scale: "1" }],
    timing,
  );
  return body.animate(
    [
      { transform: "none", easing: "cubic-bezier(0.2, 0.7, 0.5, 1)" },
      {
        transform: "translateY(-26px) scale(0.95, 1.07)",
        offset: 0.3,
        easing: "cubic-bezier(0.5, 0, 0.8, 0.3)",
      },
      { transform: "scale(1.1, 0.88)", offset: 0.62, easing: "ease-out" },
      { transform: "scale(0.97, 1.04)", offset: 0.82, easing: "ease-in-out" },
      { transform: "none" },
    ],
    timing,
  );
}
