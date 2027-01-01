import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Cloud, StrainingCloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";
import { heave, mix, smooth } from "./tug.ts";

// agent-default (not a user rule): 2027-01-01 — how far the list is pulled down before the cloud has hold of its first heading, how far back up it lets go, and how far down it leans back the most.
const HOLDS_PX = 68;
const LETS_GO_PX = 62;
const TAUT_PX = 170;
/** In how many steps it gets there, each of which the transition of `.leans` smooths. */
const LEANS = 10;
/** The cloud as page.css and `Cloud` draw it, and how large it is once it holds the heading. */
const CLOUD = { width: 84, height: 71 };
const HOLDING = 0.92;
/** How far from the start of a heading the cloud takes hold of it: in its middle, where that leaves the cloud room. */
const IN_PX = { least: 30, most: 46 };
// agent-default (not a user rule): 2027-01-01 — how long the cloud takes back to the bar once the list is let go, and the heading back to its place.
const HOME_MS = 460;
const DROPS_MS = 240;

type Place = { readonly x: number; readonly y: number; readonly size: number };

const within = (value: number) => Math.min(1, Math.max(0, value));

/** `x` and `y` are where the middle of its foot is. */
const transformAt = ({ x, y, size }: Place) =>
  `translate(${x - CLOUD.width / 2}px, ${y - CLOUD.height}px) scale(${size})`;

const transformOf = (element: Element | null) =>
  new DOMMatrix(element === null ? undefined : getComputedStyle(element).transform);

/** Where the cloud of the bar is, seen from `origin`, where there is one. */
function homeOf(list: HTMLElement, origin: DOMRect): Place | undefined {
  const home = list.closest(".list")?.querySelector("[data-cloud-home]")?.getBoundingClientRect();
  if (home === undefined || home.width === 0) {
    return undefined;
  }
  const size = home.width / CLOUD.width;
  return {
    x: home.left + home.width / 2 - origin.left,
    y: home.top + home.height / 2 + (CLOUD.height * size) / 2 - origin.top,
    size,
  };
}

let brush: CanvasRenderingContext2D | null | undefined;

/** How far under the top of its line a font begins the letters of `text`. */
function aboveLetters(text: string, font: string): number {
  brush ??= document.createElement("canvas").getContext("2d");
  if (brush === null) {
    return 0;
  }
  brush.font = font;
  const { fontBoundingBoxAscent, actualBoundingBoxAscent } = brush.measureText(text);
  return fontBoundingBoxAscent - actualBoundingBoxAscent;
}

/** The further the list is pulled, from 0 to 1, the further back the cloud that holds it leans. */
const leanAt = (taut: number) =>
  `rotate(${(4 + 4 * taut).toFixed(1)}deg) scale(${(1 - 0.015 * taut).toFixed(4)}, ${(1.02 + 0.035 * taut).toFixed(4)})`;

/** Where in the list the cloud takes hold: the top of the first heading's letters, or the edge of a list without any. */
function gripOf(heading: HTMLElement | null, pulled: number, origin: DOMRect): Place {
  if (heading === null) {
    return { x: origin.width / 2, y: 0, size: HOLDING };
  }
  const letters = document.createRange();
  const words = heading.firstChild ?? heading;
  letters.selectNodeContents(words);
  const { left, top, width } = letters.getBoundingClientRect();
  const above = aboveLetters(words.textContent ?? "", getComputedStyle(heading).font);
  return {
    x: left + Math.min(IN_PX.most, Math.max(IN_PX.least, width / 2)) - origin.left,
    y: top + above - origin.top - pulled - 1,
    size: HOLDING,
  };
}

