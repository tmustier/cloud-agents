import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Cloud, StrainingCloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";
import { chase, flyHome, startle } from "./startle.ts";
import { haul, springUp, wrest } from "./haul.ts";
import type { Haul } from "./haul.ts";
import { heave } from "./tug.ts";

// agent-default (not a user rule): 2027-01-02 — how far the list is pulled down before the cloud notices, before it runs after the first heading and takes hold of it, how far back up it lets go, and how far down it leans back the most.
const NOTICES_PX = 14;
const HOLDS_PX = 68;
const LETS_GO_PX = 48;
const TAUT_PX = 170;
/** In how many steps it gets there, each of which the transition of `.leans` smooths. */
const LEANS = 10;
/** The cloud as page.css and `Cloud` draw it, and how large it is once it holds the heading. */
const CLOUD = { width: 84, height: 71 };
const HOLDING = 0.92;
/** How far from the start of a heading the cloud takes hold of it: in its middle, where that leaves the cloud room. */
const IN_PX = { least: 30, most: 46 };
// agent-default (not a user rule): 2027-01-01 — how long the heading takes back to its place once the cloud lets go.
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

const Drop = () => (
  <i>
    <svg viewBox="0 0 9 9">
      <path d="M0 0H4.5A4.5 4.5 0 1 1 0 4.5Z" />
    </svg>
  </i>
);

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
          <Drop />
          <Drop />
        </span>
      </div>
    </div>
  );
}

/**
 * What the cloud does about a list that is pulled down. It `rests` in the bar, is `startled` there once the list is on
 * its way, `waits` with its eyes on it, `chases` it, `tugs` it back up by its heading, and goes `home`.
 */
type Doing = "rests" | "startled" | "waits" | "chases" | "tugs" | "home";

