import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Cloud, StrainingCloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";
import { chase, flyHome, startle } from "./startle.ts";
import { haul, leftAfter, springUp, wrest } from "./haul.ts";
import type { Haul } from "./haul.ts";
import { flyOff, forceOf, snapUp, tumbleHome } from "./sling.ts";
import { heave } from "./tug.ts";

// agent-default (not a user rule): 2027-01-02 — how far the list is pulled down before the cloud notices, before it runs after the first heading and takes hold of it, how far back up it lets go, and how far down it leans back the most.
const NOTICES_PX = 14;
const HOLDS_PX = 68;
const LETS_GO_PX = 48;
const TAUT_PX = 170;
const LEANS = 10;
const CLOUD = { width: 84, height: 71 };
const HOLDING = 0.92;
const IN_PX = { least: 30, most: 46 };
// agent-default (not a user rule): 2027-01-01 — how long the heading takes back to its place once the cloud lets go.
const DROPS_MS = 240;
// agent-default (not a user rule): 2027-01-02 — where a cloud that is flung disappears: how far across the screen and below its top, and how small it is by then. Not 0: a matrix without a size can’t be interpolated.
const FAR = { way: 0.56, y: 20, size: 0.04 };

type Place = { readonly x: number; readonly y: number; readonly size: number };

const within = (value: number) => Math.min(1, Math.max(0, value));

const transformAt = ({ x, y, size }: Place) =>
  `translate(${x - CLOUD.width / 2}px, ${y - CLOUD.height}px) scale(${size})`;

const transformOf = (element: Element | null) =>
  new DOMMatrix(element === null ? undefined : getComputedStyle(element).transform);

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

function aboveLetters(text: string, font: string): number {
  brush ??= document.createElement("canvas").getContext("2d");
  if (brush === null) {
    return 0;
  }
  brush.font = font;
  const { fontBoundingBoxAscent, actualBoundingBoxAscent } = brush.measureText(text);
  return fontBoundingBoxAscent - actualBoundingBoxAscent;
}

const leanAt = (taut: number) =>
  `rotate(${(4 + 4 * taut).toFixed(1)}deg) scale(${(1 - 0.015 * taut).toFixed(4)}, ${(1.02 + 0.035 * taut).toFixed(4)})`;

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

type Doing = "rests" | "startled" | "waits" | "chases" | "tugs" | "home" | "flung";

