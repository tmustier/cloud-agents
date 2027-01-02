import { BLINK, BLINK_MS } from "./cloud-acts.ts";
import { spotOf } from "./flight.ts";
import { prefersReducedMotion } from "./held.tsx";
import { endSlide } from "./hooks.ts";
import { hasJustBegun } from "./just-begun.ts";

const MENU_OUT = "--menu-out";
// agent-default (not a user rule): 2026-12-31 — Thomas picked "Puffs up" of four ways for the cloud to go to the menu. How far it swells past its size and settles there, how it tucks itself in again, and how soon before it is there the swell begins, are those of the mock-up he picked it in.
const PUFF = ["1 1", "1.17 1.12", "0.96 1.03", "1.03 0.99", "1 1"];
const PUFF_MS = 460;
const TUCK = ["1 1", "0.86 1.1", "1.06 0.96", "1 1"];
const TUCK_MS = 260;
const EARLY_MS = 60;
// agent-default (not a user rule): 2026-12-31 — how far its eyes go after the screen that leaves, in the units of its drawing, and how long after it is there it blinks.
const GLANCE = 3;
const BLINKS_AFTER_MS = 160;
/** Nearer than this, its eyes turn less far towards what a finger is on. */
const NEAR_PX = 90;
const FOOT = "50% 82%";

const cloudGeneration = new WeakMap<HTMLElement, number>();

const nextGeneration = (main: HTMLElement): number => {
  const next = (cloudGeneration.get(main) ?? 0) + 1;
  cloudGeneration.set(main, next);
  return next;
};

const isFiniteAnimation = (animation: Animation): boolean =>
  animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY;

const cloudOf = (main: HTMLElement) => main.querySelector<HTMLElement>(":scope > .menu-cloud");

const dotOf = (main: HTMLElement) => main.querySelector<HTMLElement>(":scope > .menu-dot");

const screenOf = (main: HTMLElement) =>
  main.querySelector<HTMLElement>(":scope > .place:not([data-under])") ??
  main.querySelector<HTMLElement>(":scope > .list");

/** Ends the way in of a screen that still slides, for the menu or a finger to move it on from there. */
export function catchScreen(main: HTMLElement): void {
  const screen = screenOf(main);
  const isEntering = document.documentElement.dataset["nav"] !== undefined;
  endSlide();
  if (screen === null || !isEntering) {
    return;
  }
  // Chrome begins no transition from a property that an animation held until then, so the screen is seen without one first.
  screen.style.transition = "none";
  screen.style.translate = "0px 0";
  void getComputedStyle(screen).translate;
  screen.style.removeProperty("transition");
  screen.style.removeProperty("translate");
}

const transitionOf = (element: HTMLElement, property: string): CSSTransition | undefined =>
  element
    .getAnimations()
    .filter((move): move is CSSTransition => "transitionProperty" in move)
    .find((move) => move.transitionProperty === property);

const isOfKeyframes = (effect: AnimationEffect | null): effect is KeyframeEffect =>
  effect !== null && "getKeyframes" in effect;

/**
 * Has a screen that takes the place of another beside the menu be where that one was, and go on with the menu from there:
 * at its edge once it is open, and part of the way while it still opens or closes.
 */
export function goOnWithMenu(main: HTMLElement): void {
  const screen = screenOf(main);
  const menu = main.querySelector<HTMLElement>(":scope > .place-menu");
  endSlide();
  if (screen === null || menu === null) {
    return;
  }
  const way = transitionOf(menu, MENU_OUT);
  const effect = way?.effect ?? null;
  const from = isOfKeyframes(effect) ? effect.getKeyframes()[0]?.[MENU_OUT] : undefined;
  screen.style.transition = "none";
  if (from !== undefined) {
    screen.style.translate = `${Number(from) * menu.offsetWidth}px 0`;
  }
  void getComputedStyle(screen).translate;
  screen.style.removeProperty("transition");
  screen.style.removeProperty("translate");
  const move = transitionOf(screen, "translate");
  if (way !== undefined && move !== undefined) {
    // Chrome can take some frames to begin the motion of a screen that it just drew for the first time.
    way.ready.then(
      () => startWith(way, [move]),
      // Turned or taken by a finger before it began, which has the screen begin anew too.
      () => undefined,
    );
  }
}

