import { BLINK, BLINK_MS } from "./cloud-acts.ts";
import { settleIn } from "./flight.ts";
import { prefersReducedMotion } from "./held.tsx";
import { endSlide } from "./hooks.ts";
import { hasJustBegun } from "./just-begun.ts";

const MENU_OUT = "--menu-out";
// agent-default (not a user rule): 2026-12-31 — Thomas picked "Puffs up" of four ways for the cloud to go to the menu. How far it swells past its size and settles there, and how soon before it is there the swell begins, are those of the mock-up he picked it in.
const PUFF = ["1 1", "1.17 1.12", "0.96 1.03", "1.03 0.99", "1 1"];
const PUFF_MS = 460;
const EARLY_MS = 60;
// agent-default (not a user rule): 2026-12-31 — how far its eyes go after the screen that leaves, in the units of its drawing, and how long after it is there it blinks.
const GLANCE = 3;
const BLINKS_AFTER_MS = 160;
const NEAR_PX = 90;
const FOOT = "50% 82%";

const cloudGeneration = new WeakMap<HTMLElement, number>();
const hiddenOf = new WeakMap<HTMLElement, { cloud?: Element; dot?: Element }>();
const cardObserverOf = new WeakMap<HTMLElement, ResizeObserver>();

function stopCardObserver(main: HTMLElement): void {
  cardObserverOf.get(main)?.disconnect();
  cardObserverOf.delete(main);
}

function setHidden(main: HTMLElement, kind: "cloud" | "dot", next: Element | undefined): void {
  let pair = hiddenOf.get(main);
  const previous = pair?.[kind];
  if (previous === next) {
    return;
  }
  previous?.removeAttribute("data-cloud-hidden");
  if (next !== undefined) {
    pair ??= {};
    hiddenOf.set(main, pair);
    pair[kind] = next;
    next.setAttribute("data-cloud-hidden", "");
  } else if (pair !== undefined) {
    delete pair[kind];
  }
}

function clearHidden(main: HTMLElement): void {
  setHidden(main, "cloud", undefined);
  setHidden(main, "dot", undefined);
}

function setPropIfChanged(element: HTMLElement, name: string, value: string): void {
  if (element.style.getPropertyValue(name) !== value) {
    element.style.setProperty(name, value);
  }
}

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