/** The cloud as it holds the first heading. It is in the list, as what is beside it comes after a finger on an iPhone. */
export function TuggingCloud() {
  return (
    <div className="tugging" aria-hidden="true">
      <div className="hauls">
        <div className="leans">
          <div className="heaves">
            <StrainingCloud />
          </div>
        </div>
        <span className="grip">
          <i />
          <i />
        </span>
        <span className="sweat">
          <i />
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}

/**
 * The cloud over a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. On a phone it is that
 * of the bar. It comes down to the first heading, where the list's `TuggingCloud` takes its place and pulls for as long
 * as a finger pulls the other way; let go, the list goes up, and the cloud back to the bar.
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
  const [face, setFace] = useState<"open" | "glad">();
  useEffect(() => {
    const list = scroller.current;
    const place = ref.current;
    const cloud = place?.querySelector<HTMLElement>(":scope > div");
    const body = cloud?.querySelector<HTMLElement>(":scope > div");
    const tugging = list?.querySelector<HTMLElement>(".tugging");
    const leans = tugging?.querySelector<HTMLElement>(".leans");
    if (list === null || !place || !cloud || !body || !tugging || !leans) {
      return undefined;
    }
    const screen = place.closest(".list");
    let pulled = 0;
    // A mouse or a trackpad doesn't say when it lets go.
    let isHeld = true;
    let heading: HTMLElement | null = null;
    let grip: Place = { x: 0, y: 0, size: 0 };
    let home = grip;
    let flight: Animation | undefined;
    let heaving: Array<Animation> | undefined;
    let leaning = "";

    const show = (what: "falls" | "tugs" | undefined) => {
      if (what === undefined) {
        screen?.removeAttribute("data-pulled");
      } else {
        screen?.setAttribute("data-pulled", what);
      }
    };
    const takeHold = () => {
      if (heaving === undefined) {
        tugging.style.transform = transformAt(grip);
        show("tugs");
        heaving = isStill ? [] : heave(tugging, heading);
      }
      const taut = within((pulled - HOLDS_PX) / (TAUT_PX - HOLDS_PX));
      const lean = leanAt(Math.round(taut * LEANS) / LEANS);
      // Not a custom property: what is in it would inherit that, and WebKit then works out each of its animations anew.
      if (lean !== leaning) {
        leaning = lean;
        leans.style.transform = lean;
      }
    };
    /** Returns how the cloud was leaning, for the one beside the list to go on from. */
    const letGo = (): string | undefined => {
      if (heaving === undefined) {
        return undefined;
      }
      const up = transformOf(tugging.querySelector(".hauls")).f;
      const pose = transformOf(leans).multiply(transformOf(tugging.querySelector(".heaves")));
      for (const one of heaving) {
        one.cancel();
      }
      heaving = undefined;
      leaning = "";
      leans.style.transform = "";
      if (up !== 0) {
        heading?.animate([{ transform: `translateY(${up}px)` }, { transform: "none" }], {
          duration: DROPS_MS,
          easing: "cubic-bezier(0.3, 0.9, 0.4, 1)",
        });
      }
      show("falls");
      return `translateY(${up}px) ${pose.toString()}`;
    };
    const leave = () => {
      const origin = place.getBoundingClientRect();
      heading = list.querySelector<HTMLElement>(".head h2 button");
      grip = gripOf(heading, pulled, origin);
      home = homeOf(list, origin) ?? { ...grip, y: 0, size: 0 };
      show("falls");
    };
    const rest = () => {
      flight?.cancel();
      flight = undefined;
      letGo();
      for (const one of body.getAnimations()) {
        one.cancel();
      }
      setFace(undefined);
      show(undefined);
    };
    const follow = () => {
      const was = pulled;
      pulled = Math.max(0, -list.scrollTop);
      if (pulled === was) {
        return;
      }
      if (flight !== undefined) {
        if (pulled === 0 && flight.playState === "finished") {
          rest();
        }
        return;
      }
      if (was === 0) {
        leave();
      }
      if (pulled === 0) {
        rest();
        return;
      }
      const down = smooth(within(pulled / HOLDS_PX));
      cloud.style.transform = transformAt({
        x: mix(home.x, grip.x, down),
        y: mix(home.y, grip.y + pulled, down),
        size: mix(home.size, grip.size, down),
      });
      place.style.setProperty("--look-y", down.toFixed(2));
      // One that slept wakes on the way.
      setFace(down > 0.5 ? "open" : undefined);
      if (isHeld && pulled >= (heaving === undefined ? HOLDS_PX : LETS_GO_PX)) {
        takeHold();
      } else {
        const pose = letGo();
        if (pose !== undefined && !isStill) {
          body.animate([{ transform: pose }, { transform: "none" }], {
            duration: DROPS_MS,
            easing: "ease-out",
          });
        }
      }
    };
    /** The list springs up faster than the page hears of it, so the cloud goes home by itself. */
    const flyHome = () => {
      const pose = letGo();
      if (isStill) {
        return;
      }
      const timing = { duration: HOME_MS, fill: "forwards" } as const;
      if (pose !== undefined) {
        setFace("glad");
        body.animate(
          [
            { transform: pose, easing: "ease-out" },
            { transform: "rotate(-5deg) scale(1.05, 0.94)", offset: 0.24, easing: "ease-in-out" },
            { transform: "rotate(3deg) scale(0.97, 1.05)", offset: 0.55, easing: "ease-in-out" },
            { transform: "scale(1.09, 0.9)", offset: 0.8, easing: "ease-in-out" },
            { transform: "none" },
          ],
          timing,
        );
      }
      const own = cloud.animate(
        [
          { transform: cloud.style.transform, easing: "cubic-bezier(0.3, 0.75, 0.4, 1)" },
          { transform: transformAt(home), offset: 0.76 },
          { transform: transformAt(home) },
        ],
        timing,
      );
      own.addEventListener("finish", () => {
        if (flight === own && pulled === 0) {
          rest();
        }
      });
      flight = own;
    };
    const land = () => {
      isHeld = true;
      if (flight !== undefined) {
        rest();
        pulled = 0;
        follow();
      }
    };
    const lift = ({ touches }: TouchEvent) => {
      if (touches.length > 0) {
        return;
      }
      isHeld = false;
      if (pulled > 0 && flight === undefined) {
        flyHome();
      }
    };
    list.addEventListener("scroll", follow, { passive: true });
    list.addEventListener("touchstart", land, { passive: true });
    list.addEventListener("touchend", lift, { passive: true });
    list.addEventListener("touchcancel", lift, { passive: true });
    return () => {
      list.removeEventListener("scroll", follow);
      list.removeEventListener("touchstart", land);
      list.removeEventListener("touchend", lift);
      list.removeEventListener("touchcancel", lift);
      rest();
    };
  }, [scroller, isStill]);
  return (
    <div ref={ref} className="pulled" aria-hidden="true">
      <div>
        <div>
          <Cloud mood={face ?? atRest} />
        </div>
      </div>
    </div>
  );
}
