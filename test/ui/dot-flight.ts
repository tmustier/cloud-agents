/** The amber dot of the menu that flies to Focus and back, wherever its look and its way are set. */
const FLYING = "main > .menu-dot";
/** The dot on a screen's menu button. */
const OWN = "[data-menu-button] > :is(i, .dot)";
// agent-default (not a user rule): 2026-12-31 — how far the flying dot may be from the screen's own as one takes over from the other.
const APART_PX = 2;

const centreOf = (one: Element) => {
  const { left, top, width, height } = one.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2, isDrawn: width > 0 };
};

/**
 * Notes when the dot flies over a screen that has none on its menu button or that opened over the places, or leaves or
 * lands beside the one it has. It looks as the menu says that it begins and ends and as a screen opens, before the next
 * frame is drawn.
 */
export function watchDotFlights(window: Window): Set<string> {
  const { document } = window;
  const found = new Set<string>();
  let wasOut = false;
  let wasFlying = false;
  const look = () => {
    const main = document.querySelector<HTMLElement>("main");
    const dot = document.querySelector(FLYING);
    const isOut = main?.dataset["cloudOut"] !== undefined;
    const isFlying = isOut && dot !== null && dot.checkVisibility({ visibilityProperty: true });
    const begins = isOut && !wasOut && main?.dataset["menuPeek"] === undefined;
    const ends = !isOut && wasOut && wasFlying;
    const isOver = main?.dataset["over"] !== undefined;
    if (isOver && isFlying) {
      found.add(`${document.location.pathname}: the dot flies over the screen that opened`);
    } else if (main !== null && dot !== null && !isOver && (isFlying || ends)) {
      const screen =
        main.querySelector(":scope > .place:not([data-under])") ??
        main.querySelector(":scope > .list");
      const own = screen?.querySelector(OWN);
      const from = own ? centreOf(own) : undefined;
      const { pathname } = document.location;
      if (from === undefined || !from.isDrawn) {
        found.add(`${pathname}: the dot flies, and the menu button has none`);
      } else if (begins || ends) {
        const at = centreOf(dot);
        const apart = Math.hypot(at.x - from.x, at.y - from.y);
        if (apart > APART_PX) {
          found.add(
            `${pathname}: the dot ${ends ? "lands" : "leaves"} ${Math.round(apart)} px from the one on the menu button`,
          );
        }
      }
    }
    wasOut = isOut;
    wasFlying = isFlying;
  };
  new MutationObserver(look).observe(document, {
    subtree: true,
    attributeFilter: ["data-menu", "data-menu-peek", "data-cloud-out", "data-over"],
  });
  return found;
}