export function catchScreen(main: HTMLElement): void {
  const screen = screenOf(main);
  const isEntering = document.documentElement.dataset["nav"] !== undefined;
  endSlide();
  if (screen === null || !isEntering) {
    return;
  }
  // Chrome starts no transition from a value an animation held until then, so the screen is shown without one first.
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

const menuWayOf = (main: HTMLElement): CSSTransition | undefined => {
  const dot = dotOf(main);
  const cloud = cloudOf(main);
  return (
    (dot === null ? undefined : transitionOf(dot, MENU_OUT)) ??
    (cloud === null
      ? undefined
      : (transitionOf(cloud, "--cloud-way") ?? transitionOf(cloud, "translate")))
  );
};

const startShareOf = (main: HTMLElement, way: CSSTransition): number | undefined => {
  const effect = way.effect;
  if (isOfKeyframes(effect)) {
    const first = effect.getKeyframes()[0];
    const value = first?.[MENU_OUT] ?? first?.["--cloud-way"];
    if (value !== undefined) {
      return Number(value);
    }
  }
  return main.dataset["menu"] !== undefined ? 0 : 1;
};

const countOf = (main: HTMLElement) =>
  main.querySelector<HTMLElement>(":scope > .place-menu .count[data-asks]");

const COUNT_OPEN: Array<Keyframe> = [
  { scale: "0" },
  { scale: "0", offset: 0.84 },
  { scale: "1.06", offset: 0.95 },
  { scale: "1" },
];
const COUNT_CLOSE: Array<Keyframe> = [
  { scale: "1" },
  { scale: "1.06", offset: 0.05 },
  { scale: "0", offset: 0.16 },
  { scale: "0" },
];

function animateCount(main: HTMLElement, isOpening: boolean, duration = 240): void {
  const count = countOf(main);
  if (
    count === null ||
    main.dataset["menuPeek"] !== undefined ||
    main.dataset["menuCut"] !== undefined ||
    prefersReducedMotion() ||
    duration <= 0
  ) {
    return;
  }
  count.animate(isOpening ? COUNT_OPEN : COUNT_CLOSE, {
    duration,
    easing: "ease-out",
  });
}
export function goOnWithMenu(main: HTMLElement): void {
  const screen = screenOf(main);
  const menu = main.querySelector<HTMLElement>(":scope > .place-menu");
  endSlide();
  if (screen === null || menu === null) {
    return;
  }
  const way = menuWayOf(main);
  const from = way === undefined ? undefined : startShareOf(main, way);
  screen.style.transition = "none";
  if (from !== undefined) {
    screen.style.translate = `${from * menu.offsetWidth}px 0`;
  }
  void getComputedStyle(screen).translate;
  screen.style.removeProperty("transition");
  screen.style.removeProperty("translate");
  const move = transitionOf(screen, "translate");
  if (way !== undefined && move !== undefined) {
    // Chrome can take some frames to begin the motion of a screen that it just drew for the first time.
    way.ready.then(
      () => startWith(way, [move]),
      () => undefined,
    );
  }
}

type DotLayout = {
  readonly dot: HTMLElement | null;
  readonly to?: { readonly x: number; readonly y: number; readonly size: number };
  readonly from?: {
    readonly element: Element;
    readonly x: number;
    readonly y: number;
    readonly size: number;
    readonly ring: number;
  };
};

type HomeLayout = {
  readonly cloud: HTMLElement | null;
  readonly dot: DotLayout;
  readonly home?: {
    readonly element: Element;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly behind?: {
      readonly cardX: number;
      readonly cardY: number;
      readonly lookX: string;
      readonly lookY: string;
    };
  };
};

function measureDot(
  main: HTMLElement,
  screen: HTMLElement | null,
  screenRect: DOMRect | undefined,
): DotLayout {
  const dot = dotOf(main);
  if (dot === null) {
    return { dot: null };
  }
  const count = main.querySelector<HTMLElement>(":scope > .place-menu .count[data-asks]");
  const menu = count?.closest<HTMLElement>(".place-menu");
  const to =
    count && menu
      ? {
          x: menu.offsetLeft + count.offsetLeft + count.offsetWidth / 2,
          y: menu.offsetTop - menu.scrollTop + count.offsetTop + count.offsetHeight / 2,
          size: count.offsetHeight,
        }
      : undefined;
  const fromElement =
    screen?.querySelector<HTMLElement>("[data-menu-button] > :is(i, .dot)") ?? null;
  if (screen === null || screenRect === undefined || fromElement === null) {
    return { dot, ...(to !== undefined && { to }) };
  }
  const fromRect = fromElement.getBoundingClientRect();
  if (fromRect.width === 0) {
    return { dot, ...(to !== undefined && { to }) };
  }
  return {
    dot,
    ...(to !== undefined && { to }),
    from: {
      element: fromElement,
      x: screen.offsetLeft + (fromRect.left - screenRect.left) + fromRect.width / 2,
      y: screen.offsetTop + (fromRect.top - screenRect.top) + fromRect.width / 2,
      size: fromElement.clientWidth,
      ring: fromElement.clientLeft,
    },
  };
}

function applyDot(main: HTMLElement, layout: DotLayout, isCloudOut: boolean): void {
  const { dot, to, from } = layout;
  if (dot === null) {
    delete main.dataset["dotOut"];
    setHidden(main, "dot", undefined);
    return;
  }
  if (to !== undefined) {
    setPropIfChanged(dot, "--dot-to-x", `${to.x}px`);
    setPropIfChanged(dot, "--dot-to-y", `${to.y}px`);
    setPropIfChanged(dot, "--dot-to-size", String(to.size));
  }
  if (from === undefined) {
    delete main.dataset["dotOut"];
    setHidden(main, "dot", undefined);
    return;
  }
  if (main.dataset["dotOut"] !== "") {
    main.dataset["dotOut"] = "";
  }
  setHidden(main, "dot", isCloudOut ? from.element : undefined);
  setPropIfChanged(dot, "--dot-from-x", `${from.x}px`);
  setPropIfChanged(dot, "--dot-from-y", `${from.y}px`);
  setPropIfChanged(dot, "--dot-from-size", String(from.size));
  setPropIfChanged(dot, "--dot-ring", `${from.ring}px`);
}

function measureHome(main: HTMLElement): HomeLayout {
  const cloud = cloudOf(main);
  const screen = screenOf(main);
  const screenRect = screen?.getBoundingClientRect();
  const dot = measureDot(main, screen, screenRect);
  const homeElement = screen?.querySelector("[data-cloud-home]") ?? null;
  if (cloud === null || screen === null || screenRect === undefined || homeElement === null) {
    return { cloud, dot };
  }
  const homeRect = homeElement.getBoundingClientRect();
  if (homeRect.width === 0) {
    return { cloud, dot };
  }
  const { offsetLeft, offsetTop } = screen;
  const x = offsetLeft + (homeRect.left - screenRect.left);
  const y = offsetTop + (homeRect.top - screenRect.top);
  const card =
    homeElement.getAttribute("data-cloud-home") === "behind"
      ? screen.querySelector<HTMLElement>(".focus-card:not([inert])")
      : null;
  if (card === null) {
    return { cloud, dot, home: { element: homeElement, x, y, width: homeRect.width } };
  }
  const looks = getComputedStyle(homeElement);
  const at = card.getBoundingClientRect();
  return {
    cloud,
    dot,
    home: {
      element: homeElement,
      x,
      y,
      width: homeRect.width,
      behind: {
        cardX: offsetLeft + at.left - screenRect.left,
        cardY: offsetTop + at.top - screenRect.top,
        lookX: looks.getPropertyValue("--look-x") || "0",
        lookY: looks.getPropertyValue("--look-y") || "0",
      },
    },
  };
}

function applyHome(main: HTMLElement, layout: HomeLayout): void {
  const { cloud, dot, home } = layout;
  if (cloud === null || home === undefined) {
    if (main.dataset["cloudOut"] !== "under") {
      main.dataset["cloudOut"] = "under";
    }
    setHidden(main, "cloud", undefined);
    applyDot(main, dot, true);
    return;
  }
  if (main.dataset["cloudOut"] !== "over") {
    main.dataset["cloudOut"] = "over";
  }
  setHidden(main, "cloud", home.element);
  applyDot(main, dot, true);
  setPropIfChanged(cloud, "--home-x", `${home.x}px`);
  setPropIfChanged(cloud, "--home-y", `${home.y}px`);
  setPropIfChanged(cloud, "--home-width", String(home.width));
  const isBehind = home.behind !== undefined;
  if (cloud.hasAttribute("data-behind") !== isBehind) {
    cloud.toggleAttribute("data-behind", isBehind);
  }
  if (home.behind !== undefined) {
    setPropIfChanged(cloud, "--card-x", `${home.behind.cardX}px`);
    setPropIfChanged(cloud, "--card-y", `${home.behind.cardY}px`);
    setPropIfChanged(cloud, "--home-look-x", home.behind.lookX);
    setPropIfChanged(cloud, "--home-look-y", home.behind.lookY);
  } else {
    for (const name of ["--card-x", "--card-y", "--home-look-x", "--home-look-y"]) {
      if (cloud.style.getPropertyValue(name) !== "") {
        cloud.style.removeProperty(name);
      }
    }
  }
}

function findHome(main: HTMLElement): void {
  applyHome(main, measureHome(main));
}

function followCard(main: HTMLElement): void {
  stopCardObserver(main);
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
    const laidOut = new ResizeObserver(() => {
      laidOut.disconnect();
      if (main.dataset["cloudOut"] === "over" && isOnItsWay()) {
        findHome(main);
      }
    });
    cardObserverOf.set(main, laidOut);
    laidOut.observe(screen);
    requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}

const framesOf = (scales: ReadonlyArray<string>, origin?: string): Array<Keyframe> =>
  scales.map((scale) => ({ scale, ...(origin !== undefined && { transformOrigin: origin }) }));

export function puffUp(main: HTMLElement, wayMs?: number): void {
  const cloud = cloudOf(main);
  const drawing = cloud?.querySelector("svg");
  if (cloud === null || drawing === null || drawing === undefined || prefersReducedMotion()) {
    return;
  }
  const way =
    wayMs ??
    Math.max(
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

// Chrome reverses what its compositor moves, such as the screen, at once, but starts reversing a custom property,
// such as the dot's, only after the next frame it draws, which on a busy phone can be half the way later. What the
// compositor has yet to start can also begin a frame after the custom properties, such as when the page gets its
// height back meanwhile. Reversing mid-way would keep that lead.
function moveTogether(main: HTMLElement): number {
  const screen = screenOf(main);
  const cloud = cloudOf(main);
  const dot = dotOf(main);
  const screenMoves = screen?.getAnimations() ?? [];
  const cloudMoves = cloud?.getAnimations() ?? [];
  const dotMoves = dot?.getAnimations() ?? [];
  const menuMoves = main.querySelector<HTMLElement>(":scope > .place-menu")?.getAnimations() ?? [];
  const way = dotMoves.find(
    (move): move is CSSTransition =>
      "transitionProperty" in move && move.transitionProperty === MENU_OUT,
  );
  const duration = way?.effect?.getComputedTiming().duration;
  if (typeof duration === "number") {
    const move = screenMoves.find(
      (one): one is CSSTransition =>
        "transitionProperty" in one && one.transitionProperty === "translate",
    );
    if (move?.effect?.getComputedTiming().duration !== duration) {
      move?.effect?.updateTiming({ duration });
    }
  }
  const moves = [...screenMoves, ...cloudMoves, ...dotMoves, ...menuMoves];
  const waiting = moves.filter(({ pending }) => pending);
  const begun = moves.find(hasJustBegun);
  if (begun !== undefined) {
    startWith(begun, waiting);
  } else {
    const lead = screenMoves.find(({ pending }) => pending);
    lead?.ready.then(
      () => startWith(lead, waiting),
      // Turned or taken by a finger before it began, which has the others begin anew too.
      () => undefined,
    );
  }
  return Math.max(
    0,
    ...cloudMoves.map(({ effect, currentTime }) => {
      const ends = effect?.getComputedTiming().endTime;
      return typeof ends === "number" ? ends - Number(currentTime ?? 0) : 0;
    }),
  );
}
function startWith({ startTime }: Animation, moves: ReadonlyArray<Animation>): void {
  if (typeof startTime !== "number") {
    return;
  }
  for (const move of moves) {
    // Setting `startTime` on a cancelled animation would play it again.
    if (move.playState !== "idle" && move.startTime !== startTime) {
      move.startTime = startTime;
    }
  }
}

export function letCloudOut(main: HTMLElement): number {
  const cloud = cloudOf(main);
  if (cloud === null) {
    return 0;
  }
  if (main.dataset["cloudOut"] !== undefined) {
    findHome(main);
    return moveTogether(main);
  }
  nextGeneration(main);
  const layout = measureHome(main);
  const dot = layout.dot.dot;
  const both = [cloud, dot].filter((one) => one !== null);
  cloud.style.transitionDuration = "0s";
  dot?.style.setProperty("transition", "none");
  for (const one of both) {
    one.style.setProperty("--menu-out", "0");
  }
  applyHome(main, layout);
  for (const one of both) {
    // Reading the style makes the browser start the transition from here.
    void getComputedStyle(one).translate;
  }
  for (const one of both) {
    one.style.removeProperty("--menu-out");
    one.style.removeProperty("transition");
    one.style.removeProperty("transition-duration");
  }
  const way = moveTogether(main);
  animateCount(main, true, way || 240);
  followCard(main);
  return way;
}

/** The cloud and its dot go on to the button of a screen that took the place of its loading screen under them. */
export function meetLoadedScreen(main: HTMLElement): void {
  if (main.dataset["cloudOut"] !== undefined) {
    findHome(main);
    followCard(main);
  }
}

export async function takeCloudBack(main: HTMLElement): Promise<void> {
  if (main.dataset["cloudOut"] === undefined) {
    return;
  }
  const generation = nextGeneration(main);
  findHome(main);
  const way = moveTogether(main);
  animateCount(main, false, way || 240);
  followCard(main);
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
    stopCardObserver(main);
    clearHidden(main);
    const cloud = cloudOf(main);
    const home = screenOf(main)?.querySelector<HTMLElement>("[data-cloud-home]");
    if (cloud?.dataset["puffed"] !== undefined) {
      delete cloud.dataset["puffed"];
      if (home) {
        settleIn(home);
      }
    }
  }
}

export function putCloudBack(main: HTMLElement): void {
  nextGeneration(main);
  stopCardObserver(main);
  delete main.dataset["cloudOut"];
  clearHidden(main);
  delete cloudOf(main)?.dataset["puffed"];
}
