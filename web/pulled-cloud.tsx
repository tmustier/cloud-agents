import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Cloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";
import { stretched, upBy } from "./stretch.ts";
import { EDGE } from "../src/cloud-shape.ts";

// agent-default (not a user rule): 2026-12-30 — how far the list is pulled down before the cloud has hold of its first heading, and before the cloud is stretched the most.
const HOLDS_PX = 62;
const TAUT_PX = 150;
/** The cloud as page.css and `Cloud` draw it, and how large it is once it holds the heading. */
const CLOUD = { width: 84, height: 71 };
const HOLDING = 0.92;
/** How far from the start of a heading the cloud takes hold of it, where the heading is long enough. */
const IN_PX = 46;
// agent-default (not a user rule): 2026-12-30 — how long the cloud takes back to the bar once the list is let go.
const HOME_MS = 340;

// agent-default (not a user rule): 2026-12-30 — how much longer the cloud gets, in units of its drawing: once it has hold, by how far the list is pulled, and each time it yanks.
const LONGER = { held: 9, taut: 24, yanked: 21 };
/** A yank: when, and how hard. It pulls, pulls again, tires, and never lets go. */
const YANK_MS = 1500;
const YANK = [
  [0, 0],
  [0.14, 1],
  [0.25, 0.65],
  [0.36, 1.1],
  [0.6, 0.6],
  [1, 0],
] as const;
/** How far up its eyes are, over its foot. */
const EYES_UP = 31;
/** While it has nothing to hold it is as it always is. */
const PLAIN = stretched(0);

type Place = { readonly x: number; readonly y: number; readonly size: number };

const within = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (way: number) => way * way * (3 - 2 * way);
const mix = (from: number, to: number, way: number) => from + (to - from) * way;

function yankAt(ms: number): number {
  const now = (ms % YANK_MS) / YANK_MS;
  const next = YANK.findIndex(([at]) => at > now);
  const [from, was] = YANK[next - 1] ?? [0, 0];
  const [to, will] = YANK[next] ?? [1, 0];
  return mix(was, will, smooth((now - from) / (to - from)));
}

/** Draws the cloud as long as it is pulled, from when it takes hold until it has sprung back. */
class Stretch {
  readonly #place: HTMLElement;
  readonly #isStill: boolean;
  #heading: HTMLElement | null = null;
  #longer = 0;
  #speed = 0;
  #taut = 0;
  #heldAt: number | undefined;
  #last = 0;
  #frame = 0;

  constructor(place: HTMLElement, isStill: boolean) {
    this.#place = place;
    this.#isStill = isStill;
  }

  hold(heading: HTMLElement | null, taut: number): void {
    this.#heading = heading;
    this.#taut = taut;
    this.#heldAt ??= performance.now();
    if (this.#isStill) {
      this.#longer = LONGER.held + LONGER.taut * taut;
      this.#draw(0);
    } else {
      this.#run();
    }
  }

  letGo(): void {
    this.#heldAt = undefined;
    if (this.#isStill) {
      this.#rest();
    }
  }

  stop(): void {
    this.#heldAt = undefined;
    this.#rest();
  }