// On an iPhone a list bounces past its top with a negative `scrollTop`, and what is in the list stays under the finger
// even while the page is busy. So the cloud that holds the heading is drawn inside the list, and the rest of the
// animation runs on its own time, whatever the finger does.
export function PulledCloud({
  scroller,
  mood: atRest,
}: {
  scroller: RefObject<HTMLElement | null>;
  mood: Mood;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isStill = useReducedMotion();
  const [face, setFace] = useState<"open" | "glad" | "dizzy">();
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
    const glint = place.querySelector<SVGElement>(":scope > .glint");
    const screen = place.closest(".list");
    let doing: Doing = "rests";
    let pulled = 0;
    // Scrolling with a mouse or a trackpad fires no event on release.
    let isHeld = true;
    let letGoAt = 0;
    let movedAt = 0;
    let pxPerMsUp = 0;
    let stopSnapping = () => {};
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
      // Not a custom property: descendants would inherit it, and WebKit then recomputes each of their animations.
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
    /** Where the cloud is and how it stands, as the one that holds the heading gives way to the one that flies. */
    const leave = (giveUpList: () => void) => {
      const from = new DOMMatrix();
      if (doing !== "tugs") {
        from.setMatrixValue(getComputedStyle(cloud).transform);
        from.f += doing === "chases" ? pulled - chasedFrom : 0;
        const pose = getComputedStyle(body).transform;
        giveUpList();
        stopMoving();
        return { from: from.toString(), pose };
      }
      const up = transformOf(tugging.querySelector(".hauls")).f;
      from.setMatrixValue(transformAt({ ...grip, y: grip.y + down() + up }));
      const pose = transformOf(leans)
        .multiply(transformOf(tugging.querySelector(".heaves")))
        .toString();
      for (const one of heaving) {
        one.cancel();
      }
      heaving = [];
      giveUpList();
      leaning = "";
      leans.style.transform = "";
      if (up !== 0) {
        heading?.animate([{ transform: `translateY(${up}px)` }, { transform: "none" }], {
          duration: DROPS_MS,
          easing: "cubic-bezier(0.3, 0.9, 0.4, 1)",
        });
      }
      stopMoving();
      return { from: from.toString(), pose };
    };
    const comeToRest = () => {
      rest();
      look();
    };
    const goHome = (since = 0) => {
      const { from, pose } = leave(() => {
        if (doing === "tugs") {
          takeList(since);
        }
      });
      if (isStill) {
        rest();
        return;
      }
      doing = "home";
      setFace("glad");
      place.style.setProperty("--look-y", "0");
      show("bar");
      then(flyHome(cloud, body, pose, from, transformAt(home)), comeToRest);
    };
    const snapList = (force: number) => {
      cancelAnimationFrame(watching);
      const from = pulled * leftAfter(performance.now() - letGoAt) - (hauling?.lifted() ?? 0);
      hauling?.stop();
      hauling = undefined;
      stopSnapping();
      wrest(list);
      stopSnapping = snapUp(list, Math.max(0, from), force);
      pulled = 0;
    };
    const sling = (force: number) => {
      if (doing === "flung" || doing === "rests") {
        snapList(force);
        return;
      }
      const holds = doing === "tugs";
      const { from, pose } = leave(() => snapList(force));
      const { top, width } = place.getBoundingClientRect();
      const far = { ...FAR, x: width * FAR.way, y: FAR.y - top };
      const away = transformAt(far);
      doing = "flung";
      setFace("open");
      place.style.setProperty("--look-y", "-1");
      show("bar");
      const eyes = body.querySelector(".look");
      then(flyOff(cloud, body, eyes, { pose, from, to: away, holds }, force), () => {
        stopMoving();
        setFace("dizzy");
        place.style.setProperty("--look-y", "0");
        const way = { from: away, heading: transformAt(grip), to: transformAt(home) };
        if (glint) {
          glint.style.translate = `${far.x}px ${far.y}px`;
        }
        then(tumbleHome(cloud, body, glint, heading, way, force), comeToRest);
      });
    };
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
        case "flung":
      }
    };

    const follow = () => {
      const was = pulled;
      pulled = Math.max(0, -list.scrollTop);
      if (pulled !== was) {
        const now = performance.now();
        pxPerMsUp = (was - pulled) / Math.max(1, now - movedAt);
        movedAt = now;
        look();
      }
    };
    const land = () => {
      isHeld = true;
      look();
    };
    const lift = ({ touches, timeStamp, type }: TouchEvent) => {
      if (touches.length > 0) {
        return;
      }
      isHeld = false;
      letGoAt = timeStamp;
      const force = forceOf(down(), pxPerMsUp, timeStamp - movedAt);
      if (isStill || type === "touchcancel" || force === undefined) {
        look();
      } else {
        sling(force);
      }
    };
    const press = (event: Event) => {
      const button = screen?.querySelector(".cloud-button");
      const isAway = doing === "home" || doing === "flung";
      if (isAway && button && event.composedPath().includes(button)) {
        rest();
      }
    };
    screen?.addEventListener("pointerdown", press);
    list.addEventListener("scroll", follow, { passive: true });
    list.addEventListener("touchstart", land, { passive: true });
    list.addEventListener("touchend", lift, { passive: true });
    list.addEventListener("touchcancel", lift, { passive: true });
    return () => {
      screen?.removeEventListener("pointerdown", press);
      list.removeEventListener("scroll", follow);
      list.removeEventListener("touchstart", land);
      list.removeEventListener("touchend", lift);
      list.removeEventListener("touchcancel", lift);
      for (const one of heaving) {
        one.cancel();
      }
      cancelAnimationFrame(watching);
      hauling?.stop();
      stopSnapping();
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
      <svg className="glint" viewBox="-12 -12 24 24">
        <path d="M0-12Q1.6-1.6 12 0Q1.6 1.6 0 12Q-1.6 1.6-12 0Q-1.6-1.6 0-12Z" />
      </svg>
    </div>
  );
}
