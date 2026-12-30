import { prefersReducedMotion } from "./held.tsx";
import { actOf } from "./juggling.ts";
import type { Act } from "./juggling.ts";
import { ownerSignal } from "./owner.ts";

/**
 * All that the clouds do by themselves happens at the same moments, and nothing in between: iOS's compositor works
 * for as long as any animation exists, however small, and rests only when there is none
 * (`docs/battery/README.md`). So the clouds at work juggle, those that wait breathe, and all blink, wave and
 * drift together, and then keep still.
 */

// agent-default (not a user rule): 2026-12-31 — Thomas picked "Hold for 7 seconds" of 4, 7 and 12.
const HOLD_MS = 7000;
// agent-default (not a user rule): 2026-12-31 — how long a round takes in a list and for each cloud of the sky, and how many it juggles.
const ROUND_MS = 1200;
const SKY_ROUND_MS = [1700, 1600, 1800];
const ROUNDS = 2;
const SKY_ROUNDS = 1;
// agent-default (not a user rule): 2026-12-31 — how long it looks glad about its catch, and how far apart clouds begin, as no two jugglers are together.
const GLAD_MS = 1600;
const APART_MS = 180;
// agent-default (not a user rule): 2026-12-31 — how soon after the last time clouds that only now show may begin.
const AGAIN_MS = 1500;
// agent-default (not a user rule): 2026-12-30 — how a cloud blinks and waves.
const BLINK: Array<Keyframe> = [{ scale: "1 1" }, { scale: "1 0.1" }, { scale: "1 1" }];
const BLINK_MS = 240;
const WAVE: Array<Keyframe> = [0, -16, 16, -16, 16, 0].map((degrees) => ({
  rotate: `${degrees}deg`,
  easing: "ease-in-out",
}));
const WAVE_MS = 1700;
// agent-default (not a user rule): 2026-12-31 — how far a cloud of the sky drifts from its place, and how far at a time.
const DRIFTS_PX = [-8, 12] as const;
const DRIFT_PX = 7;

const ACTING = "data-acting";
const SEEN = ":is(.small-cloud, .napping)[data-seen], .flyer:has(> .small-cloud[data-seen])";

const acts = new Map<number, Act>();
type Juggling = {
  parts: Array<Animation>;
  /** When on the clock of its parts it shows its balls. */
  showsAt: number;
  glad?: ReturnType<typeof setTimeout>;
};
const juggling = new WeakMap<Element, Juggling>();
const drifted = new WeakMap<Element, { at: number; isRight: boolean }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let rests = true;
let restsSince = 0;

/** `--loops` is paused on what lies under another screen or is being measured. */
const shows = (cloud: Element) =>
  cloud.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
  getComputedStyle(cloud).getPropertyValue("--loops").trim() !== "paused";

function isInSight(part: Element): boolean {
  if (!shows(part)) {
    return false;
  }
  const { top, bottom, left, right } = part.getBoundingClientRect();
  return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
}
const anyOf = <Kind>(all: ReadonlyArray<Kind>): Kind | undefined =>
  all[Math.floor(Math.random() * all.length)];

function gladOnceItShows(cloud: Element, state: Juggling, rate: number): void {
  clearTimeout(state.glad);
  const [first] = state.parts;
  const now = Number(first?.currentTime ?? 0);
  if (now < state.showsAt) {
    state.glad = setTimeout(
      () => {
        if (juggling.get(cloud) === state) {
          cloud.setAttribute("data-tada", "");
        }
      },
      (state.showsAt - now) / rate,
    );
  }
}

/** Has a cloud at work lower its balls, juggle, catch and show them; returns how long that takes. */
export function juggle(cloud: Element, delay = 0): number {
  if (prefersReducedMotion()) {
    return 0;
  }
  const sky = cloud.closest(".flyer");
  const place = sky === null ? -1 : [...(sky.parentElement?.children ?? [])].indexOf(sky);
  const roundMs = SKY_ROUND_MS[place] ?? ROUND_MS;
  const rounds = sky === null ? ROUNDS : SKY_ROUNDS;
  const act = acts.get(rounds) ?? actOf(rounds);
  acts.set(rounds, act);
  const duration = (act.long / 12) * roundMs;
  const moved: Array<[Element | null | undefined, Array<Keyframe> | undefined]> = [
    ...[...cloud.querySelectorAll(".balls > i")].map(
      (ball, which): [Element, Array<Keyframe> | undefined] => [ball, act.balls[which]],
    ),
    ...[...cloud.querySelectorAll(".paws > i")].map(
      (paw, which): [Element, Array<Keyframe> | undefined] => [paw, act.paws[which]],
    ),
    [cloud, act.body],
    [sky === null ? null : cloud.querySelector(".eyes"), act.eyes],
  ];
  stopJuggling(cloud);
  const state: Juggling = {
    parts: moved.flatMap(([part, way]) =>
      part && way !== undefined ? [part.animate(way, { duration, delay })] : [],
    ),
    showsAt: delay + (act.shows / 12) * roundMs,
  };
  juggling.set(cloud, state);
  gladOnceItShows(cloud, state, 1);
  void Promise.all(state.parts.map((part) => part.finished)).then(
    () => {
      if (juggling.get(cloud) === state) {
        juggling.delete(cloud);
        setTimeout(() => {
          if (!juggling.has(cloud)) {
            cloud.removeAttribute("data-tada");
          }
        }, GLAD_MS);
      }
    },
    () => clearTimeout(state.glad),
  );
  return delay + duration;
}

