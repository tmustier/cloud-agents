import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { FOOT_Y, HEART } from "../src/cloud-shape.ts";
import { PuffyCloud, StrainingCloud } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useReducedMotion } from "./hooks.ts";
import { chase, flyHome, startle } from "./startle.ts";
import { haul, leftAfter, springUp, wrest } from "./haul.ts";
import type { Haul } from "./haul.ts";
import { bounce, ride, shut, squash, sulk, widen } from "./fling.ts";
import { poof } from "./poof.ts";
import { isSling, shoot } from "./sling.ts";
import type { Flight, Shot } from "./sling.ts";
import { heave } from "./tug.ts";

// agent-default (not a user rule): 2027-01-02 — how far the list is pulled down before the cloud notices, before it runs after the first heading and takes hold of it, how far back up it lets go, and how far down it leans back the most.
const NOTICES_PX = 14;
const HOLDS_PX = 68;
const LETS_GO_PX = 48;
const TAUT_PX = 170;
const LEANS = 10;
const CLOUD = { width: 84, height: 71 };
const CLOUD_UNITS = 60;
const HOLDING = 0.92;
const IN_PX = { least: 30, most: 46 };
// agent-default (not a user rule): 2027-01-01 — how long the heading takes back to its place once the cloud lets go.
const DROPS_MS = 240;

type Place = { readonly x: number; readonly y: number; readonly size: number };

const within = (value: number) => Math.min(1, Math.max(0, value));

const transformAt = ({ x, y, size }: Place, tall = 1) =>
  `translate(${x - CLOUD.width / 2}px, ${y - CLOUD.height}px) scale(${size / Math.sqrt(tall)}, ${size * tall})`;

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
  const [face, setFace] = useState<"open" | "glad" | "winces">();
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
    // Scrolling with a mouse or a trackpad fires no event on release.
    let isHeld = true;
    let letGoAt = 0;
    let movedAt = 0;
    let pxPerMsUp = 0;
    let stopBouncing = () => {};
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
    const gaze = (x: number, y: number) => {
      place.style.setProperty("--look-x", `${x}`);
      place.style.setProperty("--look-y", `${y}`);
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
      gaze(0, 0);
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
      gaze(0, 1);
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
      gaze(0, 0);
      show("bar");
      then(flyHome(cloud, body, pose, from, transformAt(home)), comeToRest);
    };
    const letFly = (cloudOnIt?: Shot["cloud"]): Flight => {
      cancelAnimationFrame(watching);
      const from = pulled * leftAfter(performance.now() - letGoAt) - (hauling?.lifted() ?? 0);
      const shot = { pulled: Math.max(0, from) };
      const flight = shoot(cloudOnIt === undefined ? shot : { ...shot, cloud: cloudOnIt });
      hauling?.stop();
      hauling = undefined;
      stopBouncing();
      wrest(list);
      stopBouncing = bounce(list, flight);
      pulled = 0;
      return flight;
    };
    /** Has a cloud that stands at `at` burst when it is hit, pick up its pieces, and sulk on its way home. */
    const burstAt = (at: Place, { hitsAt, force }: Flight) => {
      doing = "flung";
      setFace("open");
      gaze(0, -1);
      show("bar");
      cloud.style.transform = transformAt(at);
      const eyes = body.querySelector(".look");
      if (eyes !== null) {
        widen(eyes, Math.max(1, hitsAt)).addEventListener("finish", () => {
          setFace("winces");
          gaze(0, 0);
          shut(eyes).addEventListener("finish", () => {
            setFace("open");
            gaze(1, 0);
          });
        });
      }
      const { left, top, width } = place.getBoundingClientRect();
      const middle = (CLOUD.height * (FOOT_Y - HEART.cy)) / CLOUD_UNITS;
      const room = {
        left: (at.x + left) / at.size,
        right: (width - at.x) / at.size,
        up: (at.y + top) / at.size - middle,
        down: middle,
      };
      const gathers = poof([...body.querySelectorAll(".puff")], force, room, hitsAt);
      if (gathers === undefined) {
        rest();
        return;
      }
      then(gathers, () => {
        stopMoving();
        setFace("open");
        gaze(0, 1);
        then(
          sulk(cloud, body, cloud.querySelector(":scope > .cross"), {
            from: transformAt(at),
            to: transformAt(home),
          }),
          comeToRest,
        );
      });
    };
    const fling = () => {
      const above = -transformOf(tugging.querySelector(".hauls")).f;
      const stands = transformOf(leans).multiply(transformOf(tugging.querySelector(".heaves")));
      let flight: Flight | undefined;
      leave(() => {
        flight = letFly({
          height: CLOUD.height * grip.size,
          above,
          stretched: Math.hypot(stands.c, stands.d),
          turned: (Math.atan2(stands.b, stands.a) * 180) / Math.PI,
          room: grip.y + place.getBoundingClientRect().top,
        });
      });
      if (flight === undefined) {
        return;
      }
      burstAt(grip, flight);
      ride(cloud, body, flight);
    };
    const sling = () => {
      switch (doing) {
        case "tugs":
          fling();
          return;
        case "chases":
          goHome();
          letFly();
          return;
        case "startled":
        case "waits": {
          const flight = letFly();
          stopMoving();
          burstAt(home, flight);
          squash(body, flight.hitsAt);
          return;
        }
        case "rests":
        case "home":
        case "flung":
          letFly();
      }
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
      const slings =
        !isStill && type === "touchend" && isSling(down(), pxPerMsUp, timeStamp - movedAt);
      if (slings) {
        sling();
      } else {
        look();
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
      stopBouncing();
      rest();
    };
  }, [scroller, isStill]);
  return (
    <div ref={ref} className="pulled" aria-hidden="true">
      <div>
        <div>
          <PuffyCloud mood={face ?? atRest} />
        </div>
        <svg className="alarm" viewBox="0 0 12 34">
          <path d="M6 5v13M6 29v0.01" />
        </svg>
        <svg className="cross" viewBox="0 0 24 24">
          <path d="M9 2.5V5.5Q9 9 5.5 9H2.5M15 2.5V5.5Q15 9 18.5 9H21.5M9 21.5V18.5Q9 15 5.5 15H2.5M15 21.5V18.5Q15 15 18.5 15H21.5" />
        </svg>
      </div>
    </div>
  );
}
