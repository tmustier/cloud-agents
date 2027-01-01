import { prefersReducedMotion } from "./held.tsx";
import { actOf } from "./juggling.ts";
import type { Act, Frame } from "./juggling.ts";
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
// agent-default (not a user rule): 2026-12-31 — within how long those blink and drift that have nothing longer to do.
const ALONE_MS = 4200;
// agent-default (not a user rule): 2026-12-31 — how soon after the last time clouds that only now show may begin.
const AGAIN_MS = 1500;
// agent-default (not a user rule): 2026-12-30 — how a cloud blinks and waves.
export const BLINK: Array<Keyframe> = [{ scale: "1 1" }, { scale: "1 0.1" }, { scale: "1 1" }];
export const BLINK_MS = 240;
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
const juggling = new WeakMap<Element, Array<Animation>>();
const drifted = new WeakMap<Element, { at: number; isRight: boolean }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let turn = 0;
let rests = true;
let restsSince = 0;

/** `--loops` is paused on what lies under another screen or is being measured. */
const shows = (cloud: Element) =>
  cloud.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
  getComputedStyle(cloud).getPropertyValue("--loops").trim() !== "paused";

function isInSight(part: Element): boolean {
  const cloud = part.closest(".small-cloud, .napping");
  if (cloud !== null && !cloud.hasAttribute("data-seen")) {
    return false;
  }
  if (!shows(part)) {
    return false;
  }
  const { top, bottom, left, right } = part.getBoundingClientRect();
  return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
}
const anyOf = <Kind>(all: ReadonlyArray<Kind>): Kind | undefined =>
  all[Math.floor(Math.random() * all.length)];

/**
 * Has a cloud at work lower its balls, juggle, catch and show them. Returns what moves, which is over once it holds
 * them again.
 */
export function juggle(cloud: Element, delay = 0): Array<Animation> {
  if (prefersReducedMotion()) {
    return [];
  }
  const sky = cloud.closest(".flyer");
  const place = sky === null ? -1 : [...(sky.parentElement?.children ?? [])].indexOf(sky);
  const roundMs = SKY_ROUND_MS[place] ?? ROUND_MS;
  const rounds = sky === null ? ROUNDS : SKY_ROUNDS;
  const act = acts.get(rounds) ?? actOf(rounds);
  acts.set(rounds, act);
  const duration = (act.long / 12) * roundMs;
  const moved: Array<[Element | null | undefined, Array<Frame> | undefined]> = [
    ...[...cloud.querySelectorAll(".balls > i")].map(
      (ball, which): [Element, Array<Frame> | undefined] => [ball, act.balls[which]],
    ),
    ...[...cloud.querySelectorAll(".paws > i")].map(
      (paw, which): [Element, Array<Frame> | undefined] => [paw, act.paws[which]],
    ),
    [cloud, act.body],
    [sky === null ? null : cloud.querySelector(".eyes"), act.eyes],
  ];
  stopJuggling(cloud);
  // Moves nothing: it ends when the cloud shows its balls, on the clock of the others, whatever their speed.
  const untilShown = cloud.animate(null, { duration: delay + (act.shows / 12) * roundMs });
  const parts = [
    ...moved.flatMap(([part, way]) =>
      part && way !== undefined ? [part.animate(way, { duration, delay })] : [],
    ),
    untilShown,
  ];
  juggling.set(cloud, parts);
  const isOn = () => juggling.get(cloud) === parts;
  void untilShown.finished.then(() => {
    if (isOn()) {
      cloud.setAttribute("data-tada", "");
    }
  }, never);
  void Promise.all(parts.map((part) => part.finished)).then(() => {
    if (isOn()) {
      juggling.delete(cloud);
      setTimeout(() => {
        if (!juggling.has(cloud)) {
          cloud.removeAttribute("data-tada");
        }
      }, GLAD_MS);
    }
  }, never);
  return parts;
}

function never(): void {}

/** Whether it has its balls in the air. */
export const isJuggling = (cloud: Element): boolean => juggling.has(cloud);

/** Has it go on as many times as fast. */
export function juggleAt(cloud: Element, rate: number): void {
  for (const part of juggling.get(cloud) ?? []) {
    part.updatePlaybackRate(rate);
  }
}

/** Ends what it does where it is, for one whose balls go elsewhere. */
export function stopJuggling(cloud: Element): void {
  const parts = juggling.get(cloud);
  juggling.delete(cloud);
  cloud.removeAttribute("data-tada");
  for (const part of parts ?? []) {
    part.cancel();
  }
}

const endOf = (one: Animation) => Number(one.effect?.getComputedTiming().endTime ?? 0);

function drift(flyer: HTMLElement, duration: number): Animation {
  const { at, isRight } = drifted.get(flyer) ?? { at: 0, isRight: Math.random() < 0.5 };
  const [least, most] = DRIFTS_PX;
  const ahead = at + (isRight ? DRIFT_PX : -DRIFT_PX);
  const turns = ahead > most || ahead < least;
  const next = { at: turns ? 2 * at - ahead : ahead, isRight: turns ? !isRight : isRight };
  drifted.set(flyer, next);
  flyer.style.setProperty("--drift", `${next.at}px`);
  return flyer.animate(
    [{ transform: `translateX(${at}px)` }, { transform: `translateX(${next.at}px)` }],
    { duration, easing: "ease-in-out" },
  );
}

/**
 * All clouds in sight do what they do, and rest once the last of it is over. It reads the page first and changes it
 * afterwards, as each read after a change has the browser lay the page out again.
 */
function act(): void {
  clearTimeout(timer);
  turn += 1;
  if (document.hidden || prefersReducedMotion()) {
    rests = true;
    return;
  }
  const clouds = [...document.querySelectorAll<HTMLElement>(SEEN)].filter(shows);
  const blinking = [...document.querySelectorAll(".blink")].filter(isInSight);
  const waving = anyOf([...document.querySelectorAll(".arm")].filter(isInSight));

  const others = clouds.filter((cloud) => cloud.matches("[data-pose], .napping"));
  for (const cloud of others) {
    cloud.setAttribute(ACTING, "");
  }
  const moving = clouds.flatMap((cloud) =>
    cloud.matches('.busy[data-face="busy"]')
      ? // One that was just tapped juggles already.
        (juggling.get(cloud) ?? juggle(cloud, Math.random() * APART_MS))
      : [],
  );
  moving.push(...others.flatMap((cloud) => cloud.getAnimations({ subtree: true })));
  const length = Math.max(ALONE_MS, ...moving.map(endOf));
  for (const flyer of clouds) {
    if (flyer.matches(".flyer:not([data-flying], [data-held])")) {
      moving.push(drift(flyer, length));
    }
  }
  for (const eyes of blinking) {
    moving.push(
      eyes.animate(BLINK, { duration: BLINK_MS, delay: Math.random() * (length - BLINK_MS) }),
    );
  }
  if (waving !== undefined) {
    moving.push(waving.animate(WAVE, WAVE_MS));
  }
  rests = false;
  const mine = turn;
  void Promise.allSettled(moving.map((one) => one.finished)).then(() => {
    if (turn === mine) {
      rest();
    }
  });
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
  turn += 1;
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
