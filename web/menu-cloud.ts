import { spotOf } from "./flight.ts";
import { prefersReducedMotion } from "./held.tsx";

const SLIDE_ID = "menu-slide";

const cloudOf = (main: HTMLElement) => main.querySelector<HTMLElement>(":scope > .menu-cloud");

const screenOf = (main: HTMLElement) =>
  main.querySelector<HTMLElement>(":scope > .place:not([data-under])") ??
  main.querySelector<HTMLElement>(":scope > .list");

/** Stops any cross-place menu slide that is still running on `.list` or `.place`. */
export function cancelScreenSlide(main: HTMLElement): void {
  for (const screen of main.querySelectorAll<HTMLElement>(":scope > .place, :scope > .list")) {
    for (const animation of screen.getAnimations()) {
      if (animation.id === SLIDE_ID) {
        animation.cancel();
      }
    }
  }
}

/** Slides the newly shown screen back from the open-menu edge when a menu switch crosses Threads. */
export function slideScreenIn(main: HTMLElement): void {
  if (prefersReducedMotion()) {
    return;
  }
  const screen = screenOf(main);
  if (screen === null) {
    return;
  }
  cancelScreenSlide(main);
  const width = Math.min(window.innerWidth * 0.78, 320);
  const easing = getComputedStyle(main).getPropertyValue("--slide-ease").trim() || "ease-out";
  screen.animate([{ translate: `${width}px 0` }, { translate: "0px 0" }], {
    id: SLIDE_ID,
    duration: 240,
    easing,
  });
}

/**
 * Tells the menu's cloud where the screen on top has its own. One that looks over a card stays there: the menu's then
 * waits under the screen.
 */
function findHome(main: HTMLElement): void {
  const cloud = cloudOf(main);
  const screen = screenOf(main);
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
}

/** Has the menu's cloud stand in for that of the screen that moves aside, from the very place that has. */
export function letCloudOut(main: HTMLElement): void {
  const cloud = cloudOf(main);
  if (cloud === null || main.dataset["cloudOut"] !== undefined) {
    return;
  }
  cloud.style.transition = "none";
  cloud.style.setProperty("--menu-out", "0");
  findHome(main);
  // Read, so that the browser has it start from there.
  void getComputedStyle(cloud).translate;
  cloud.style.removeProperty("--menu-out");
  cloud.style.removeProperty("transition");
}

/** Has it go to where the screen now on top has its cloud, which is itself again once it is there. */
export async function takeCloudBack(main: HTMLElement): Promise<void> {
  if (main.dataset["cloudOut"] === undefined) {
    return;
  }
  findHome(main);
  const moves = [cloudOf(main), screenOf(main)].flatMap((one) => one?.getAnimations() ?? []);
  await Promise.allSettled(moves.map(({ finished }) => finished));
  if (main.dataset["menu"] === undefined && main.dataset["menuPeek"] === undefined) {
    delete main.dataset["cloudOut"];
  }
}