/**
 * The cloud over a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. On a phone it is that
 * of the bar. At the heading the list's `TuggingCloud` takes its place, as what is in the list stays under a finger
 * also while the page is busy; all else it does in its own time, whatever the finger does, for the same reason.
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
    let doing: Doing = "rests";
    let pulled = 0;
    // A mouse or a trackpad doesn't say when it lets go.
    let isHeld = true;
    let letGoAt = 0;
    let heading: HTMLElement | null = null;
    let grip: Place = { x: 0, y: 0, size: 0 };
    let home = grip;
    let chasedFrom = 0;
    let moving: Animation | undefined;
    let heaving: Array<Animation> = [];
    let hauling: Haul | undefined;
    let watching = 0;
    let leaning = "";

    const show = (what: "bar" | "list" | undefined) => {
      if (what === undefined) {
        screen?.removeAttribute("data-pulled");
      } else if (screen?.getAttribute("data-pulled") !== what) {
        screen?.setAttribute("data-pulled", what);
      }
    };
    const isTaut = () => isHeld && pulled >= (doing === "waits" ? HOLDS_PX : LETS_GO_PX);
    /** How far down the list still is, which is less than it is pulled once the cloud has won some of it. */
    const down = () => Math.max(0, pulled - (hauling?.lifted() ?? 0));
    const measure = () => {
      const origin = place.getBoundingClientRect();
      heading = list.querySelector<HTMLElement>(".head h2 button");
      grip = gripOf(heading, pulled, origin);
      home = homeOf(list, origin) ?? { ...grip, y: 0, size: 0 };
    };
    const stopMoving = () => {
      moving = undefined;
      for (const one of place.getAnimations({ subtree: true })) {
        one.cancel();
      }
      place.style.transform = "";
    };
    /** What it does next once `animation` is over, unless it does something else by then. */
    const then = (animation: Animation, next: () => void) => {
      moving = animation;
      animation.addEventListener("finish", () => {
        if (moving === animation) {
          next();
        }
      });
    };

    const rest = () => {
      doing = "rests";
      stopMoving();
      setFace(undefined);
      place.style.setProperty("--look-y", "0");
      show(undefined);
    };
    const wait = () => {
      doing = "waits";
      stopMoving();
      setFace("open");
      look();
    };
    const beStartled = () => {
      doing = "startled";
      measure();
      cloud.style.transform = transformAt(home);
      place.style.setProperty("--look-y", "1");
      setFace("open");
      show("bar");
      then(
        startle(body, body.querySelector(".look"), cloud.querySelector(":scope > .alarm")),
        wait,
      );
    };
    const lean = () => {
      const taut = within((down() - HOLDS_PX) / (TAUT_PX - HOLDS_PX));
      const next = leanAt(Math.round(taut * LEANS) / LEANS);
      // Not a custom property: what is in it would inherit that, and WebKit then works out each of its animations anew.
      if (next !== leaning) {
        leaning = next;
        leans.style.transform = next;
      }
    };
    const tug = () => {
      doing = "tugs";
      stopMoving();
      tugging.style.transform = transformAt(grip);
      lean();
      show("list");
      if (!isStill) {
        heaving = heave(tugging, heading);
        hauling = haul(list);
        watching = requestAnimationFrame(watch);
      }
      look();
    };
    const watch = () => {
      if (doing === "tugs") {
        look();
        watching = requestAnimationFrame(watch);
      }
    };
    /** Takes the list from the finger where the cloud has it by now. */
    const takeList = (since: number) => {
      cancelAnimationFrame(watching);
      const lifted = hauling?.lifted() ?? 0;
      hauling?.stop();
      hauling = undefined;
      if (pulled <= lifted) {
        wrest(list);
      } else if (lifted > 0) {
        springUp(list, pulled, lifted, since);
      } else {
        return;
      }
      pulled = 0;
    };
    const run = () => {
      doing = "chases";
      measure();
      chasedFrom = pulled;
      then(
        chase(cloud, body, transformAt(home), transformAt({ ...grip, y: grip.y + pulled })),
        tug,
      );
    };
    const goHome = (since = 0) => {
      let pose: string;
      const from = new DOMMatrix();
      if (doing === "tugs") {
        const up = transformOf(tugging.querySelector(".hauls")).f;
        from.setMatrixValue(transformAt({ ...grip, y: grip.y + down() + up }));
        pose = transformOf(leans)
          .multiply(transformOf(tugging.querySelector(".heaves")))
          .toString();
        for (const one of heaving) {
          one.cancel();
        }
        heaving = [];
        takeList(since);
        leaning = "";
        leans.style.transform = "";
        if (up !== 0) {
          heading?.animate([{ transform: `translateY(${up}px)` }, { transform: "none" }], {
            duration: DROPS_MS,
            easing: "cubic-bezier(0.3, 0.9, 0.4, 1)",
          });
        }
      } else {
        from.setMatrixValue(getComputedStyle(cloud).transform);
        from.f += pulled - chasedFrom;
        pose = getComputedStyle(body).transform;
      }
      stopMoving();
      if (isStill) {
        rest();
        return;
      }
      doing = "home";
      setFace("glad");
      place.style.setProperty("--look-y", "0");
      show("bar");
      then(flyHome(cloud, body, pose, from.toString(), transformAt(home)), () => {
        rest();
        look();
      });
    };
    /** Goes by where the list is and whether it is held. */
    const look = () => {
      switch (doing) {
        case "rests":
          if (!isHeld || pulled < NOTICES_PX) {
            return;
          }
          if (!isStill) {
            beStartled();
          } else if (pulled >= HOLDS_PX) {
            measure();
            tug();
          }
          return;
        case "waits":
          if (isTaut()) {
            run();
          } else if (!isHeld || pulled === 0) {
            rest();
          }
          return;
        case "chases":
          if (isTaut()) {
            place.style.transform = `translateY(${pulled - chasedFrom}px)`;
          } else {
            goHome();
          }
          return;
        case "tugs":
          if (!isHeld || down() === 0 || (hauling === undefined && !isTaut())) {
            goHome(performance.now() - letGoAt);
          } else {
            lean();
          }
          return;
        case "startled":
        case "home":
      }
    };

    const follow = () => {
      const was = pulled;
      pulled = Math.max(0, -list.scrollTop);
      if (pulled !== was) {
        look();
      }
    };
    const land = () => {
      isHeld = true;
      look();
    };
    const lift = ({ touches, timeStamp }: TouchEvent) => {
      if (touches.length === 0) {
        isHeld = false;
        letGoAt = timeStamp;
        look();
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
      for (const one of heaving) {
        one.cancel();
      }
      cancelAnimationFrame(watching);
      hauling?.stop();
      rest();
    };
  }, [scroller, isStill]);
  return (
    <div ref={ref} className="pulled" aria-hidden="true">
      <div>
        <div>
          <Cloud mood={face ?? atRest} watches />
        </div>
        <svg className="alarm" viewBox="0 0 12 34">
          <path d="M6 5v13M6 29v0.01" />
        </svg>
      </div>
    </div>
  );
}
