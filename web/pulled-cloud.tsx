import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Cloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";

// agent-default (not a user rule): 2026-12-29 — how far the list is pulled down before the cloud of the bar is over its middle.
const DOWN_PX = 76;
// agent-default (not a user rule): 2026-12-30 — how far the list is pulled down before the cloud reaches for its edge, and before it has hold of it.
const REACHES_PX = 54;
const HOLDS_PX = 84;
// agent-default (not a user rule): 2026-12-30 — how much the cloud still grows and is dragged along, of what the list is pulled once it is held: its arms take the rest.
const SWELLS = 0.1;
const DRAGGED = 0.3;
/** Where the letters of the first heading start, under the edge of the list. */
const LETTERS_PX = 16;

// agent-default (not a user rule): 2026-12-30 — how long a heave takes, and how far it gets the list and the cloud up.
const HEAVE_MS = 1150;
const LIST_PX = 7;
const CLOUD_PX = 11;
const SETTLES_MS = 160;
/** A heave: when, and how much of the way up. It sags, pulls, trembles at the top and slips back. */
const HEAVE = [
  [0, 0],
  [0.16, -0.35],
  [0.36, 1],
  [0.43, 0.8],
  [0.5, 1],
  [0.57, 0.8],
  [0.64, 0.95],
  [0.84, 0],
  [1, 0],
] as const;

const smooth = (way: number) => {
  const part = Math.min(1, Math.max(0, way));
  return part * part * (3 - 2 * part);
};

/** How large the cloud is over a list that is pulled down this far: whole at any size, with air around it. */
function sizeAt(pulled: number): number {
  const fits = Math.max(0, (pulled - 12) / 63);
  return fits < 1 ? fits : 1 + Math.min(1.5, fits - 1) * SWELLS;
}

/** Where the middle of the cloud is: that of the gap, until it has hold of the list and pulls the other way. */
function middleAt(pulled: number): number {
  const free = Math.min(pulled, HOLDS_PX);
  return (free + LETTERS_PX) / 2 + (pulled - free) * DRAGGED;
}

/** Has the cloud over the list start from that of the bar, where there is one. */
function leaveBar(
  cloud: HTMLElement,
  place: HTMLElement,
  put: (name: string, value: string) => void,
): void {
  const home = cloud.closest(".list")?.querySelector("[data-cloud-home]")?.getBoundingClientRect();
  if (home === undefined || home.width === 0) {
    cloud.removeAttribute("data-from-bar");
    put("--bar-x", "0px");
    return;
  }
  const gap = place.getBoundingClientRect();
  cloud.dataset["fromBar"] = "";
  put("--bar-x", `${home.left + home.width / 2 - gap.left - gap.width / 2}px`);
  put("--bar-y", `${home.top + home.height / 2 - gap.top}px`);
  put("--bar-size", String(home.width / cloud.offsetWidth));
}

const heaving = (at: (up: number) => string): Array<Keyframe> =>
  HEAVE.map(([offset, up]) => ({ offset, transform: at(up), easing: "ease-in-out" }));

/** Heaves at the list, which gives way a little and slips back, until what it returns is called. */
function heave(list: HTMLElement, place: HTMLElement): () => void {
  const byHand = heaving((up) => `translateY(${-LIST_PX * up}px)`);
  const byBody = heaving(
    (up) => `translateY(${-CLOUD_PX * up}px) scale(${1 - 0.05 * up}, ${1 + 0.08 * up})`,
  );
  const timing = { duration: HEAVE_MS, iterations: Infinity };
  const move = (element: HTMLElement, frames: Array<Keyframe>) => ({
    element,
    motion: element.animate(frames, timing),
  });
  const moved = [
    move(list, byHand),
    ...[...place.querySelectorAll<HTMLElement>(":scope > div > span")].map((one) =>
      move(one, byBody),
    ),
  ];
  const drops = [...place.querySelectorAll<HTMLElement>(":scope > div > i")].map((drop, index) => {
    const side = index === 0 ? -1 : 1;
    return drop.animate(
      [
        { offset: 0, opacity: 0, transform: "none" },
        { offset: 0.3, opacity: 0, transform: "none", easing: "ease-out" },
        { offset: 0.36, opacity: 1 },
        { offset: 0.6, opacity: 1, transform: `translate(${side * 15}px, -11px)` },
        { offset: 0.8, opacity: 0, transform: `translate(${side * 21}px, 6px)` },
        { offset: 1, opacity: 0, transform: `translate(${side * 21}px, 6px)` },
      ],
      timing,
    );
  });
  return () => {
    for (const { element, motion } of moved) {
      const { transform } = getComputedStyle(element);
      motion.cancel();
      element.animate(
        { transform: [transform, "none"] },
        { duration: SETTLES_MS, easing: "ease-out" },
      );
    }
    for (const drop of drops) {
      drop.cancel();
    }
  };
}