/** Whether it has its balls in the air. */
export const isJuggling = (cloud: Element): boolean => juggling.has(cloud);

/** Has it go on as many times as fast. */
export function juggleAt(cloud: Element, rate: number): void {
  const state = juggling.get(cloud);
  if (state !== undefined) {
    for (const part of state.parts) {
      part.updatePlaybackRate(rate);
    }
    gladOnceItShows(cloud, state, rate);
  }
}

/** Ends what it does where it is, for one whose balls go elsewhere. */
export function stopJuggling(cloud: Element): void {
  const state = juggling.get(cloud);
  juggling.delete(cloud);
  clearTimeout(state?.glad);
  cloud.removeAttribute("data-tada");
  for (const part of state?.parts ?? []) {
    part.cancel();
  }
}

function drift(flyer: HTMLElement, duration: number): void {
  const { at, isRight } = drifted.get(flyer) ?? { at: 0, isRight: Math.random() < 0.5 };
  const [least, most] = DRIFTS_PX;
  const ahead = at + (isRight ? DRIFT_PX : -DRIFT_PX);
  const turns = ahead > most || ahead < least;
  const next = { at: turns ? 2 * at - ahead : ahead, isRight: turns ? !isRight : isRight };
  drifted.set(flyer, next);
  flyer.animate([{ transform: `translateX(${at}px)` }, { transform: `translateX(${next.at}px)` }], {
    duration,
    easing: "ease-in-out",
  });
  flyer.style.setProperty("--drift", `${next.at}px`);
}

function act(): void {
  clearTimeout(timer);
  if (document.hidden || prefersReducedMotion()) {
    rests = true;
    return;
  }
  const clouds = [...document.querySelectorAll<HTMLElement>(SEEN)].filter(shows);
  let longest = 0;
  for (const cloud of clouds) {
    if (cloud.matches(".flyer")) {
      continue;
    }
    const delay = Math.random() * APART_MS;
    if (cloud.matches(".busy")) {
      if (cloud.getAttribute("data-face") === "busy") {
        longest = Math.max(longest, juggle(cloud, delay));
      }
    } else if (cloud.matches("[data-pose], .napping")) {
      cloud.setAttribute(ACTING, "");
    }
  }
  const length = longest === 0 ? (actOf(ROUNDS).long / 12) * ROUND_MS : longest;
  for (const flyer of clouds) {
    if (flyer.matches(".flyer:not([data-flying], [data-held])")) {
      drift(flyer, length);
    }
  }
  for (const eyes of document.querySelectorAll(".blink")) {
    if (isInSight(eyes)) {
      eyes.animate(BLINK, { duration: BLINK_MS, delay: Math.random() * (length - BLINK_MS) });
    }
  }
  anyOf([...document.querySelectorAll(".arm")].filter(isInSight))?.animate(WAVE, WAVE_MS);
  rests = false;
  timer = setTimeout(rest, length);
}

function rest(): void {
  for (const cloud of document.querySelectorAll(`[${ACTING}]`)) {
    cloud.removeAttribute(ACTING);
  }
  rests = true;
  restsSince = performance.now();
  timer = setTimeout(blinkAndAct, HOLD_MS / 2);
}

/** One of them blinks half way, so that they don't stare. */
function blinkAndAct(): void {
  if (!document.hidden && !prefersReducedMotion()) {
    anyOf([...document.querySelectorAll(".blink")].filter(isInSight))?.animate(BLINK, BLINK_MS);
  }
  timer = setTimeout(act, HOLD_MS / 2);
}

/** Lets a cloud at work that only now shows begin without waiting for the others' time. */
export function cloudShows(): void {
  if (rests && performance.now() - restsSince > AGAIN_MS) {
    clearTimeout(timer);
    rests = false;
    timer = setTimeout(act, 60);
  }
}

function look(): void {
  clearTimeout(timer);
  rests = true;
  restsSince = 0;
  if (!document.hidden) {
    timer = setTimeout(act, 400);
  }
}

/** Starts the clouds' doings, which stop while the page is put away. */
export function startClouds(): void {
  document.addEventListener("visibilitychange", look, { signal: ownerSignal });
  ownerSignal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  look();
}
