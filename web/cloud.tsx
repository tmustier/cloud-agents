import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { EDGE, SMALL_EDGE, fluffOf } from "../src/cloud-shape.ts";
import { ticks } from "./haptics.ts";
import { HeroPuff } from "./hero-puff.ts";
import { useJustCounted, useReducedMotion } from "./hooks.ts";
import { seenWhileInSight } from "./in-sight.ts";

export type Mood = "open" | "glad" | "asleep" | "squish";

const LIDS: Record<Exclude<Mood, "open">, string> = {
  glad: "M34.5 51q5.5-10 11 0M54.5 51q5.5-10 11 0",
  asleep: "M34.5 47q5.5 7 11 0M54.5 47q5.5 7 11 0",
  squish: "M32 43l9 5.5l-9 5.5M68 43l-9 5.5l9 5.5",
};

const FLUFF = fluffOf(EDGE);
const SMALL_FLUFF = fluffOf(SMALL_EDGE);

function SmallFluff() {
  return <path className="fluff" d={SMALL_FLUFF} strokeWidth={SMALL_EDGE} />;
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
 * The cloud for an agent at work, as small as a letter or in the sky of Focus: it holds its three balls up, and
 * `cloud-acts.ts` has it juggle them now and then, in the sky with eyes that follow them.
 */
export function BusyCloud({ face = "busy" }: { face?: BusyFace }) {
  return (
    <span ref={seenWhileInSight} className="small-cloud busy" data-face={face} aria-hidden="true">
      <Layer>
        <SmallFluff />
      </Layer>
      <Layer of={face === "glad" ? "eyes" : "eyes blink"}>
        {face === "glad" ? <path className="face" d={FACES.news} /> : <SmallEyes />}
        {face === "busy" && <path className="face proud" d={FACES.news} />}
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
/** The edge of its puffs together. */
const OUTLINE =
  "M45.3 25.3A14 14 0 0 1 71.0 33.2A13 13 0 0 1 78.0 58.0A13 13 0 0 1 55.3 70.3A13 13 0 0 1 30.0 65.8A13 13 0 0 1 24.3 40.5A13.5 13.5 0 0 1 45.3 25.3Z";

export function PosingCloud({ pose }: { pose: Pose }) {
  if (pose === "compacting") {
    return (
      <span ref={seenWhileInSight} className="small-cloud" data-pose={pose} aria-hidden="true">
        <Layer of="squeezed">
          <SmallFluff />
          <path className="face" d={FACES[pose]} />
        </Layer>
        <Paws />
      </span>
    );
  }
  return (
    <span ref={seenWhileInSight} className="small-cloud" data-pose={pose} aria-hidden="true">
      {pose === "asks" && (
        <Layer of="arm">
          <path d="M74 46L84 24" />
        </Layer>
      )}
      <Layer>
        {pose === "retrying" ? <path className="outline" d={OUTLINE} /> : <SmallFluff />}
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

/** The cloud while the page has lost its line to the agent: it gets shocks from a bolt on either side. */
export function ReconnectingCloud() {
  return (
    <span ref={seenWhileInSight} className="small-cloud" aria-hidden="true">
      <Layer of="shocked">
        <SmallFluff />
        <path className="face" d="M35 43l9 6l-9 6M66 43l-9 6l9 6" />
      </Layer>
      <Layer of="bolt">
        <path d="M12 22L2 38H9L5 51L18 33H11Z" />
      </Layer>
      <Layer of="bolt">
        <path d="M95 18L84 34H91L86 47L100 29H92Z" />
      </Layer>
    </span>
  );
}

/** The cloud while something loads or is searched for: it bobs, and looks about. */
export function LookingCloud() {
  return (
    <span ref={seenWhileInSight} className="small-cloud" aria-hidden="true">
      <Layer>
        <SmallFluff />
      </Layer>
      <Layer of="eyes blink">
        <SmallEyes />
      </Layer>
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
      <LookingCloud />
      {says}
    </p>
  );
}

function Fluff() {
  return <path className="fluff" d={FLUFF} strokeWidth={EDGE} />;
}

function OpenEyes() {
  return (
    <g fill="var(--cloud-eyes)">
      <ellipse cx="40" cy="48" rx="5.6" ry="6.8" />
      <ellipse cx="60" cy="48" rx="5.6" ry="6.8" />
      <g fill="var(--cloud)">
        <circle cx="41.8" cy="45.5" r="2" />
        <circle cx="61.8" cy="45.5" r="2" />
      </g>
    </g>
  );
}

/** Closes the gap between its two lowest puffs, which over paws would look like one between legs. */
const LAP = "M54.5 69m-5.5 0a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0 -11 0Z";

/** The same cloud in layers, for one that pulls: eyes that it squeezes shut are where its open ones are. */
export function StrainingCloud() {
  return (
    <>
      <Layer>
        <path className="fluff" d={FLUFF + LAP} strokeWidth={EDGE} />
      </Layer>
      <Layer of="open-eyes">
        <OpenEyes />
      </Layer>
      <Layer of="shut-eyes">
        <path
          d="M36 43.2l7.5 4.8l-7.5 4.8M64 43.2l-7.5 4.8l7.5 4.8"
          fill="none"
          stroke="var(--cloud-eyes)"
          strokeWidth="4.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Layer>
    </>
  );
}

/** The cloud of the app's icon. `public/icon.svg`, `icon.png` and `index.html` draw it glancing up to its side. */
export function Cloud({ mood, watches }: { mood: Mood; watches?: boolean }) {
  const face =
    mood === "open" ? (
      <g className={watches ? undefined : "blink"}>
        <OpenEyes />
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
    { id: "slide", duration, fill: "backwards" },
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
    // The card gets more lines once what it offers has loaded.
    resized.observe(place);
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
    const cloud = ref.current;
    const parent = cloud?.parentElement ?? null;
    if (cloud === null || parent === null) {
      return undefined;
    }
    const room = parent.closest(".start");
    let rects: { card: DOMRect; cloud: DOMRect } | undefined;
    const invalidate = () => {
      rects = undefined;
    };
    const resized = new ResizeObserver(invalidate);
    resized.observe(cloud);
    resized.observe(parent);
    if (room !== null) {
      resized.observe(room);
    }
    const lookAt = (at: { x: number; y: number } | undefined) => {
      if (at === undefined) {
        return;
      }
      rects ??= {
        card: parent.getBoundingClientRect(),
        cloud: cloud.getBoundingClientRect(),
      };
      const { card, cloud: box } = rects;
      if (box.width === 0) {
        return;
      }
      const middle = box.left + box.width / 2;
      const x = Math.min(card.right, Math.max(card.left, at.x)) - middle;
      const y = at.y - (box.top + box.height / 2);
      const roomX = x < 0 ? middle - card.left : card.right - middle;
      if (roomX === 0) {
        return;
      }
      cloud.style.setProperty("--look-x", String(x / roomX));
      cloud.style.setProperty("--look-y", String(y / (Math.hypot(at.x - middle, y) || 1)));
      cloud.style.setProperty("--moved", `${x * FOLLOWS}px`);
    };
    let frame = 0;
    const atCaret = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          lookAt(caret());
        });
      }
    };
    const atMouse = ({ pointerType, clientX, clientY }: PointerEvent) => {
      if (pointerType === "mouse") {
        lookAt({ x: clientX, y: clientY });
      }
    };
    document.addEventListener("selectionchange", atCaret);
    window.addEventListener("pointermove", atMouse, { passive: true });
    window.addEventListener("resize", invalidate, { passive: true });
    room?.addEventListener("scroll", invalidate, { passive: true });
    return () => {
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
      resized.disconnect();
      document.removeEventListener("selectionchange", atCaret);
      window.removeEventListener("pointermove", atMouse);
      window.removeEventListener("resize", invalidate);
      room?.removeEventListener("scroll", invalidate);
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
    <div
      ref={seenWhileInSight}
      className="napping"
      data-flip-id="foot"
      data-mood={mood}
      aria-hidden="true"
    >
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

/** The cloud to play with while something loads: it looks at what points at the page, hops when poked, and squishes when held. */
function PokedCloud() {
  const ref = useRef<HTMLButtonElement>(null);
  const isStill = useReducedMotion();
  const [pokes, setPokes] = useState(0);
  const [pops, setPops] = useState(0);
  const [isSquished, setSquished] = useState(false);
  const isGlad = useJustCounted(pokes + pops, GLAD_MS);
  useEffect(() => {
    const cloud = ref.current;
    if (cloud === null || isStill) {
      return undefined;
    }
    const puff = new HeroPuff(
      cloud,
      () => false,
      (phase) => setSquished(phase === "squish"),
      () => setPops((before) => before + 1),
      () => cloud.querySelector<HTMLElement>(":scope > span"),
    );
    return () => puff.stop();
  }, [isStill]);
  useEffect(() => {
    const lookAt = ({ clientX, clientY }: PointerEvent) => {
      const cloud = ref.current;
      if (cloud === null || "squish" in cloud.dataset) {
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
  const mood: Mood = isSquished ? "squish" : isGlad ? "glad" : "open";
  return (
    <button
      ref={ref}
      type="button"
      className="poked"
      data-mood={mood}
      aria-hidden="true"
      tabIndex={-1}
      onClick={() => setPokes((before) => before + 1)}
    >
      <span key={pokes} data-hop={pokes > 0 ? "" : undefined}>
        <Cloud mood={mood} />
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

/** Lets the cloud that stood in for the app while it loaded float off, once `isReady`. */
export function useOpening(isReady: boolean): void {
  useEffect(() => {
    const opening = document.querySelector<HTMLElement>("#opening");
    if (!isReady || opening === null) {
      return;
    }
    document.dispatchEvent(new Event("opening-off"));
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