/**
 * Tells the menu's dot where the count of Focus waits, and where it leaves the menu button of the screen on top. Focus
 * has none on its button, so there the count comes and goes without it.
 */
function placeDot(main: HTMLElement, screen: HTMLElement | null): void {
  const dot = dotOf(main);
  if (dot === null) {
    delete main.dataset["dotOut"];
    return;
  }
  const count = main.querySelector<HTMLElement>(":scope > .place-menu .count[data-asks]");
  const menu = count?.closest<HTMLElement>(".place-menu");
  if (count && menu) {
    const toX = menu.offsetLeft + count.offsetLeft + count.offsetWidth / 2;
    const toY = menu.offsetTop - menu.scrollTop + count.offsetTop + count.offsetHeight / 2;
    dot.style.setProperty("--dot-to-x", `${toX}px`);
    dot.style.setProperty("--dot-to-y", `${toY}px`);
    dot.style.setProperty("--dot-to-size", String(count.offsetHeight));
  }
  const from = screen?.querySelector("[data-menu-button] > :is(i, .dot)");
  const spot = from ? spotOf(from) : undefined;
  if (screen === null || !from || spot === undefined || spot.width === 0) {
    delete main.dataset["dotOut"];
    return;
  }
  main.dataset["dotOut"] = "";
  const ring = Number.parseFloat(getComputedStyle(from).borderTopWidth) || 0;
  dot.style.setProperty("--dot-from-x", `${screen.offsetLeft + spot.x + spot.width / 2}px`);
  dot.style.setProperty("--dot-from-y", `${screen.offsetTop + spot.y + spot.width / 2}px`);
  dot.style.setProperty("--dot-from-size", String(spot.width - 2 * ring));
  dot.style.setProperty("--dot-ring", `${ring}px`);
}

/**
 * Tells the menu's cloud where the screen on top has its own. One that looks over a card stays there: the menu's then
 * waits under the screen.
 */
function findHome(main: HTMLElement): void {
  const cloud = cloudOf(main);
  const screen = screenOf(main);
  placeDot(main, screen);
  const home = screen?.querySelector("[data-cloud-home]");
  const spot = home ? spotOf(home) : undefined;
  if (cloud === null || screen === null || spot === undefined || spot.width === 0) {
    if (main.dataset["cloudOut"] !== "under") {
      main.dataset["cloudOut"] = "under";
    }
    return;
  }
  const { offsetLeft, offsetTop } = screen;
  if (main.dataset["cloudOut"] !== "over") {
    main.dataset["cloudOut"] = "over";
  }
  cloud.style.setProperty("--home-x", `${offsetLeft + spot.x}px`);
  cloud.style.setProperty("--home-y", `${offsetTop + spot.y}px`);
  cloud.style.setProperty("--home-width", String(spot.width));
  const card =
    home?.getAttribute("data-cloud-home") === "behind"
      ? screen.querySelector<HTMLElement>(".focus-card:not([inert])")
      : null;
  const isBehind = card !== null && home !== undefined && home !== null;
  cloud.toggleAttribute("data-behind", isBehind);
  if (isBehind) {
    const looks = getComputedStyle(home);
    const on = screen.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    const cardX = offsetLeft + at.left - on.left;
    const cardY = offsetTop + at.top - on.top;
    cloud.style.setProperty("--card-x", `${cardX}px`);
    cloud.style.setProperty("--card-y", `${cardY}px`);
    cloud.style.setProperty("--home-look-x", looks.getPropertyValue("--look-x") || "0");
    cloud.style.setProperty("--home-look-y", looks.getPropertyValue("--look-y") || "0");
  } else {
    for (const name of ["--card-x", "--card-y", "--home-look-x", "--home-look-y"]) {
      cloud.style.removeProperty(name);
    }
  }
}

