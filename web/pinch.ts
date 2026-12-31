import { useEffect, useLayoutEffect, useRef, useState } from "react";

// agent-default (not a user rule): 2026-12-30 — how much larger than the screen a page gets.
const MOST = 6;

type Point = { x: number; y: number };
/** What stays under the fingers: a point of the content, in parts of its size, and where on the screen it is to be. */
type Anchor = { across: number; down: number; at: Point };

/** Explicit gesture phase for `usePinch`. */
export type PinchPhase = "idle" | "pinching";

type PinchState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "pinching";
      readonly spread: number;
      readonly across: number;
      readonly down: number;
      readonly at: Point;
      last: { by: number; at: Point } | undefined;
    };

const middleOf = ([one, other]: TouchList): Point | undefined =>
  one === undefined || other === undefined
    ? undefined
    : { x: (one.clientX + other.clientX) / 2, y: (one.clientY + other.clientY) / 2 };
const spreadOf = ([one, other]: TouchList): number =>
  one === undefined || other === undefined
    ? 0
    : Math.hypot(one.clientX - other.clientX, one.clientY - other.clientY);
const within = (zoom: number): number => Math.min(Math.max(zoom, 1), MOST);

/**
 * How much larger two fingers, or a trackpad, have made `element` in `view`, from 1. It is as large as that with the next draw:
 * meanwhile it is only stretched, which a phone does at once.
 */
export function usePinch(view: HTMLElement | null, element: HTMLElement | null): number {
  const [zoom, setZoom] = useState(1);
  const now = useRef(zoom);
  const anchor = useRef<Anchor>(undefined);

  useLayoutEffect(() => {
    now.current = zoom;
    if (element === null || view === null || anchor.current === undefined) {
      return;
    }
    const { across, down, at } = anchor.current;
    anchor.current = undefined;
    element.style.removeProperty("transform");
    element.style.removeProperty("will-change");
    const { left, top, width, height } = element.getBoundingClientRect();
    view.scrollBy(left + across * width - at.x, top + down * height - at.y);
  }, [zoom, view, element]);

  useEffect(() => {
    if (view === null || element === null) {
      return undefined;
    }
    const ended = new AbortController();
    let state: PinchState = { phase: "idle" };
    const anchorAt = (at: Point): Anchor => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return {
        across: width === 0 ? 0.5 : (at.x - left) / width,
        down: height === 0 ? 0.5 : (at.y - top) / height,
        at,
      };
    };
    const clearStyles = () => {
      view.style.removeProperty("overflow");
      element.style.removeProperty("transform");
      element.style.removeProperty("will-change");
      element.style.removeProperty("transform-origin");
    };
    const settle = (next: number, to: Anchor) => {
      if (next === now.current) {
        element.style.removeProperty("transform");
        element.style.removeProperty("will-change");
      } else {
        anchor.current = to;
        setZoom(next);
      }
    };
    const start = (event: TouchEvent) => {
      const at = middleOf(event.touches);
      if (event.touches.length !== 2 || at === undefined) {
        return;
      }
      event.preventDefault();
      const origin = anchorAt(at);
      state = { phase: "pinching", spread: spreadOf(event.touches), ...origin, last: undefined };
      // Without this, Safari draws all of `element` anew for each step.
      element.style.willChange = "transform";
      // The first finger may have begun to scroll, which a second one can't call off.
      view.style.overflow = "hidden";
      element.style.transformOrigin = `${origin.across * 100}% ${origin.down * 100}%`;
    };
    const move = (event: TouchEvent) => {
      const at = middleOf(event.touches);
      if (state.phase !== "pinching" || at === undefined || state.spread === 0) {
        return;
      }
      event.preventDefault();
      const by = within((now.current * spreadOf(event.touches)) / state.spread) / now.current;
      state.last = { by, at };
      element.style.transform = `translate(${at.x - state.at.x}px, ${at.y - state.at.y}px) scale(${by})`;
    };
    const end = () => {
      if (state.phase !== "pinching") {
        return;
      }
      const finished = state;
      state = { phase: "idle" };
      view.style.removeProperty("overflow");
      settle(now.current * (finished.last?.by ?? 1), {
        across: finished.across,
        down: finished.down,
        at: finished.last?.at ?? finished.at,
      });
    };
    const wheel = (event: WheelEvent) => {
      // A trackpad's pinch comes as a turn of the wheel with Ctrl held.
      if (event.ctrlKey) {
        event.preventDefault();
        const next = within(now.current * Math.exp(-event.deltaY / 100));
        settle(next, anchorAt({ x: event.clientX, y: event.clientY }));
      }
    };
    const active = { passive: false, signal: ended.signal };
    view.addEventListener("touchstart", start, active);
    view.addEventListener("touchmove", move, active);
    view.addEventListener("touchend", end, { signal: ended.signal });
    view.addEventListener("touchcancel", end, { signal: ended.signal });
    view.addEventListener("wheel", wheel, active);
    return () => {
      ended.abort();
      if (state.phase === "pinching") {
        state = { phase: "idle" };
        clearStyles();
      } else {
        view.style.removeProperty("overflow");
        element.style.removeProperty("transform");
        element.style.removeProperty("will-change");
      }
      anchor.current = undefined;
    };
  }, [view, element]);
  return zoom;
}
