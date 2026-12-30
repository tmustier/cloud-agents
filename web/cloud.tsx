import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { ticks } from "./haptics.ts";
import { useReducedMotion } from "./hooks.ts";

export type Mood = "open" | "glad" | "asleep" | "squish";

const LIDS: Record<Exclude<Mood, "open">, string> = {
  glad: "M34.5 51q5.5-10 11 0M54.5 51q5.5-10 11 0",
  asleep: "M34.5 47q5.5 7 11 0M54.5 47q5.5 7 11 0",
  squish: "M32 43l9 5.5l-9 5.5M68 43l-9 5.5l9 5.5",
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

function Fluff() {
  return (
    <g fill="var(--cloud)">
      <circle {...HEART} />
      {PUFFS.map((puff) => (
        <circle key={puff.cx} {...puff} />
      ))}
    </g>
  );
}

/** Eyes for a cloud as small as a letter: larger, to be seen at that size. */
function SmallEyes() {
  return (
    <g fill="var(--cloud-eyes)">
      <ellipse cx="39" cy="49" rx="7" ry="8.6" />
      <ellipse cx="61" cy="49" rx="7" ry="8.6" />
      <g fill="var(--cloud)">
        <circle cx="41.4" cy="45.8" r="2.7" />
        <circle cx="63.4" cy="45.8" r="2.7" />
      </g>
    </g>
  );
}

/** A layer of a cloud. WebKit can move the wrapper without redrawing the shapes inside. */
function Layer({ of, children }: { of?: string; children: ReactNode }) {
  return (
    <span className={of}>
      <svg viewBox="15 19 71 60">{children}</svg>
    </span>
  );
}

/** How a cloud at work looks: at its balls, happy to be played with, or after those it dropped. */
export type BusyFace = "busy" | "glad" | "startled";

/**
 * The cloud for an agent at work, as small as a letter or in the sky of Focus: it juggles, and its eyes follow the balls
 * over its head.
 */
export function BusyCloud({ face = "busy" }: { face?: BusyFace }) {
  return (
    <span className="small-cloud busy" data-face={face} aria-hidden="true">
      <Layer>
        <Fluff />
      </Layer>
      <Layer of={face === "glad" ? "eyes" : "eyes blink"}>
        {face === "glad" ? <path className="face" d={FACES.news} /> : <SmallEyes />}
        {face === "startled" && <circle cx="50" cy="63" r="4" fill="var(--cloud-eyes)" />}
      </Layer>
      <Paws />
      <span className="balls">
        <i />
        <i />
        <i />
      </span>
    </span>
  );
}

function Paws() {
  return (
    <span className="paws">
      <i />
      <i />
    </span>
  );
}

/** What an agent shows of itself when it isn't busy with its task: it waves for its owner, is down, has good news, squeezes itself smaller, holds its breath or sleeps. */
export type Pose = "asks" | "failed" | "news" | "compacting" | "retrying" | "waiting";

const FACES: Record<Exclude<Pose, "asks">, string> = {
  failed: "M34 43l10 11M44 43l-10 11M56 43l10 11M66 43l-10 11",
  news: "M32 52q7-12 14 0M54 52q7-12 14 0",
  compacting: "M31 43l9 6l-9 6M70 43l-9 6l9 6",
  retrying: "M33 49h12M55 49h12",
  waiting: "M32 47q7 9 14 0M54 47q7 9 14 0",
};
/** The edge of HEART and PUFFS together. */
const OUTLINE =
  "M45.3 25.3A14 14 0 0 1 71.0 33.2A13 13 0 0 1 78.0 58.0A13 13 0 0 1 55.3 70.3A13 13 0 0 1 30.0 65.8A13 13 0 0 1 24.3 40.5A13.5 13.5 0 0 1 45.3 25.3Z";

export function PosingCloud({ pose }: { pose: Pose }) {
  if (pose === "compacting") {
    return (
      <span className="small-cloud" data-pose={pose} aria-hidden="true">
        <Layer of="squeezed">
          <Fluff />
          <path className="face" d={FACES[pose]} />
        </Layer>
        <Paws />
      </span>
    );
  }
  return (
    <span className="small-cloud" data-pose={pose} aria-hidden="true">
      {pose === "asks" && (
        <Layer of="arm">
          <path d="M74 46L84 24" />
        </Layer>
      )}
      <Layer>
        {pose === "retrying" ? <path className="outline" d={OUTLINE} /> : <Fluff />}
        {pose !== "asks" && <path className="face" d={FACES[pose]} />}
      </Layer>
      {pose === "asks" && (
        <Layer of="eyes blink">
          <SmallEyes />
        </Layer>
      )}
    </span>
  );
}

export function Loading({
  what,
  says = what === undefined ? "Loading…" : `Loading ${what}…`,
}: {
  what?: string;
  says?: string;
}) {
  return (
    <p className="quiet loading">
      <span className="small-cloud" aria-hidden="true">
        <Layer>
          <Fluff />
        </Layer>
        <Layer of="eyes blink">
          <SmallEyes />
        </Layer>
      </span>
      {says}
    </p>
  );
}

/** The cloud of the app's icon. `public/icon.svg`, `icon.png` and `index.html` draw it glancing up to its side. */
export function Cloud({ mood, watches }: { mood: Mood; watches?: boolean }) {
  const face =
    mood === "open" ? (
      <g className={watches ? undefined : "blink"} fill="var(--cloud-eyes)">
        <ellipse cx="40" cy="48" rx="5.6" ry="6.8" />
        <ellipse cx="60" cy="48" rx="5.6" ry="6.8" />
        <g fill="var(--cloud)">
          <circle cx="41.8" cy="45.5" r="2" />
          <circle cx="61.8" cy="45.5" r="2" />
        </g>
      </g>
    ) : (
      <path
        d={LIDS[mood]}
        fill="none"
        stroke="var(--cloud-eyes)"
        strokeWidth="4.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  if (watches) {
    return (
      <>
        <Layer>
          <Fluff />
        </Layer>
        <Layer of={mood === "open" ? "look blink" : "look"}>{face}</Layer>
      </>
    );
  }
  return (
    <svg viewBox="15 19 71 60" aria-hidden="true">
      <Fluff />
      <g className="look">{face}</g>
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
// agent-default (not a user rule): 2026-12-29 — how far the list is pulled down before the cloud above it is glad, and how much it still grows once it has its full size.
const PULLED_PX = 84;
const SWELLS = 0.2;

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
      <div>
        <Cloud mood={mood} />
      </div>
      {isAsleep && (
        <>
          <span>z</span>
          <span>z</span>
        </>
      )}
    </div>
  );
}

/** The cloud to play with while something loads: it looks at what points at the page, and hops when it is poked. */
function PokedCloud() {
  const ref = useRef<HTMLButtonElement>(null);
  const [pokes, setPokes] = useState(0);
  const [isGlad, setGlad] = useState(false);
  useEffect(() => {
    if (pokes === 0) {
      return undefined;
    }
    const timer = setTimeout(() => setGlad(false), GLAD_MS);
    return () => clearTimeout(timer);
  }, [pokes]);
  useEffect(() => {
    const lookAt = ({ clientX, clientY }: PointerEvent) => {
      const cloud = ref.current;
      if (cloud === null) {
        return;
      }
      const { left, top, width, height } = cloud.getBoundingClientRect();
      const x = clientX - (left + width / 2);
      const y = clientY - (top + height / 2);
      const far = Math.max(width, Math.hypot(x, y));
      cloud.style.setProperty("--look-x", String(x / far));
      cloud.style.setProperty("--look-y", String(y / far));
    };
    window.addEventListener("pointerdown", lookAt, { passive: true });
    window.addEventListener("pointermove", lookAt, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", lookAt);
      window.removeEventListener("pointermove", lookAt);
    };
  }, []);
  useEffect(() => ticks(ref.current), []);
  return (
    <button
      ref={ref}
      type="button"
      className="poked"
      aria-hidden="true"
      tabIndex={-1}
      onClick={() => {
        setPokes((before) => before + 1);
        setGlad(true);
      }}
    >
      <span key={pokes} data-hop={pokes > 0 ? "" : undefined}>
        <Cloud mood={isGlad ? "glad" : "open"} />
      </span>
    </button>
  );
}

/** Stands in for a chat until it is read: whose it is and where it stands, as the list knows it, under the cloud. */
export function ChatCover({ name, line }: { name: string | undefined; line?: string | undefined }) {
  return (
    <div className="cover" role="status">
      <PokedCloud />
      {name !== undefined && <h2>{name}</h2>}
      {line !== undefined && <p>{line}</p>}
      <p className="quiet">Loading…</p>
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

// agent-default (not a user rule): 2026-12-29 — how far the list is pulled down before the cloud of the bar is in the middle of the gap.
const DOWN_PX = 76;

/** How much of its way from the bar into the gap the cloud has gone. */
function downAt(pulled: number): number {
  const way = Math.min(1, pulled / DOWN_PX);
  return way * way * (3 - 2 * way);
}

/** Has the cloud over the list start from that of the bar, where there is one. */
function leaveBar(cloud: HTMLElement): void {
  const home = cloud.closest(".list")?.querySelector("[data-cloud-home]")?.getBoundingClientRect();
  const gap = cloud.parentElement?.getBoundingClientRect();
  if (home === undefined || gap === undefined || home.width === 0) {
    cloud.removeAttribute("data-from-bar");
    return;
  }
  cloud.dataset["fromBar"] = "";
  cloud.style.setProperty("--bar-x", `${home.left + home.width / 2 - gap.left - gap.width / 2}px`);
  cloud.style.setProperty("--bar-y", `${home.top + home.height / 2 - gap.top}px`);
  cloud.style.setProperty("--bar-size", String(home.width / cloud.offsetWidth));
}

/** How large the cloud is in the gap over a list that is pulled down this far: whole at any size, with air around it. */
function sizeIn(pulled: number): number {
  const fits = Math.max(0, (pulled - 12) / 63);
  return fits < 1 ? fits : 1 + (fits - 1) * SWELLS;
}

/**
 * The cloud in the gap over a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. On a phone
 * it is that of the bar, which comes down into the gap and goes back. It grows as the list is pulled, leans and looks
 * towards the finger, and once glad stays so until the list is back.
 */
export function PulledCloud({
  scroller,
  mood: atRest,
}: {
  scroller: RefObject<HTMLElement | null>;
  mood: Mood;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [isGlad, setGlad] = useState(false);
  useEffect(() => {
    const list = scroller.current;
    if (list === null) {
      return undefined;
    }
    let pulled = 0;
    const follow = () => {
      const was = pulled;
      pulled = Math.max(0, -list.scrollTop);
      const cloud = ref.current;
      if (cloud === null || pulled === was) {
        return;
      }
      if (was === 0) {
        leaveBar(cloud);
      }
      const screen = cloud.closest<HTMLElement>(".list");
      if (pulled > 0) {
        screen?.setAttribute("data-pulled", "");
      } else {
        screen?.removeAttribute("data-pulled");
      }
      cloud.style.setProperty("--pulled", `${pulled}px`);
      cloud.style.setProperty("--down", String(downAt(pulled)));
      cloud.style.setProperty("--size", String(sizeIn(pulled)));
      if (pulled === 0) {
        cloud.style.removeProperty("--look-x");
        setGlad(false);
      } else if (pulled >= PULLED_PX) {
        setGlad(true);
      }
    };
    const lookAt = ({ touches: [finger] }: TouchEvent) => {
      if (pulled > 0 && finger !== undefined) {
        const { left, width } = list.getBoundingClientRect();
        const x = ((finger.clientX - left) / width) * 2 - 1;
        ref.current?.style.setProperty("--look-x", String(x));
      }
    };
    list.addEventListener("scroll", follow, { passive: true });
    list.addEventListener("touchmove", lookAt, { passive: true });
    return () => {
      list.removeEventListener("scroll", follow);
      list.removeEventListener("touchmove", lookAt);
    };
  }, [scroller]);
  return (
    <div className="pulled" data-cheers={isGlad ? "" : undefined} aria-hidden="true">
      <div ref={ref}>
        <Cloud mood={isGlad ? "glad" : atRest} />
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
