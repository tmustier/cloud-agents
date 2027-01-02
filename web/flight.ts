import { useLayoutEffect } from "react";
import type { RefObject } from "react";
import { prefersReducedMotion } from "./held.tsx";

type Spot = { x: number; y: number; width: number };

let left: { spot: Spot; at: number } | undefined;
// agent-default (not a user rule): 2026-12-29 — how long after it left one screen it still flies to its place on another.
const APART_MS = 400;
const FLIGHT = { duration: 480, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" };
// agent-default (not a user rule): 2027-01-02 — no swing past its place: in the bar that would be past the edge of the screen. The switch's mark goes the same way in the same time (`--crossing` in places.css).
const CROSSES = { duration: 380, easing: "cubic-bezier(0.3, 0.35, 0.1, 1)" };
export const CROSSING_FLIGHT = "crossing";
const TUCK: Array<Keyframe> = ["1 1", "0.86 1.1", "1.06 0.96", "1 1"].map((scale) => ({
  scale,
  transformOrigin: "50% 82%",
}));
const TUCK_MS = 260;

const flights = new WeakMap<HTMLElement, { flight: Animation; begun: () => void }>();

export function spotOf(element: Element): Spot {
  const box = element.getBoundingClientRect();
  const screen = element.closest(".list, .place")?.getBoundingClientRect();
  return { x: box.left - (screen?.left ?? 0), y: box.top - (screen?.top ?? 0), width: box.width };
}

const isSame = (from: Spot, to: Spot): boolean =>
  Math.abs(from.x - to.x) < 1 && Math.abs(from.y - to.y) < 1 && Math.abs(from.width - to.width) < 1;

/** Ends a flight that is on its way, and says where it had come to. */
function catchFlight(element: HTMLElement): Spot | undefined {
  const last = flights.get(element);
  if (last === undefined) {
    return undefined;
  }
  const spot = last.flight.playState === "idle" ? undefined : spotOf(element);
  last.begun();
  last.flight.cancel();
  flights.delete(element);
  return spot;
}

function play(
  element: HTMLElement,
  ends: (rest: Spot) => { from: Spot; to: Spot },
  options: KeyframeAnimationOptions,
): void {
  const rest = spotOf(element);
  const { from, to } = ends(rest);
  if (
    prefersReducedMotion() ||
    from.width === 0 ||
    to.width === 0 ||
    rest.width === 0 ||
    isSame(from, to)
  ) {
    return;
  }
  const at = (spot: Spot) => ({
    translate: `${spot.x - rest.x}px ${spot.y - rest.y}px`,
    scale: String(spot.width / rest.width),
  });
  const zIndex = element.dataset["cloudHome"] === "" ? 2 : "auto";
  const passing = { transformOrigin: "0 0", zIndex, pointerEvents: "none" };
  const flight = element.animate(
    [
      { ...at(from), ...passing },
      { ...at(to), ...passing },
    ],
    options,
  );
  // Safari can paint once before an animation begins, which would show the cloud where it is to land.
  Object.assign(element.style, { ...at(from), transformOrigin: "0 0" });
  const begun = () => {
    for (const name of ["translate", "scale", "transform-origin"]) {
      element.style.removeProperty(name);
    }
  };
  flights.set(element, { flight, begun });
  flight.ready.then(
    () =>
      requestAnimationFrame(() => {
        if (flights.get(element)?.flight === flight) {
          begun();
        }
      }),
    () => undefined,
  );
}

export function fly(element: HTMLElement, from: Spot): void {
  catchFlight(element);
  play(element, (rest) => ({ from, to: rest }), FLIGHT);
}

/** The bar's cloud, whose button would cut off one that flies: that of Focus flies for it, both ways. */
const barCloud = () => document.querySelector<HTMLElement>("main > .list [data-cloud-home]");

const crossingTo = () => document.querySelector("main")?.dataset["crossing"];

export function settleIn(home: HTMLElement): void {
  if (!prefersReducedMotion()) {
    home.animate(TUCK, { duration: TUCK_MS, easing: "ease-out" });
  }
}

export function useFlight(ref: RefObject<HTMLElement | null>, isShown: boolean): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return undefined;
    }
    const isOfBar = element.closest("[data-menu-button]") !== null;
    const bar = barCloud();
    const to = isOfBar ? undefined : crossingTo();
    if (!isShown) {
      if (to === "threads" && bar !== null) {
        const from = catchFlight(element);
        play(element, (rest) => ({ from: from ?? rest, to: spotOf(bar) }), {
          ...CROSSES,
          id: CROSSING_FLIGHT,
          fill: "forwards",
        });
      }
      return undefined;
    }
    const menuCloud = document.querySelector("main[data-cloud-out] > .menu-cloud");
    if (to === "focus" && bar !== null) {
      const from = catchFlight(element) ?? spotOf(bar);
      play(element, (rest) => ({ from, to: rest }), { ...CROSSES, id: CROSSING_FLIGHT });
    } else if (menuCloud !== null) {
      if (!element.hasAttribute("data-cloud-home")) {
        fly(element, spotOf(menuCloud));
      }
    } else if (!isOfBar && left !== undefined && performance.now() - left.at < APART_MS) {
      fly(element, left.spot);
    }
    left = undefined;
    return () => {
      left = { spot: spotOf(element), at: performance.now() };
    };
  }, [ref, isShown]);
}