/**
 * Tells it again in every frame of the cloud's way to the menu or back, as the card of Focus can move meanwhile: once a
 * reply is left, the page's height, the bars that made way for it and the line that opens it each come back in their own time.
 */
function followCard(main: HTMLElement): void {
  const generation = cloudGeneration.get(main);
  const isOnItsWay = () =>
    cloudGeneration.get(main) === generation &&
    (main.dataset["menuPeek"] !== undefined ||
      cloudOf(main)?.getAnimations().some(isFiniteAnimation) === true);
  const follow = () => {
    const screen = screenOf(main);
    const isBehind = screen?.querySelector("[data-cloud-home='behind']") !== null;
    if (screen === null || !isBehind || !isOnItsWay()) {
      return;
    }
    // Told of a size only once the frame is laid out, and after Focus, which then has the card set off from where it was.
    const laidOut = new ResizeObserver(() => {
      laidOut.disconnect();
      if (main.dataset["cloudOut"] === "over" && isOnItsWay()) {
        findHome(main);
      }
    });
    laidOut.observe(screen);
    requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}

const framesOf = (scales: ReadonlyArray<string>, origin?: string): Array<Keyframe> =>
  scales.map((scale) => ({ scale, ...(origin !== undefined && { transformOrigin: origin }) }));

/** Has the menu's cloud swell past its size and settle as it gets to the menu, glance after the screen that leaves and blink. */
export function puffUp(main: HTMLElement): void {
  const cloud = cloudOf(main);
  const drawing = cloud?.querySelector("svg");
  if (cloud === null || drawing === null || drawing === undefined || prefersReducedMotion()) {
    return;
  }
  const way = Math.max(
    0,
    ...cloud.getAnimations().map(({ effect, currentTime }) => {
      const ends = effect?.getComputedTiming().endTime;
      return typeof ends === "number" ? ends - Number(currentTime ?? 0) : 0;
    }),
  );
  cloud.dataset["puffed"] = "";
  drawing.animate(framesOf(PUFF, FOOT), {
    duration: PUFF_MS,
    delay: Math.max(0, way - EARLY_MS),
    easing: "ease-out",
  });
  if (way > 0) {
    drawing
      .querySelector(".look")
      ?.animate([{ translate: "0 0" }, { translate: `${GLANCE}px 0` }, { translate: "0 0" }], {
        duration: way,
        composite: "add",
      });
  }
  drawing
    .querySelector(".blink")
    ?.animate(BLINK, { duration: BLINK_MS, delay: way + BLINKS_AFTER_MS });
}

/** Turns the eyes of the menu's cloud to the entry a finger is on, and back when it is on none. */
export function lookAt(main: HTMLElement | null, entry: HTMLElement | undefined): void {
  const cloud = main === null ? null : cloudOf(main);
  if (cloud === null) {
    return;
  }
  if (entry === undefined) {
    cloud.style.removeProperty("--look-x");
    cloud.style.removeProperty("--look-y");
    return;
  }
  const from = cloud.getBoundingClientRect();
  const to = entry.getBoundingClientRect();
  const by = {
    x: to.left + to.width / 2 - from.left - from.width / 2,
    y: to.top + to.height / 2 - from.top - from.height / 2,
  };
  const far = Math.max(Math.hypot(by.x, by.y), NEAR_PX);
  cloud.style.setProperty("--look-x", (by.x / far).toFixed(2));
  cloud.style.setProperty("--look-y", (by.y / far).toFixed(2));
}

/**
 * Has all that moves with the screen set off at the same time as it does. Chrome turns what its compositor moves, such as
 * the screen, back at once, but begins the turn of a custom property, such as the dot's, only after the next frame it
 * draws, which on a busy phone can be half the way later. What its compositor has yet to begin can also start a frame after
 * the custom properties do, such as when the page gets its height back meanwhile. A turn on the way would keep that lead.
 */
function moveTogether(main: HTMLElement): void {
  const screen = screenOf(main);
  takeAsLong(screen, main.querySelector<HTMLElement>(":scope > .place-menu"));
  const moves = [
    screen,
    cloudOf(main),
    dotOf(main),
    main.querySelector<HTMLElement>(":scope > .place-menu"),
  ].flatMap((one) => one?.getAnimations() ?? []);
  const waiting = moves.filter(({ pending }) => pending);
  const begun = moves.find(hasJustBegun);
  if (begun !== undefined) {
    startWith(begun, waiting);
    return;
  }
  const lead = screen?.getAnimations().find(({ pending }) => pending);
  lead?.ready.then(
    () => startWith(lead, waiting),
    // Turned or taken by a finger before it began, which has the others begin anew too.
    () => undefined,
  );
}

/**
 * Has a screen that came on the menu's way take as long as the menu. Chrome shortens a turn by how far the element itself
 * had come, which for such a screen is another way than the menu's.
 */
function takeAsLong(screen: HTMLElement | null, menu: HTMLElement | null): void {
  const move = screen === null ? undefined : transitionOf(screen, "translate");
  const way = menu === null ? undefined : transitionOf(menu, MENU_OUT);
  const duration = way?.effect?.getComputedTiming().duration;
  if (typeof duration === "number" && move?.effect?.getComputedTiming().duration !== duration) {
    move?.effect?.updateTiming({ duration });
  }
}

function startWith({ startTime }: Animation, moves: ReadonlyArray<Animation>): void {
  if (typeof startTime !== "number") {
    return;
  }
  for (const move of moves) {
    // A start time would have one that was cancelled run again.
    if (move.playState !== "idle" && move.startTime !== startTime) {
      move.startTime = startTime;
    }
  }
}

/** Has the menu's cloud stand in for that of the screen that moves aside, from the very place that has. */
export function letCloudOut(main: HTMLElement): void {
  const cloud = cloudOf(main);
  if (cloud === null) {
    return;
  }
  if (main.dataset["cloudOut"] !== undefined) {
    // What needs its owner may have come since the menu opened.
    placeDot(main, screenOf(main));
    moveTogether(main);
    return;
  }
  nextGeneration(main);
  const dot = dotOf(main);
  const both = [cloud, dot].filter((one) => one !== null);
  // Not `transition: none` for the cloud, which would also have it take presses at once, on its way over the menu's rows.
  cloud.style.transitionDuration = "0s";
  dot?.style.setProperty("transition", "none");
  for (const one of both) {
    one.style.setProperty("--menu-out", "0");
  }
  findHome(main);
  for (const one of both) {
    // Read, so that the browser has it start from there.
    void getComputedStyle(one).translate;
    one.style.removeProperty("--menu-out");
    one.style.removeProperty("transition");
    one.style.removeProperty("transition-duration");
  }
  moveTogether(main);
  followCard(main);
}

/** Has it go to where the screen now on top has its cloud, which is itself again once it is there. */
export async function takeCloudBack(main: HTMLElement): Promise<void> {
  if (main.dataset["cloudOut"] === undefined) {
    return;
  }
  const generation = nextGeneration(main);
  findHome(main);
  moveTogether(main);
  followCard(main);
  const moves = [cloudOf(main), dotOf(main), screenOf(main)]
    .flatMap((one) => one?.getAnimations() ?? [])
    .filter(isFiniteAnimation);
  await Promise.allSettled(moves.map(({ finished }) => finished));
  if (
    cloudGeneration.get(main) === generation &&
    main.dataset["menu"] === undefined &&
    main.dataset["menuPeek"] === undefined
  ) {
    delete main.dataset["cloudOut"];
    const cloud = cloudOf(main);
    const home = screenOf(main)?.querySelector("[data-cloud-home]");
    if (cloud?.dataset["puffed"] !== undefined) {
      delete cloud.dataset["puffed"];
      if (!prefersReducedMotion()) {
        home?.animate(framesOf(TUCK, FOOT), { duration: TUCK_MS, easing: "ease-out" });
      }
    }
  }
}

/** Has it be in its place without a flight there, as another screen lies over the one it was flying to. */
export function putCloudBack(main: HTMLElement): void {
  nextGeneration(main);
  delete main.dataset["cloudOut"];
  delete cloudOf(main)?.dataset["puffed"];
}