/**
 * The cloud in the gap over a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. On a phone
 * it is that of the bar. It comes down, gets hold of the edge of the list and heaves at it for as long as a finger keeps
 * the list down; let go, the list goes up with it, and the cloud back to the bar.
 */
export function PulledCloud({
  scroller,
  mood: atRest,
}: {
  scroller: RefObject<HTMLElement | null>;
  mood: Mood;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isStill = useReducedMotion();
  const [face, setFace] = useState<"strains" | "glad">();
  useEffect(() => {
    const list = scroller.current;
    const place = ref.current;
    const cloud = place?.querySelector<HTMLElement>(":scope > div");
    const edge = list?.querySelector<HTMLElement>(":scope > .hold");
    if (list === null || !place || !cloud || !edge) {
      return undefined;
    }
    const put = (name: string, value: string) => {
      place.style.setProperty(name, value);
      edge.style.setProperty(name, value);
    };
    let pulled = 0;
    // A mouse or a trackpad doesn't say when it lets go.
    let isHeld = true;
    let rest: (() => void) | undefined;
    const strain = () => {
      const strains = isHeld && pulled >= HOLDS_PX;
      if (strains) {
        setFace("strains");
        rest ??= isStill ? () => {} : heave(list, place);
      } else if (rest !== undefined) {
        rest();
        rest = undefined;
        setFace(isHeld ? undefined : "glad");
      }
    };
    const follow = () => {
      const was = pulled;
      pulled = Math.max(0, -list.scrollTop);
      if (pulled === was) {
        return;
      }
      if (was === 0) {
        leaveBar(cloud, place, put);
      }
      place.closest(".list")?.toggleAttribute("data-pulled", pulled > 0);
      const middle = middleAt(pulled);
      put("--pulled", `${pulled}px`);
      put("--middle", `${middle}px`);
      put("--reach", `${Math.max(0, pulled - middle)}px`);
      put("--down", String(smooth(pulled / DOWN_PX)));
      put("--grip", String(smooth((pulled - REACHES_PX) / (HOLDS_PX - REACHES_PX))));
      put("--size", String(sizeAt(pulled)));
      strain();
      if (pulled === 0) {
        put("--look-x", "0");
        setFace(undefined);
      }
    };
    const touch = ({ touches }: TouchEvent) => {
      isHeld = touches.length > 0;
      strain();
    };
    const lookAt = ({ touches: [finger] }: TouchEvent) => {
      if (pulled > 0 && finger !== undefined) {
        const { left, width } = list.getBoundingClientRect();
        const x = ((finger.clientX - left) / width) * 2 - 1;
        put("--look-x", String(x));
      }
    };
    list.addEventListener("scroll", follow, { passive: true });
    list.addEventListener("touchstart", touch, { passive: true });
    list.addEventListener("touchend", touch, { passive: true });
    list.addEventListener("touchcancel", touch, { passive: true });
    list.addEventListener("touchmove", lookAt, { passive: true });
    return () => {
      list.removeEventListener("scroll", follow);
      list.removeEventListener("touchstart", touch);
      list.removeEventListener("touchend", touch);
      list.removeEventListener("touchcancel", touch);
      list.removeEventListener("touchmove", lookAt);
      rest?.();
    };
  }, [scroller, isStill]);
  return (
    <div ref={ref} className="pulled" aria-hidden="true">
      <div>
        <span>
          <Cloud mood={face ?? atRest} />
        </span>
        <i />
        <i />
      </div>
    </div>
  );
}

/** What the cloud holds the list by. It is in the list, as iOS moves that before the page hears of it. */
export function PulledEdge() {
  return (
    <span className="hold" aria-hidden="true">
      <svg viewBox="0 0 320 24">
        <path d="M0 21C80 21 122 20 143 5Q160 -3 177 5C198 20 240 21 320 21" />
      </svg>
      <i />
      <i />
    </span>
  );
}