  #run(): void {
    if (this.#frame === 0) {
      this.#last = performance.now();
      this.#frame = requestAnimationFrame(this.#step);
    }
  }

  readonly #step = (now: number): void => {
    const seconds = Math.min(0.032, Math.max(0, (now - this.#last) / 1000));
    this.#last = now;
    const isHeld = this.#heldAt !== undefined;
    const yank = this.#heldAt === undefined ? 0 : yankAt(Math.max(0, now - this.#heldAt));
    const to = isHeld ? LONGER.held + LONGER.taut * this.#taut + LONGER.yanked * yank : 0;
    for (let half = 0; half < 2; half += 1) {
      this.#speed += ((to - this.#longer) * 420 - this.#speed * 22) * (seconds / 2);
      this.#longer += this.#speed * (seconds / 2);
    }
    if (!isHeld && Math.abs(this.#longer) < 0.3 && Math.abs(this.#speed) < 6) {
      this.#rest();
      return;
    }
    this.#draw(yank);
    this.#frame = requestAnimationFrame(this.#step);
  };

  #draw(yank: number): void {
    this.#place.querySelector(".fluff")?.setAttribute("d", stretched(this.#longer));
    const eyes = upBy(EYES_UP, this.#longer) - EYES_UP;
    this.#place.style.setProperty("--eyes", `${(-eyes).toFixed(1)}px`);
    for (const one of [this.#place, this.#heading]) {
      one?.style.setProperty("--longer", this.#longer.toFixed(1));
      one?.style.setProperty("--yank", yank.toFixed(3));
    }
  }

  #rest(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#longer = 0;
    this.#speed = 0;
    this.#draw(0);
    this.#heading?.removeAttribute("data-tugged");
    this.#heading = null;
  }
}

/** `x` and `y` are where the middle of its foot is. */
const transformAt = ({ x, y, size }: Place) =>
  `translate(${x - CLOUD.width / 2}px, ${y - CLOUD.height}px) scale(${size})`;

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

/** Where the cloud takes hold: the top of the first heading's letters, or the edge of a list without any. */
function gripOf(heading: HTMLElement | null, pulled: number, origin: DOMRect): Place {
  if (heading === null) {
    return { x: origin.width / 2, y: 0, size: HOLDING };
  }
  const letters = document.createRange();
  letters.selectNodeContents(heading.firstChild ?? heading);
  const { left, top, width } = letters.getBoundingClientRect();
  return {
    x: left + Math.min(IN_PX, width / 2 + 12) - origin.left,
    y: top - origin.top - pulled + 1,
    size: HOLDING,
  };
}

/**
 * The cloud over a list that bounces, as they do on an iPhone: `scrollTop` is negative meanwhile. On a phone it is that
 * of the bar. It comes down to the first heading and pulls at it, for as long as a finger pulls the other way; let go,
 * the list goes up, and the cloud back to the bar.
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
  const [face, setFace] = useState<"squish" | "glad">();
  useEffect(() => {
    const list = scroller.current;
    const place = ref.current;
    const cloud = place?.querySelector<HTMLElement>(":scope > div");
    if (list === null || !place || !cloud) {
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
    const stretch = new Stretch(place, isStill);

    const tug = (isTugging: boolean) => {
      if (isTugging !== place.hasAttribute("data-tugs")) {
        place.toggleAttribute("data-tugs", isTugging);
        if (isTugging) {
          heading?.setAttribute("data-tugged", "");
        }
        setFace(isTugging ? "squish" : undefined);
      }
      if (isTugging) {
        stretch.hold(heading, within((pulled - HOLDS_PX) / (TAUT_PX - HOLDS_PX)));
      } else {
        stretch.letGo();
      }
    };
    const leave = () => {
      const origin = place.getBoundingClientRect();
      heading = list.querySelector<HTMLElement>(".head h2 button");
      grip = gripOf(heading, pulled, origin);
      home = homeOf(list, origin) ?? { ...grip, y: 0, size: 0 };
      screen?.setAttribute("data-pulled", "");
    };
    const rest = () => {
      flight?.cancel();
      flight = undefined;
      tug(false);
      stretch.stop();
      setFace(undefined);
      screen?.removeAttribute("data-pulled");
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
      tug(isHeld && pulled >= HOLDS_PX);
    };
    /** The list springs up faster than the page hears of it, so the cloud goes home by itself. */
    const flyHome = () => {
      const wasTugging = place.hasAttribute("data-tugs");
      tug(false);
      if (isStill) {
        return;
      }
      if (wasTugging) {
        setFace("glad");
      }
      const own = cloud.animate(
        { transform: [cloud.style.transform, transformAt(home)] },
        { duration: HOME_MS, easing: "cubic-bezier(0.3, 0.9, 0.4, 1)", fill: "forwards" },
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
        <div className="tugger">
          <span className="body">
            <Cloud mood={face ?? atRest}>
              <path className="fluff" d={PLAIN} strokeWidth={EDGE} />
            </Cloud>
          </span>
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
    </div>
  );
}
