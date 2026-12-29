import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { useReducedMotion } from "./hooks.ts";

type Mood = "open" | "glad" | "asleep";

const LIDS: Record<Exclude<Mood, "open">, string> = {
  glad: "M34.5 51q5.5-10 11 0M54.5 51q5.5-10 11 0",
  asleep: "M34.5 47q5.5 7 11 0M54.5 47q5.5 7 11 0",
};

const HEART = { cx: 50, cy: 51, r: 21 };
const PUFFS = [
  { cx: 57, cy: 33, r: 14 },
  { cx: 73, cy: 46, r: 13 },
  { cx: 66, cy: 63, r: 13 },
  { cx: 43, cy: 66, r: 13 },
  { cx: 28, cy: 53, r: 13 },
  { cx: 37, cy: 36, r: 13.5 },
];

/** The cloud as small as a letter, for what is at work: it bobs, and looks about. */
export function BusyCloud() {
  return (
    <svg className="busy" viewBox="15 19 71 60" aria-hidden="true">
      <circle {...HEART} />
      {PUFFS.map((puff) => (
        <circle key={puff.cx} {...puff} />
      ))}
      <g>
        <circle cx="40" cy="50" r="6" />
        <circle cx="61" cy="50" r="6" />
      </g>
    </svg>
  );
}

export function Loading({ what }: { what?: string }) {
  return (
    <p className="quiet loading">
      <BusyCloud />
      {what === undefined ? "Loading…" : `Loading ${what}…`}
    </p>
  );
}

/** The cloud of the app's icon, which `public/icon.svg`, `icon.png` and `index.html` draw the same. */
function Cloud({ mood }: { mood: Mood }) {
  return (
    <svg viewBox="15 19 71 60" aria-hidden="true">
      <g fill="var(--cloud)">
        <circle {...HEART} />
        {PUFFS.map((puff) => (
          <circle key={puff.cx} {...puff} />
        ))}
      </g>
      <g className="look">
        {mood === "open" ? (
          <g className="blink" fill="var(--cloud-eyes)">
            <circle cx="40" cy="48" r="5" />
            <circle cx="60" cy="48" r="5" />
          </g>
        ) : (
          <path
            d={LIDS[mood]}
            fill="none"
            stroke="var(--cloud-eyes)"
            strokeWidth="4.8"
            strokeLinecap="round"
          />
        )}
      </g>
    </svg>
  );
}

/** Where the text cursor is, when it is somewhere on screen. */
function caret(): { x: number; y: number } | undefined {
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount === 0) {
    return undefined;
  }
  const { left, top, height } = selection.getRangeAt(0).getBoundingClientRect();
  if (height > 0) {
    return { x: left, y: top };
  }
  // Browsers give no place for a cursor on an empty line: it is at the start of one.
  const box = document.activeElement?.closest("[contenteditable]")?.getBoundingClientRect();
  return box && { x: box.left, y: box.bottom };
}

// agent-default (not a user rule): 2026-12-29 — how much of the way to what it looks at the cloud goes along the card.
const FOLLOWS = 0.25;

// agent-default (not a user rule): 2026-12-29 — how long the card takes to rise when the message box grows, and how high that throws the cloud: a share of the way, and at most what the card hides of it.
const RISE_MS = 280;
const THROW_MS = 560;
const THROWN = 0.7;
const THROWN_PX = 24;

