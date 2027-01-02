// oxlint-disable unicorn/consistent-function-scoping -- The walk puts the function into a page as text, with all that it needs inside.

/**
 * Notes when the menu's amber dot or its cloud goes wrong, on its way to the menu and back: each frame it asks that
 * - nothing that goes with a finger has a motion of its own, which would run against it;
 * - the dot is there to see for as long as the screen is between the two, and lies on the cloud, the menu button or the
 *   menu, and not on what is read on the screen;
 * - what is missing of the cloud is where the card of Focus is;
 * and as the menu says that it begins and ends, and as a screen opens, before the next frame is drawn, that the dot
 * leaves from and lands on the one on the menu button of the screen on top, if that has one.
 */
export function watchDotFlights(window: Window): Set<string> {
  const { document } = window;
  // agent-default (not a user rule): 2026-12-31 — how far the flying dot may be from the screen's own as one takes over from the other.
  const APART_PX = 2;
  // agent-default (not a user rule): 2027-01-01 — between which shares of its way the dot is in sight, how small it may be, how far behind or ahead of the screen that moves by itself, how near the cloud or the button it still lies on them, and how far off the card's edge the cloud may be cut.
  const BETWEEN = [0.1, 0.85] as const;
  const SEEN_PX = 4;
  const APART_SHARE = 0.3;
  const NEAR_PX = 12;
  const CUT_PX = 3;
  const OWN = "[data-menu-button] > :is(i, .dot)";
  const found = new Set<string>();
  let wasOut = false;
  let wasFlying = false;
  let isWatching = false;

  const mainNow = () => document.querySelector<HTMLElement>("main");
  const dotOf = (main: HTMLElement) => main.querySelector<HTMLElement>(":scope > .menu-dot");
  const screenOf = (main: HTMLElement) =>
    main.querySelector<HTMLElement>(":scope > .place:not([data-under])") ??
    main.querySelector<HTMLElement>(":scope > .list");
  const flies = (dot: Element | null) =>
    dot?.checkVisibility({ visibilityProperty: true }) === true;
  /** Only where each thing first goes wrong, as it does so in every frame after that. */
  const note = (what: string, at = "") => {
    const text = `${document.location.pathname}: ${what}`;
    if (![...found].some((one) => one.startsWith(text))) {
      found.add(text + at);
    }
  };
  const centreOf = (one: Element) => {
    const { left, top, width, height } = one.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, isDrawn: width > 0 };
  };
  const overlap = (one: DOMRect, other: DOMRect, by = 0) =>
    one.left < other.right + by &&
    one.right > other.left - by &&
    one.top < other.bottom + by &&
    one.bottom > other.top - by;

  const lookAtCut = (main: HTMLElement, screen: HTMLElement) => {
    const cloud = main.querySelector<HTMLElement>(":scope > .menu-cloud");
    const card = screen.querySelector(".focus-card:not([inert])");
    if (cloud === null || card === null || main.dataset["cloudOut"] !== "over") {
      return;
    }
    const box = cloud.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    const isCut = cloud.hasAttribute("data-behind");
    // Chrome can begin the motions of the cloud and the screen a frame apart, so this asks while a finger moves both or neither moves.
    if ([card, screen].some((one) => one.getAnimations().length > 0) || !isCut) {
      return;
    }
    const [x = 0, y = 0] = (getComputedStyle(cloud).clipPath.split(",")[3] ?? "")
      .trim()
      .split(" ")
      .map(Number.parseFloat);
    const size = box.width / cloud.offsetWidth;
    const cut = { x: box.left + x * size, y: box.top + y * size };
    const isMissing = cut.x < box.right && cut.y < box.bottom;
    if (
      (isMissing || overlap(box, at)) &&
      (Math.abs(cut.x - at.left) > CUT_PX || Math.abs(cut.y - at.top) > CUT_PX)
    ) {
      note(
        "the cloud is cut beside the card",
        `: ${Math.round(cut.x)}, ${Math.round(cut.y)}, and the card is at ${Math.round(at.left)}, ${Math.round(at.top)}`,
      );
    }
  };

  /**
   * Runs `look` with the frame as it is drawn. The page moves the cut along with the card once the frame is laid out, by a
   * size it is told of; what is deeper in the page is told of its size only after that.
   */
  const onceDrawn = (shallow: HTMLElement, deeper: HTMLElement, look: () => void) => {
    const last = new ResizeObserver(() => {
      last.disconnect();
      look();
    });
    const first = new ResizeObserver(() => {
      first.disconnect();
      last.observe(deeper);
    });
    first.observe(shallow);
  };

  const lookAtFrame = () => {
    const main = mainNow();
    const screen = main === null ? null : screenOf(main);
    if (main?.dataset["cloudOut"] === undefined || screen === null) {
      isWatching = false;
      return;
    }
    window.requestAnimationFrame(lookAtFrame);
    if (main.dataset["over"] !== undefined) {
      return;
    }
    const dot = dotOf(main);
    if (main.dataset["menuPeek"] !== undefined) {
      const moving = main.querySelectorAll(
        ":scope > :is(.menu-cloud, .menu-dot, .place-menu), :scope > .place-menu .count[data-asks]",
      );
      for (const one of [...moving, screen]) {
        if (one.getAnimations().some((move) => "transitionProperty" in move)) {
          note(`${one.className} has a motion of its own under a finger`);
        }
      }
    }
    onceDrawn(main, screen, () => lookAtCut(main, screen));
    const width = main.querySelector<HTMLElement>(":scope > .place-menu")?.offsetWidth ?? 1;
    const on = screen.getBoundingClientRect();
    const out = (on.left - main.getBoundingClientRect().left) / width;
    const own = screen.querySelector(OWN);
    if (dot === null || !flies(dot)) {
      if (own !== null && !flies(own)) {
        note("the menu button's dot is hidden, and none flies");
      }
      return;
    }
    if (own !== null && flies(own)) {
      note("the dot flies, and the one on the menu button shows too");
    }
    const at = dot.getBoundingClientRect();
    const dotOut = Number(getComputedStyle(dot).getPropertyValue("--menu-out"));
    if (Math.abs(dotOut - out) > APART_SHARE) {
      note(
        "the dot goes another way than the screen",
        `: ${Math.round(dotOut * 100)}% with the screen ${Math.round(out * 100)}% aside`,
      );
    }
    if (dotOut > BETWEEN[0] && dotOut < BETWEEN[1] && at.width < SEEN_PX) {
      note(
        "the dot is too small to see",
        `: ${Math.round(at.width)} px wide with the screen ${Math.round(out * 100)}% aside`,
      );
    }
    const lain = [".menu-cloud", ".place-menu .count[data-asks]"].map((one) =>
      main.querySelector(one),
    );
    const isHeld = [...lain, screen.querySelector("[data-menu-button]")].some(
      (one) => one !== null && overlap(at, one.getBoundingClientRect(), NEAR_PX),
    );
    if (overlap(at, on) && Number(getComputedStyle(dot).zIndex) > 0 && !isHeld) {
      note("the dot is over the screen", `: at ${Math.round(at.left)}, ${Math.round(at.top)}`);
    }
  };

  const look = () => {
    const main = mainNow();
    const dot = main === null ? null : dotOf(main);
    const isOut = main?.dataset["cloudOut"] !== undefined;
    const isFlying = isOut && flies(dot);
    const begins = isOut && !wasOut && main?.dataset["menuPeek"] === undefined;
    const ends = !isOut && wasOut && wasFlying;
    const isOver = main?.dataset["over"] !== undefined;
    if (isOver && isFlying) {
      note("the dot flies over the screen that opened");
    } else if (main !== null && dot !== null && !isOver && (isFlying || ends)) {
      const own = screenOf(main)?.querySelector(OWN);
      const from = own ? centreOf(own) : undefined;
      if (from === undefined || !from.isDrawn) {
        note("the dot flies, and the menu button has none");
      } else if (begins || ends) {
        const at = centreOf(dot);
        const apart = Math.hypot(at.x - from.x, at.y - from.y);
        if (apart > APART_PX) {
          note(
            `the dot ${ends ? "lands" : "leaves"} ${Math.round(apart)} px from the one on the menu button`,
          );
        }
      }
    }
    wasOut = isOut;
    wasFlying = isFlying;
    if (isOut && !isWatching) {
      isWatching = true;
      window.requestAnimationFrame(lookAtFrame);
    }
  };
  new MutationObserver(look).observe(document, {
    subtree: true,
    attributeFilter: ["data-menu", "data-menu-peek", "data-cloud-out", "data-dot-out", "data-over"],
  });
  return found;
}
