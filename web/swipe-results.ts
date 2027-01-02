import { useEffect } from "react";
import type { RefObject } from "react";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { SWIPED } from "./keyboard.ts";

// agent-default (not a user rule): 2026-12-30 — how long before it lets go a finger's speed is taken from.
const LAST_MS = 80;
/** How much of its speed a list keeps each millisecond on iOS, `UIScrollView.DecelerationRate.normal`. */
const KEPT = 0.998;
// agent-default (not a user rule): 2026-12-30 — the speed, in pixels each millisecond, at which it stands.
const STANDS = 0.02;

const hasKeyboard = () =>
  isIPhoneOrIPad && document.documentElement.style.getPropertyValue("--page-height") !== "";

function scrollerOf(list: HTMLElement): HTMLElement | undefined {
  const viewport = list.closest<HTMLElement>(
    ".palette-results, [class*='resultsViewport'], [class*='viewport']",
  );
  if (viewport !== null) {
    return viewport;
  }
  for (let up = list.parentElement; up !== null; up = up.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(up).overflowY)) {
      return up;
    }
  }
  return undefined;
}

function glide(scroller: HTMLElement, speed: number): () => void {
  const from = scroller.scrollTop;
  const began = performance.now();
  let frame = requestAnimationFrame(function move(now) {
    const kept = KEPT ** Math.max(0, now - began);
    scroller.scrollTop = from + (speed * (kept - 1)) / Math.log(KEPT);
    if (Math.abs(speed * kept) > STANDS) {
      frame = requestAnimationFrame(move);
    }
  });
  return () => cancelAnimationFrame(frame);
}

// With the keyboard over the page, iOS 27 scrolls the page instead of the results, so the finger scrolls them here,
// and the keyboard closes once it lifts, as in iOS's own searches.
export function useSwipedResults(list: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const scroller = list.current === null ? undefined : scrollerOf(list.current);
    if (scroller === undefined) {
      return undefined;
    }
    const ended = new AbortController();
    const { signal } = ended;
    let stop: (() => void) | undefined;
    let trail: Array<{ y: number; at: number }> = [];
    let isSwiping = false;
    let isOurs = false;
    scroller.addEventListener(
      "touchstart",
      ({ touches, timeStamp }) => {
        stop?.();
        isSwiping = false;
        isOurs = hasKeyboard();
        trail = [...touches].map(({ clientY }) => ({ y: clientY, at: timeStamp }));
      },
      { passive: true, signal },
    );
    scroller.addEventListener(
      "touchmove",
      (event) => {
        const y = event.touches[0]?.clientY;
        const last = trail.at(-1);
        if (event.touches.length !== 1 || y === undefined || last === undefined) {
          return;
        }
        isSwiping ||= Math.abs(y - last.y) > SWIPED;
        if (!isSwiping) {
          return;
        }
        if (isOurs && event.cancelable) {
          event.preventDefault();
          scroller.scrollTop += last.y - y;
        }
        trail.push({ y, at: event.timeStamp });
      },
      { passive: false, signal },
    );
    scroller.addEventListener(
      "touchend",
      ({ timeStamp }) => {
        if (!isSwiping) {
          trail = [];
          isOurs = false;
          return;
        }
        isSwiping = false;
        document.querySelector<HTMLElement>(".palette input:focus")?.blur();
        const last = trail.at(-1);
        const first = trail.find(({ at }) => timeStamp - at <= LAST_MS);
        if (isOurs && first !== undefined && last !== undefined && last.at > first.at) {
          stop = glide(scroller, (first.y - last.y) / (last.at - first.at));
        }
        trail = [];
        isOurs = false;
      },
      { passive: true, signal },
    );
    scroller.addEventListener(
      "touchcancel",
      () => {
        isSwiping = false;
        isOurs = false;
        trail = [];
      },
      { passive: true, signal },
    );
    return () => {
      ended.abort();
      stop?.();
    };
  }, [list]);
}