/** Moves an element up or down from where it is now, also in the middle of such a move. */
function slide(
  element: Element,
  from: number,
  frames: ReadonlyArray<Keyframe>,
  duration: number,
): void {
  const now = new DOMMatrix(getComputedStyle(element).transform).m42;
  for (const running of element.getAnimations()) {
    if (running.id === "slide") {
      running.cancel();
    }
  }
  element.animate(
    [
      { transform: `translateY(${now + from}px)`, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
      ...frames,
    ],
    { id: "slide", duration },
  );
}

/** Lets the card before the cloud glide when lines come to the message box or go, and throw the cloud a little. */
function useThrow(cloud: RefObject<HTMLElement | null>): void {
  const isStill = useReducedMotion();
  useEffect(() => {
    const place = cloud.current?.parentElement;
    const card = place?.querySelector<HTMLElement>(".setup");
    const room = place?.closest(".start");
    const box = room?.parentElement?.querySelector(".box");
    if (isStill || !place || !card || !room || !box) {
      return undefined;
    }
    const topOfCard = () => place.offsetTop + card.offsetTop;
    let top = topOfCard();
    let size = box.clientHeight;
    const follow = () => {
      const now = topOfCard();
      const moved = top - now;
      const isByBox = size !== box.clientHeight;
      top = now;
      size = box.clientHeight;
      const drawn = cloud.current?.firstElementChild;
      if (!isByBox || moved === 0 || !drawn) {
        return;
      }
      if (place.offsetHeight < room.clientHeight) {
        // A card drawn lower counts as something to scroll to, which would flash a scrollbar.
        room.animate({ overflow: ["hidden", "hidden"] }, RISE_MS);
      }
      slide(place, moved, [{ transform: "none" }], RISE_MS);
      const thrown = Math.min(THROWN_PX, Math.abs(moved) * THROWN);
      slide(
        drawn,
        0,
        [
          { offset: 0.4, transform: `translateY(${-thrown}px)`, easing: "ease-in" },
          { offset: 0.75, transform: "translateY(3px)", easing: "ease-out" },
          { transform: "none" },
        ],
        THROW_MS,
      );
    };
    const resized = new ResizeObserver(follow);
    resized.observe(room);
    resized.observe(box);
    return () => resized.disconnect();
  }, [cloud, isStill]);
}

/**
 * The cloud, looking over the edge of the card it stands before. It leans, moves and looks towards what is typed and
 * the mouse; with `isOff`, it hops up, glad.
 */
export function PeekingCloud({ isOff }: { isOff: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useThrow(ref);
  useEffect(() => {
    const lookAt = (at: { x: number; y: number } | undefined) => {
      const cloud = ref.current;
      const card = cloud?.parentElement?.getBoundingClientRect();
      if (cloud === null || card === undefined || at === undefined) {
        return;
      }
      const { left, top, width, height } = cloud.getBoundingClientRect();
      const middle = left + width / 2;
      const x = Math.min(card.right, Math.max(card.left, at.x)) - middle;
      const y = at.y - (top + height / 2);
      const room = x < 0 ? middle - card.left : card.right - middle;
      cloud.style.setProperty("--look-x", String(x / room));
      cloud.style.setProperty("--look-y", String(y / (Math.hypot(at.x - middle, y) || 1)));
      cloud.style.setProperty("--moved", `${x * FOLLOWS}px`);
    };
    const atCaret = () => lookAt(caret());
    const atMouse = ({ pointerType, clientX, clientY }: PointerEvent) => {
      if (pointerType === "mouse") {
        lookAt({ x: clientX, y: clientY });
      }
    };
    document.addEventListener("selectionchange", atCaret);
    window.addEventListener("pointermove", atMouse, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", atCaret);
      window.removeEventListener("pointermove", atMouse);
    };
  }, []);
  return (
    <div ref={ref} className="peeking" data-off={isOff ? "" : undefined} aria-hidden="true">
      <Cloud mood={isOff ? "glad" : "open"} />
    </div>
  );
}

// agent-default (not a user rule): 2026-12-29 — how long the cloud is glad that an agent woke it.
const GLAD_MS = 1200;
// agent-default (not a user rule): 2026-12-29 — how long it shows that nothing needs its owner any more; `sunny` in page.css lasts as long.
const SUNNY_MS = 2800;
// agent-default (not a user rule): 2026-12-29 — how far the list is pulled down before the cloud behind it is glad.
const PULLED_PX = 84;

/** The cloud at the end of the list: asleep while no agent works. */
export function NappingCloud({ isAsleep }: { isAsleep: boolean }) {
  const [wasAsleep, setWasAsleep] = useState(isAsleep);
  const [justWoke, setJustWoke] = useState(false);
  if (wasAsleep !== isAsleep) {
    setWasAsleep(isAsleep);
    setJustWoke(!isAsleep);
  }
  useEffect(() => {
    if (!justWoke) {
      return undefined;
    }
    const timer = setTimeout(() => setJustWoke(false), GLAD_MS);
    return () => clearTimeout(timer);
  }, [justWoke]);
  const mood = isAsleep ? "asleep" : justWoke ? "glad" : "open";
  return (
    <div className="napping" data-mood={mood} aria-hidden="true">
      <Cloud mood={mood} />
      {isAsleep && (
        <>
          <span>z</span>
          <span>z</span>
        </>
      )}
    </div>
  );
}

/** Whether to show that nothing needs its owner any more: from when `asking` falls to none, once the list `isInSight`. */
export function useAllClear(asking: number | undefined, isInSight: boolean): boolean {
  const [was, setWas] = useState(asking);
  const [isClear, setClear] = useState(false);
  if (was !== asking) {
    setWas(asking);
    setClear(asking === 0 && was !== undefined);
  }
  const shows = isClear && isInSight;
  useEffect(() => {
    if (!shows) {
      return undefined;
    }
    const timer = setTimeout(() => setClear(false), SUNNY_MS);
    return () => clearTimeout(timer);
  }, [shows]);
  return shows;
}

/** The cloud that comes up from the foot of the list for a moment, glad. */
export function SunnyCloud() {
  return (
    <div className="sunny" aria-hidden="true">
      <Cloud mood="glad" />
    </div>
  );
}

/** The cloud behind the top of a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. */
export function PulledCloud({ scroller }: { scroller: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [isGlad, setGlad] = useState(false);
  useEffect(() => {
    const list = scroller.current;
    if (list === null) {
      return undefined;
    }
    const follow = () => {
      const pulled = Math.max(0, -list.scrollTop);
      ref.current?.style.setProperty("block-size", `${pulled}px`);
      setGlad(pulled >= PULLED_PX);
    };
    list.addEventListener("scroll", follow, { passive: true });
    return () => list.removeEventListener("scroll", follow);
  }, [scroller]);
  return (
    <div className="pulled" aria-hidden="true">
      <div ref={ref}>
        <Cloud mood={isGlad ? "glad" : "open"} />
      </div>
    </div>
  );
}

/** Lets the cloud that stood in for the app while it loaded float off, once `isReady`. */
export function useOpening(isReady: boolean): void {
  useEffect(() => {
    const opening = document.querySelector<HTMLElement>("#opening");
    if (!isReady || opening === null) {
      return;
    }
    opening.dataset["off"] = "";
    void Promise.allSettled(
      opening
        .getAnimations({ subtree: true })
        .flatMap((one) =>
          one.effect?.getComputedTiming().iterations === Infinity ? [] : [one.finished],
        ),
    ).then(() => opening.remove());
  }, [isReady]);
}
