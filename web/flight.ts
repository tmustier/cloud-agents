import { useLayoutEffect } from "react";
import type { RefObject } from "react";
import { prefersReducedMotion } from "./held.tsx";

type Spot = { x: number; y: number; width: number };

/** Where the cloud was when it left a screen, until it is on the next one. */
let left: { spot: Spot; at: number } | undefined;
// agent-default (not a user rule): 2026-12-29 — how long after it left one screen it still flies to its place on another.
const APART_MS = 400;
const FLIGHT = { duration: 480, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" };

/** Where an element is on its own screen, which the menu may have pushed aside. */
export function spotOf(element: Element): Spot {
  const box = element.getBoundingClientRect();
  const screen = element.closest(".list, .place")?.getBoundingClientRect();
  return { x: box.left - (screen?.left ?? 0), y: box.top - (screen?.top ?? 0), width: box.width };
}

/** Lets an element fly from where it was to where it is. */
export function fly(element: HTMLElement, from: Spot): void {
  const to = spotOf(element);
  if (prefersReducedMotion() || from.width === 0 || to.width === 0) {
    return;
  }
  const by = `${from.x - to.x}px ${from.y - to.y}px`;
  element.animate(
    [
      { translate: by, scale: from.width / to.width, transformOrigin: "0 0" },
      { translate: "0 0", scale: 1, transformOrigin: "0 0" },
    ],
    FLIGHT,
  );
}

/** Has the cloud in `ref` fly here from the screen before, and be where the next one takes it from. */
export function useFlight(ref: RefObject<HTMLElement | null>, isShown: boolean): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || !isShown) {
      return undefined;
    }
    if (left !== undefined && performance.now() - left.at < APART_MS) {
      fly(element, left.spot);
    }
    left = undefined;
    return () => {
      left = { spot: spotOf(element), at: performance.now() };
    };
  }, [ref, isShown]);
}
