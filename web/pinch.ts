import { useEffect, useLayoutEffect, useRef, useState } from "react";

// agent-default (not a user rule): 2026-12-30 — how much larger than the screen a page gets.
const MOST = 6;

type Point = { x: number; y: number };
/** What stays under the fingers: a point of the content, in parts of its size, and where on the screen it is to be. */
type Anchor = { across: number; down: number; at: Point };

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
    let from: { spread: number; across: number; down: number; at: Point } | undefined;
    let last: { by: number; at: Point } | undefined;
    const anchorAt = (at: Point): Anchor => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { across: (at.x - left) / width, down: (at.y - top) / height, at };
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
      from = { spread: spreadOf(event.touches), ...anchorAt(at) };
      last = undefined;
      // Without this, Safari draws all of `element` anew for each step.
      element.style.willChange = "transform";
      // The first finger may have begun to scroll, which a second one can't call off.
      view.style.overflow = "hidden";
      element.style.transformOrigin = `${from.across * 100}% ${from.down * 100}%`;
    };
    const move = (event: TouchEvent) => {
      const at = middleOf(event.touches);
      if (from === undefined || at === undefined || from.spread === 0) {
        return;
      }
      event.preventDefault();
      const by = within((now.current * spreadOf(event.touches)) / from.spread) / now.current;
      last = { by, at };
      element.style.transform = `translate(${at.x - from.at.x}px, ${at.y - from.at.y}px) scale(${by})`;
    };
    const end = () => {
      if (from !== undefined) {
        view.style.removeProperty("overflow");
        settle(now.current * (last?.by ?? 1), { ...from, at: last?.at ?? from.at });
      }
      from = undefined;
      last = undefined;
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
    return () => ended.abort();
  }, [view, element]);
  return zoom;
}
