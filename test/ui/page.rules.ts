import { always } from "@antithesishq/bombadil";
import type { ActionGenerator } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import { back, forward, reload, scroll } from "@antithesishq/bombadil/browser/defaults/actions";
import { TWO_PANES } from "../../web/panes.ts";
import { cutOffBox } from "./cut-off-box.ts";
import { noWayOut, strandedFocus, wrongScreen } from "./on-screen.ts";
import { watchDotFlights } from "./dot-flight.ts";
import { DEVICES } from "./devices.ts";
import { keyboardTop } from "./keyboard-top.ts";
import { links, OVERLAY, visit } from "./explore.ts";
import { leftMoving, swipe } from "./swipe.ts";
import { followFrames, onReaderInput } from "./frames.ts";
import { isFingerPress, resultOf } from "./press.ts";
import type { Press } from "./press.ts";

export * from "@antithesishq/bombadil/browser/defaults/properties";

declare global {
  interface Window {
    lastPress?: Press;
    lastPointerId?: number;
    shaking?: Set<string>;
    lostDots?: Set<string>;
    /** Of `iphone.js`. */
    heldClicks?: Set<string>;
    /** Of `iphone.js`: how often the page opened its share sheet. */
    shareSheets?: number;
    wrongSince?: Map<string, { path: string; at: number }>;
  }
}

const movesElement = (effect: AnimationEffect | null): effect is KeyframeEffect =>
  effect !== null && "target" in effect;

/** What the clouds do by themselves now and then (`web/cloud-acts.ts`), which is no sign that the page still settles. */
const CLOUDS = ".small-cloud, .napping, .flyer";
const isCloudsOwn = ({ effect }: Animation) =>
  movesElement(effect) && (effect.target?.closest(CLOUDS) ?? null) !== null;
const settles = (one: Animation) =>
  one.effect?.getComputedTiming().iterations !== Infinity && !isCloudsOwn(one);

const PRESSABLE = "button, a[href], summary, [role=option], [role=menuitem]";
const labelOf = (one: HTMLElement) =>
  (one.getAttribute("aria-label") ?? (one.innerText || one.className)).slice(0, 40);

/** Buttons that can be pressed, numbered among those with the same label. Bombadil replays by exact argument match:
 * even the same press on a screen sliding in can land a fraction of a pixel away in another run. */
function buttons(document: Document) {
  const counts = new Map<string, number>();
  return [...document.querySelectorAll<HTMLElement>(PRESSABLE)].flatMap((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    if (
      !button.contains(document.elementFromPoint(left + width / 2, top + height / 2)) ||
      button.matches("[target='_blank'], [download]") ||
      button.isContentEditable
    ) {
      return [];
    }
    const label = labelOf(button);
    const which = counts.get(label) ?? 0;
    counts.set(label, which + 1);
    return [{ button, label, which }];
  });
}

const plus = ".list .drags, .hold-new .new[aria-expanded=false]";

/**
 * Presses as a finger does: beside the middle, and sliding a little. The browser's own clicks land in the middle and
 * keep still, so they never found that the + took a slide for a drag.
 */
const fingerPress = registerCustomAction(
  "FingerPress",
  async (
    document,
    window,
    label: string,
    which: number,
    across: number,
    down: number,
    dx: number,
    dy: number,
    lift: string,
  ) => {
    // A device's files, microphone, voice and place, which a test browser has none of, its own dialog, and what may be where it leads already.
    const MOOT =
      ":disabled, [aria-disabled=true], [aria-pressed=true], [aria-current=page], [aria-selected=true], [inert] *, .call, .install, [aria-label='Attach files'], [aria-label='Download'], [aria-label='Share or save'], [aria-label='Share'], [href^='tel:'], [aria-label='Fit all places'], [aria-label='Show my location'], [aria-label='Dictate message'], [aria-label='Record voice message'], [aria-label='Refresh'], [aria-label='Read answer aloud']";
    // agent-default (not a user rule): 2026-12-28 — how far a finger slides before a browser makes no click of it.
    const TAP_PX = 10;
    // iOS 27 at times clicks this long after a finger landed and never says that it left, as Thomas's iPhone recorded on
    // 30 December 2026: `pointerdown`, `touchstart`, 410 ms later `mousedown` and `click`.
    const LOST_AFTER_MS = 362;
    delete window.lastPress;
    const wanted = buttons(document).find((one) => one.label === label && one.which === which);
    if (wanted === undefined) {
      return;
    }
    const { left, top, width, height } = wanted.button.getBoundingClientRect();
    const x = left + across * width;
    const y = top + down * height;
    const target = document.elementFromPoint(x, y);
    if (target === null || target.closest(PRESSABLE) !== wanted.button) {
      return;
    }
    const { button } = wanted;
    const where = `${location.pathname} at ${Math.round(x)}, ${Math.round(y)}: ${button.outerHTML.slice(0, 130)}`;
    const shown = () =>
      [
        location.href,
        document.fullscreenElement?.tagName,
        button.ariaLabel,
        ...[...button.querySelectorAll("img")].map(
          (image) => `${image.clientWidth}×${image.clientHeight}`,
        ),
        document.body.innerText,
        document.activeElement?.outerHTML.slice(0, 80),
        ...[...document.querySelectorAll("*")].map(
          (one) =>
            `${one.getAttribute("aria-expanded")} ${one.getAttribute("aria-pressed")} ${one.getAttribute("aria-selected")} ${one.getAttribute("aria-current")} ${one.hasAttribute("open")} ${one.hasAttribute("data-open")} ${Math.round(one.scrollTop)} ${Math.round(one.scrollLeft)}`,
        ),
        ...[...document.querySelectorAll("svg path")].map((one) => one.getAttribute("d")),
        ...[...document.querySelectorAll("iframe")].map((one) => one.src),
        ...[...document.querySelectorAll<HTMLImageElement>(".slippy-tiles img")].map(
          (tile) => tile.src,
        ),
        ...[...document.querySelectorAll<HTMLInputElement>("input, textarea")].map(
          (one) => one.value,
        ),
        window.shareSheets,
      ].join("|");
    const pointerId = (window.lastPointerId ?? 1) + 1;
    window.lastPointerId = pointerId;
    // Chrome releases implicit touch capture when the target disappears; dispatchEvent on a detached node never bubbles.
    const touch = (kind: string, atX: number, atY: number) =>
      (target.isConnected
        ? target
        : (document.elementFromPoint(atX, atY) ?? document)
      ).dispatchEvent(
        new PointerEvent(kind, {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId,
          pointerType: "touch",
          isPrimary: true,
          button: kind === "pointermove" ? -1 : 0,
          buttons: kind === "pointerup" ? 0 : 1,
          clientX: atX,
          clientY: atY,
        }),
      );
    const isPlus = button.matches(plus);
    const isMenuTap = button.matches("[data-menu-button]") && Math.hypot(dx, dy) < TAP_PX;
    const wasMenuOpen = document.querySelector<HTMLElement>("main")?.dataset["menu"] === "open";
    const isMoot =
      button.matches(MOOT) ||
      button.matches(".diff > [data-asks]:has(+ form.comment) > button.number");
    const before = shown();
    const moving = button.closest(".hero") ?? button;
    const previous = new Set(moving.getAnimations({ subtree: true }));
    const opacity = getComputedStyle(button).opacity;
    const textBefore = button.textContent;
    const labelBefore = button.ariaLabel;
    let changed = false;
    const labels = new MutationObserver((changes) => {
      changed ||=
        button.textContent !== textBefore ||
        button.ariaLabel !== labelBefore ||
        changes.some(
          ({ target, attributeName, oldValue }) =>
            target === button && attributeName === "aria-label" && oldValue !== labelBefore,
        );
    });
    labels.observe(button, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["aria-label"],
      attributeOldValue: true,
    });
    // Chrome can finish history.back() between the final poll and Bombadil's snapshot, or interrupt
    // the custom action for the navigation before it gets to record a result.
    const pressed: Press = {
      label,
      where,
      isMoot,
      address: location.href,
      observed: false,
      pushes: 0,
      plus: isPlus ? button : undefined,
      menu: isMenuTap ? { wasOpen: wasMenuOpen } : undefined,
    };
    window.lastPress = pressed;
    const count = (event: Event) => {
      if ("navigationType" in event && event.navigationType === "push") {
        pressed.pushes++;
      }
    };
    window.navigation.addEventListener("currententrychange", count);
    touch("pointerdown", x, y);
    for (const part of [0.25, 0.5, 0.75, 1]) {
      await new Promise((resolve) => {
        setTimeout(resolve, 12);
      });
      touch("pointermove", x + dx * part, y + dy * part);
    }
    if (lift === "lost") {
      await new Promise((resolve) => {
        setTimeout(resolve, LOST_AFTER_MS);
      });
    } else {
      touch("pointerup", x + dx, y + dy);
    }
    if (Math.hypot(dx, dy) < TAP_PX) {
      // What browsers make of a tap. WebKit activates <input type="checkbox" switch> with detail 0.
      const isSwitch = target.matches("input[type=checkbox][switch]");
      for (const kind of ["mousedown", "mouseup", "click"]) {
        target.dispatchEvent(
          new MouseEvent(kind, {
            bubbles: true,
            cancelable: true,
            composed: true,
            detail: kind === "click" && isSwitch ? 0 : 1,
          }),
        );
      }
    }
    const heard = () =>
      changed ||
      (button.matches(":disabled") && getComputedStyle(button).opacity !== opacity) ||
      moving
        .getAnimations({ subtree: true })
        .some(
          (animation) =>
            !previous.has(animation) &&
            animation.playState === "running" &&
            settles(animation) &&
            !("transitionProperty" in animation),
        ) ||
      shown() !== before;
    const from = performance.now();
    while (!isMoot && !heard() && performance.now() - from < 1000) {
      await new Promise((resolve) => {
        setTimeout(resolve, 30);
      });
    }
    window.navigation.removeEventListener("currententrychange", count);
    labels.disconnect();
    pressed.observed = heard();
  },
);

const pressable = extract(({ document }) =>
  buttons(document).map(({ button, label, which }) => ({
    label,
    which,
    isPlus: button.matches(plus),
    isMenu: button.matches("[data-menu-button]"),
  })),
);

const PLACES = [
  { x: 0.5, y: 0.5 },
  { x: 0.2, y: 0.75 },
  { x: 0.85, y: 0.85 },
];
const SLIDES = [
  { x: 0, y: 0 },
  { x: 4, y: -5 },
  { x: 9, y: 12 },
  { x: -14, y: 6 },
];
/** Sliding from the + shows the projects, so it has to tell that from a press that slid. A slide anywhere else is a scroll. */
const STILL = SLIDES.slice(0, 1);
const MENU_TAPS = SLIDES.slice(0, 2);

const tried = new Set<string>();
const fresh: ActionGenerator<ActionTemplate> = actions(() => {
  const previous = press.current;
  if (previous !== null) {
    tried.add(`${previous.where.split(" at ")[0]}: ${previous.label}`);
  }
  const [here] = visit.current.path.split("#");
  return pressable.current
    .filter(({ label }) => !tried.has(`${here}: ${label}`))
    .map(({ label, which }) => fingerPress(label, which, 0.5, 0.5, 0, 0, "heard"));
});

const presses: ActionGenerator<ActionTemplate> = actions(() =>
  pressable.current.flatMap(({ label, which, isPlus, isMenu }) => [
    ...PLACES.flatMap((place) =>
      (isPlus ? SLIDES : isMenu ? MENU_TAPS : STILL).map((slide) =>
        fingerPress(label, which, place.x, place.y, slide.x, slide.y, "heard"),
      ),
    ),
    fingerPress(label, which, 0.5, 0.5, 0, 0, "lost"),
  ]),
);

const lift = registerCustomAction(
  "FingerSwipe",
  (document, window, x: number, y: number, dx: number, dy: number, ms: number) =>
    swipe(document, window, x, y, dx, dy, ms, "lift"),
);
const interrupt = registerCustomAction("InterruptSwipe", swipe);

const interrupted = extract(({ document, lastAction }) => {
  if (
    lastAction === null ||
    typeof lastAction !== "object" ||
    !("Custom" in lastAction) ||
    !["FingerSwipe", "InterruptSwipe"].includes(lastAction.Custom.name)
  ) {
    return [];
  }
  return leftMoving(document);
});

/** A notification can take the page away before its swipe hears touchcancel. */
export const aSwipeLetsGo = always(() => interrupted.current.length === 0);

const isReachable = (one: Element) => {
  const { left, top, width, height } = one.getBoundingClientRect();
  return one.contains(one.ownerDocument.elementFromPoint(left + width / 2, top + height / 2));
};

const WRITTEN =
  "textarea, input:is([type=text], [type=search], :not([type])), [contenteditable=true]";

/** Puts the caret in a field, which brings up a phone's keyboard. */
const fingerWrite = registerCustomAction("FingerWrite", (document, _window, which: number) => {
  document.querySelectorAll<HTMLElement>(WRITTEN)[which]?.focus({ preventScroll: true });
  return Promise.resolve();
});

const writeWords = registerCustomAction(
  "WriteWords",
  async (document, _window, which: number, text: string) => {
    const field = document.querySelectorAll<HTMLElement>(WRITTEN)[which];
    if (field !== undefined && isReachable(field)) {
      field.focus({ preventScroll: true });
      if (field === document.activeElement) {
        document.execCommand("insertText", false, text);
        await new Promise(requestAnimationFrame);
      }
    }
  },
);

const writable = extract(({ document }) =>
  [...document.querySelectorAll<HTMLElement>(WRITTEN)].flatMap((field, which) =>
    isReachable(field) && !field.matches(":disabled, [readonly], .keyboard-hold") ? [which] : [],
  ),
);

const SWIPED = [
  { dx: 0, dy: -90, ms: 100 },
  { dx: 0, dy: 90, ms: 100 },
  { dx: 0, dy: -60, ms: 400 },
  { dx: 60, dy: -80, ms: 100 },
  { dx: -140, dy: 0, ms: 120 },
  { dx: 140, dy: 0, ms: 120 },
];
const swipes: ActionGenerator<ActionTemplate> = actions(() =>
  [0.08, 0.35, 0.6, 0.9].flatMap((down) =>
    [0.25, 0.7].flatMap((across) => SWIPED.map(({ dx, dy, ms }) => lift(across, down, dx, dy, ms))),
  ),
);

const interruptions: ActionGenerator<ActionTemplate> = actions(() => [
  interrupt(0.25, 0.35, 120, 0, 120, "notification"),
  interrupt(0.25, 0.35, 120, 0, 120, "cancel"),
  interrupt(0.7, 0.6, -140, 0, 120, "cancel"),
  interrupt(0.25, 0.6, 140, 0, 120, "return"),
]);

/** Leaves the page alone, so that what the last action set off can be seen through. */
const rest = registerCustomAction("Rest", async () => {
  await new Promise((resolve) => {
    setTimeout(resolve, 700);
  });
});

const writing: ActionGenerator<ActionTemplate> = actions(() =>
  writable.current.flatMap((which) => [
    fingerWrite(which),
    writeWords(which, "rain"),
    writeWords(which, " café 🦦"),
  ]),
);

const opening = extract(
  ({ document }) =>
    document.querySelector("#opening") !== null ||
    [...document.querySelectorAll("dialog[open], [role=dialog]")].some((dialog) =>
      dialog
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        ),
    ),
);

const retiringIn = (document: Document) =>
  document.querySelector("dialog[open][inert], [role=dialog][inert]")?.outerHTML.slice(0, 140) ??
  null;
const retiring = extract(({ document }) => retiringIn(document));

const touchWidth = extract(({ window }) =>
  window.matchMedia("(pointer: coarse)").matches ? window.innerWidth : null,
);
/** From an upright iPhone to its side or to the shape of another device, and back. */
const turn: ActionGenerator<ActionTemplate> = actions(() => {
  if (touchWidth.current === null) {
    return [];
  }
  const [phone, ...others] = DEVICES;
  return (touchWidth.current === phone?.width ? others : [phone]).flatMap((one) =>
    one === undefined ? [] : [{ SetViewport: { width: one.width, height: one.height } }],
  );
});

// agent-default (not a user rule): 2026-12-30 — favour untried controls over repeats; leave time between expensive reloads.
export const useThePage = weighted([
  [12, presses],
  [20, fresh],
  [5, links],
  [5, scroll],
  [5, swipes],
  [2, interruptions],
  [4, writing],
  [2, actions(() => [rest()])],
  [5, back],
  [2, forward],
  [2, turn],
  [1, reload],
  [
    1,
    actions(() =>
      (opening.current || retiring.current !== null) && pressable.current.length === 0
        ? ["Wait"]
        : [],
    ),
  ],
]);

// agent-default (not a user rule): 2026-12-30 — let slides, modal exits and route loads finish, as for a retiring dialog.
const SETTLE_MS = 1000;
/**
 * What is wrong, once the same address has had it that long. The page's own clock tells, not the time to the next look:
 * a slow swipe takes a second by itself, and a quick walk passes several addresses before any of them has slid in.
 */
function lasting(window: Window, rule: string, problem: string | null): string | null {
  const { pathname: path } = window.location;
  const now = window.performance.now();
  window.wrongSince ??= new Map();
  const known = window.wrongSince.get(rule);
  if (problem === null) {
    window.wrongSince.delete(rule);
    return null;
  }
  if (known?.path !== path) {
    window.wrongSince.set(rule, { path, at: now });
    return null;
  }
  return now - known.at > SETTLE_MS ? problem : null;
}

const trapped = extract(({ document, window }) => {
  const dialog = retiringIn(document);
  const traps = dialog !== null && buttons(document).length === 0;
  return lasting(window, "trapped", traps ? dialog : null);
});
/** A popover can still block the screen one frame after its shrinking animation has finished. */
export const aDialogLetsGo = always(() => trapped.current === null);

const mismatch = extract(({ document, window }) =>
  lasting(window, "mismatch", wrongScreen(document, window)),
);
const stuck = extract(({ document, window }) =>
  lasting(window, "stuck", noWayOut(document, window)),
);
const behind = extract(({ document, window }) =>
  lasting(window, "behind", strandedFocus(document)),
);

export const theScreenMatchesItsAddress = always(() => mismatch.current === null);
export const thereIsAWayBack = always(() => stuck.current === null);
export const focusIsNotBehindADialog = always(() => behind.current === null);

const hiddenModal = extract(({ document }) =>
  [...document.querySelectorAll("dialog:modal")].flatMap((dialog) =>
    dialog.getClientRects().length === 0
      ? [`${document.location.pathname}: ${dialog.outerHTML.slice(0, 140)}`]
      : [],
  ),
);

/** A modal in the hidden chat made even Cancel unreachable on the phone's Desktop. */
export const aModalCanBeSeen = always(() => hiddenModal.current.length === 0);

const press = extract(({ document, lastAction, window }) =>
  resultOf(
    lastAction,
    window.lastPress,
    window.location,
    document.querySelector<HTMLElement>("main")?.dataset["menu"] === "open",
  ),
);

const extraEntries = extract(({ lastAction, window }) => {
  return isFingerPress(lastAction) ? (window.lastPress?.pushes ?? 0) : 0;
});

/** A single press adding two history entries strands Back on the screen it just left. */
export const aPressAddsAtMostOneStep = always(() => extraEntries.current <= 1);

/** Thomas, 28 December 2026: "the + to create chat button is not working (hit box)?" */
export const plusStartsAnAgent = always(() => (press.current?.plusLedTo ?? "/new") === "/new");

/** Thomas, 30 December 2026: "in both focus and home, clicking the top left button/iconfails to open the menu." */
export const menuButtonTogglesTheMenu = always(() => press.current?.menuToggled ?? true);

/** An ordinary expectation: whatever is pressed shows that it was. */
export const aPressIsHeard = always(
  () => press.current === null || press.current.isMoot || press.current.isHeard,
);

/** The buttons that float over what scrolls, and what scrolls itself, where something else would take their presses. */
const covered = extract(({ document, window }) => {
  const FLOATING = ".bar button, .dock button, button.new, .chat > .scroll";
  const OVER =
    "dialog[open], [role=dialog], [role=listbox], [role=menu], .sheet, :popover-open, main[data-menu], .agent-plan > [data-open], .topics-list[data-open]";
  if (document.querySelector(OVER) !== null) {
    return [];
  }
  const hasChatOver = document.querySelector("main[data-inside]") !== null;
  const keyboardTop = document.querySelector("main")?.getBoundingClientRect().bottom ?? Infinity;
  return [...document.querySelectorAll<HTMLElement>(FLOATING)].flatMap((one) => {
    const { left, top, width, height } = one.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;
    const isShown =
      width > 0 &&
      x > 0 &&
      y > 0 &&
      x < window.innerWidth &&
      y < window.innerHeight &&
      one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      one.closest("[inert]") === null;
    const row = one.closest(".filters, .tabs, .steps")?.getBoundingClientRect();
    const isPushedOut =
      row !== undefined && (x < row.left || x > row.right || y < row.top || y > row.bottom);
    const isBehind = hasChatOver && one.closest(".list") !== null;
    let isMoving = false;
    for (let up: Element | null = one; up !== null; up = up.parentElement) {
      isMoving ||= up.getAnimations().length > 0;
    }
    if (isShown && !isPushedOut && !isMoving && one.closest(".dock") !== null && y > keyboardTop) {
      return [`${one.getAttribute("aria-label") ?? one.className} under the keyboard`];
    }
    const hit = document.elementFromPoint(x, y);
    const isPassing = one.matches(".scroll") && hit?.closest(".toast") !== null;
    const besideArrow =
      one.matches(".scroll") &&
      hit !== null &&
      hit.closest(".to-end[data-visible]") !== null &&
      [x - width / 4, x + width / 4].every((at) => one.contains(document.elementFromPoint(at, y)));
    return !isShown ||
      isPushedOut ||
      isBehind ||
      isMoving ||
      isPassing ||
      besideArrow ||
      hit === null ||
      one.contains(hit)
      ? []
      : [`${one.getAttribute("aria-label") ?? one.className} under ${hit.outerHTML.slice(0, 90)}`];
  });
});

/** 28 December 2026: headings lay over the +, a map's buttons over the ring, and an invisible one over a whole chat. */
export const nothingCoversTheControls = always(() => covered.current.length === 0);

const lostBox = extract(({ document }) =>
  document.documentElement.style.getPropertyValue("--page-height") === "" ? null : cutOffBox(),
);

/** 31 December 2026: Reply on a long Focus card put the box under the end of the card, out of sight. */
export const theBoxWrittenInIsSeen = always(() => lostBox.current === null);

/** What lies over the page and reaches under the keyboard that came for something in it. */
const sunkenSurface = extract(({ document, window }) => {
  const { activeElement: field } = document;
  const room = keyboardTop(window);
  const surface =
    field?.matches(WRITTEN) === true
      ? field.closest("dialog[open], [role=dialog], :popover-open")
      : null;
  if (surface === null) {
    return null;
  }
  for (let up: Element | null = surface; up !== null; up = up.parentElement) {
    if (up.getAnimations().some(({ playState }) => playState === "running")) {
      return null;
    }
  }
  const { bottom } = surface.getBoundingClientRect();
  return bottom > room + 1
    ? `${document.location.pathname}: ${surface.ariaLabel ?? surface.className} ends at ${Math.round(bottom)}, the keyboard is at ${room}`
    : null;
});

/** Thomas, 1 January 2027: "there should not be a situation where pulling up the keyboard obscures an input box". */
export const whatIsWrittenOnEndsAboveTheKeyboard = always(() => sunkenSurface.current === null);

/** What sticks out of what scrolls, except in rows made to be pushed sideways. */
const sticksOut = extract(({ document }) =>
  [...document.querySelectorAll(".chat > .scroll, .list > .scroll, .sheet, .plan")].flatMap(
    (scroller) => {
      if (scroller.clientWidth === 0 || scroller.scrollWidth <= scroller.clientWidth + 1) {
        return [];
      }
      const edge = scroller.getBoundingClientRect().right + 1;
      const isCutOff = (one: Element) => {
        for (let up = one.parentElement; up !== null && up !== scroller; up = up.parentElement) {
          if (getComputedStyle(up).overflowX !== "visible") {
            return true;
          }
        }
        return false;
      };
      const wide = [...scroller.querySelectorAll("*")].filter(
        (one) =>
          (one.getBoundingClientRect().right > edge ||
            (one.scrollWidth > one.clientWidth + 1 &&
              getComputedStyle(one).overflowX === "visible")) &&
          !isCutOff(one),
      );
      const by = wide.at(-1) ?? scroller;
      return [
        `${scroller.className}, ${scroller.scrollWidth} px in ${scroller.clientWidth}: ${by.outerHTML.slice(0, 160)}`,
      ];
    },
  ),
);

/** 28 December 2026: an agent's name ran off the side of the phone. */
export const nothingRunsOffTheSide = always(() => sticksOut.current.length === 0);

const hiddenAnswer = extract(({ document }) =>
  [...document.querySelectorAll(".questions .question")].some((question) => {
    const input = question.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      ".own-words :is(input, textarea)",
    );
    if (input === null) {
      return false;
    }
    const send = question.querySelector<HTMLButtonElement>(".own-words button");
    const takesSeveral = question.matches("[data-several], :has([data-several])");
    return (
      (!takesSeveral && question.querySelector('[aria-pressed="true"]') !== null) ||
      (send !== null && send.disabled !== (input.value.trim() === ""))
    );
  }),
);

export const anAnswerIsWhatYouSee = always(() => !hiddenAnswer.current);
const middleOf = (one: Element) => {
  const { left, width } = one.getBoundingClientRect();
  return Math.round(left + width / 2);
};

const startOf = (one: Element) => {
  const range = one.ownerDocument.createRange();
  range.selectNodeContents(one);
  return Math.round(range.getBoundingClientRect().left);
};

/** Rows and headings of the list that stand elsewhere than the first of their kind, unless a finger pushes them. */
const outOfLine = extract(({ document }) => {
  const list = document.querySelector(".list > .scroll");
  if (list === null || list.getBoundingClientRect().width === 0) {
    return [];
  }
  const isMoving = document.getAnimations().some(settles);
  if (isMoving) {
    return [];
  }
  const off = (kind: string, selector: string, place: (one: Element) => number) => {
    const all = [...list.querySelectorAll(selector)].filter(
      (one) =>
        one.checkVisibility() && one.closest("[data-open], :has(> .behind), .approval") === null,
    );
    const [first] = all;
    return first === undefined
      ? []
      : all.flatMap((one) =>
          Math.abs(place(one) - place(first)) > 1
            ? [
                `${kind} of ${one.parentElement?.textContent?.slice(0, 40)}: ${place(one)}, not ${place(first)} as ${first.closest(".row, .head")?.textContent?.slice(0, 40)}`,
              ]
            : [],
        );
  };
  return [
    ...off("mark", ".group .sign:last-child, .row > a > .sign", middleOf),
    ...off("text", ".group h2 button, .group > ul > li > .row > a > .name", startOf),
  ];
});

/** Thomas, 28 December 2026: "we have inconsistencies in alignment/form between similar rows". */
export const similarRowsLineUp = always(() => outOfLine.current.length === 0);

const overlappedLines = extract(({ document }) => {
  const list = document.querySelector(".list > .scroll");
  if (list === null || list.getBoundingClientRect().width === 0) {
    return [];
  }
  return [...list.querySelectorAll<HTMLElement>(".row > a")].flatMap((link) => {
    if (!link.checkVisibility()) {
      return [];
    }
    const name = link.querySelector<HTMLElement>(".name");
    const line = link.querySelector<HTMLElement>(".line");
    if (name === null || line === null) {
      return [];
    }
    const nameRect = name.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    return lineRect.top < nameRect.bottom - 1
      ? [
          `${name.textContent?.slice(0, 40)}: line top ${Math.round(lineRect.top)} < name bottom ${Math.round(nameRect.bottom)}`,
        ]
      : [];
  });
});

/** Thomas, 30 December 2026: two-line question overlapped the agent name after narrowing on iOS Safari. */
export const rowLinesStayBelowNames = always(() => overlappedLines.current.length === 0);

const BEHIND = `main[data-inside], ${OVERLAY}`;

const plusOverRow = extract(({ document }) => {
  const plus = document.querySelector(".list .hold-new > button.new");
  const list = document.querySelector(".list > .scroll");
  // Nobody reads the list behind a chat or a dialog, and the keyboard of Search leaves it a fraction of its room.
  if (plus === null || list === null || document.querySelector(BEHIND) !== null) {
    return false;
  }
  if (list.querySelector(".row[data-open]:not([data-flip-ghost] *)") !== null) {
    return true;
  }
  if (list.scrollTop + list.clientHeight < list.scrollHeight - 1) {
    return false;
  }
  if (list.getAnimations({ subtree: true }).some(settles)) {
    return false;
  }
  const bottom = plus.getBoundingClientRect().top;
  return [...list.querySelectorAll(".row, .sweep")].some(
    (row) => row.checkVisibility() && row.getBoundingClientRect().bottom > bottom,
  );
});

export const lastRowClearsThePlus = always(() => !plusOverRow.current);

const juggling = extract(
  ({ document }) =>
    [...document.querySelectorAll(".chat .rows .busy")].filter(
      (one) =>
        one.checkVisibility() && one.closest(".fold .subs, .reveal:not([data-open])") === null,
    ).length,
);

/** Thomas, 29 December 2026, of three in one chat: "lotta clouds". */
export const onlyTheChatsOwnAgentJuggles = always(() => juggling.current <= 1);

const costlyLoops = extract(({ document }) =>
  document
    .getAnimations()
    .filter(
      (one) =>
        one.playState === "running" && one.effect?.getComputedTiming().iterations === Infinity,
    )
    .flatMap((one) => {
      const target = movesElement(one.effect) ? one.effect.target : null;
      const isSeen = target?.checkVisibility({ visibilityProperty: true }) === true;
      const isDrawing = target?.namespaceURI === "http://www.w3.org/2000/svg";
      const direction = one.effect?.getTiming().direction;
      const runsBackwards = direction === "reverse" || direction === "alternate-reverse";
      const alteredRate = one.playbackRate !== 1 && !one.pending;
      return target !== null && (isDrawing || !isSeen || runsBackwards || alteredRate)
        ? [target.outerHTML.slice(0, 120)]
        : [];
    }),
);

/**
 * Thomas, 30 December 2026: "create delight but not sacrifice performance". A loop in a picture can redraw the page at
 * 60 Hz, even unseen. WebKit also recalculates styles every frame for a backwards loop or a changed playback rate.
 * https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/graphics/ca/GraphicsLayerCA.cpp#L1313
 */
export const endlessMotionIsCheap = always(() => costlyLoops.current.length === 0);

/** What shows only while the page waits for something: a cloud there may loop, as it goes with the wait. */
const WAITS = '.loading, .cover, .updating, .icon[aria-busy="true"]';

const restlessClouds = extract(({ document }) =>
  document
    .getAnimations()
    .filter(
      (one) =>
        one.effect?.getComputedTiming().iterations === Infinity &&
        isCloudsOwn(one) &&
        movesElement(one.effect) &&
        (one.effect.target?.closest(WAITS) ?? null) === null,
    )
    .map((one) => (movesElement(one.effect) ? one.effect.target?.className : "") ?? ""),
);

/**
 * Thomas, 31 December 2026: "cloud actually catches the balls, pauses naturally, and then throws them back up". An
 * iPhone's screen rests only while no animation exists, so a cloud has none that never ends
 * (`docs/battery/README.md`). One that shows during a wait goes with it.
 */
export const cloudsComeToRest = always(() => restlessClouds.current.length === 0);

const cloudsOverACard = extract(
  ({ document }) =>
    [...document.querySelectorAll(".focus:not([data-clear]) .flyer")].filter((one) =>
      one.checkVisibility(),
    ).length,
);

/**
 * Thomas, 31 December 2026, of the small clouds of Focus, of which one had come to rest on a card's title and one on the
 * big cloud's face: "this feels kind of weird", and of where they are to be: "Only on All clear".
 */
export const smallCloudsWaitForAllClear = always(() => cloudsOverACard.current === 0);

const appClouds = extract(({ document, window }) =>
  window.matchMedia(TWO_PANES).matches
    ? 0
    : [
        ...document.querySelectorAll(
          "[data-cloud-out='over'] > .menu-cloud, [data-cloud-home], .pulled > div, .tugging",
        ),
      ].filter(
        (one) =>
          one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          // The list lies behind any other place, as does a menu's cloud that is not over it.
          !one.matches("[data-under] *, main:has(> .place) > .list *"),
      ).length,
);

/** Thomas, 29 December 2026, of a cloud in the bar, one in the menu and one over a list pulled down: "One that stays". */
export const aPhoneHasOneCloud = always(() => appClouds.current <= 1);

const lostDots = extract(({ window }) => {
  window.lostDots ??= watchDotFlights(window);
  const seen = [...window.lostDots];
  window.lostDots.clear();
  return seen;
});

/**
 * From a recording by Thomas, 1 January 2027: opened from Focus, whose button has no dot, the menu sent one from where it
 * had last left Threads. And from three pictures of the same day: the dot lay on the list as he opened the menu slowly,
 * and was gone as he slowly closed it.
 */
export const theDotFliesFromADot = always(() => lostDots.current.length === 0);

const boldWhileWorking = extract(({ document }) =>
  [...document.querySelectorAll<HTMLElement>(".row > a, a.sub")].flatMap((link) => {
    const sign = link.querySelector<HTMLElement>(".sign")?.dataset["mark"];
    const unread = link.querySelector<HTMLElement>(".name")?.dataset["unread"];
    return (sign === "working" || sign === "retrying") && unread === "true"
      ? [link.querySelector(".name")?.textContent?.slice(0, 40) ?? ""]
      : [];
  }),
);

/** Thomas, 30 December 2026: "some of these are bolded even though still working?…" */
export const workingRowsAreNotBold = always(() => boldWhileWorking.current.length === 0);

type Track = { at: number; since: number; by: number; turns: number; path: ReadonlyArray<number> };

const trackFrom = (at: number, since: number): Track => ({
  at,
  since,
  by: 0,
  turns: 0,
  path: [Math.round(at)],
});

/**
 * Follows where things stand on the screen in every frame, and notes those that shake: they turn round at each step,
 * and go back about as far, while nobody touches the page.
 * A spring that swings past its place, or a screen that turns back, goes on the same way for some frames in between.
 */
function watchForShaking(window: Window): Set<string> {
  // agent-default (not a user rule): 2026-12-30 — a step that can be seen, how many times in a row something turns round that shakes, how much further one step may be than the one before, and how long it may rest in between.
  const STEP_PX = 5;
  const TURNS = 3;
  const ALIKE = 3;
  const REST_MS = 200;
  const THINGS =
    ".bar, .bar > *, .field, .setup, .box, .scroll > *, .group > *, .row, .rows > *, .sheet, dialog, [role=dialog], h1, h2, button";
  const { document } = window;
  const found = new Set<string>();
  let tracks = new WeakMap<Element, { across: Track; down: Track }>();
  onReaderInput(window, () => {
    tracks = new WeakMap();
  });
  const follow = (one: Track, at: number, now: number): Track => {
    const by = at - one.at;
    if (Math.abs(by) < STEP_PX) {
      return one;
    }
    const share = -by / one.by;
    const isTurn = share > 1 / ALIKE && share < ALIKE && now - one.since < REST_MS;
    return {
      at,
      since: now,
      by,
      turns: isTurn ? one.turns + 1 : 0,
      path: [...one.path.slice(-TURNS - 1), Math.round(at)],
    };
  };
  const isSeen = (one: Element, { left, top, width, height }: DOMRect) => {
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit !== null && (one.contains(hit) || hit.contains(one));
  };
  const isRestless = (one: Element) =>
    document.getAnimations().some(({ effect }) => {
      const isEndless = effect?.getComputedTiming().iterations === Infinity;
      return isEndless && movesElement(effect) && effect.target?.contains(one) === true;
    });
  const look = (
    entries: ReadonlyArray<IntersectionObserverEntry>,
    now: number,
    offsetLeft: number,
    offsetTop: number,
  ) => {
    for (const { target: one, boundingClientRect: place } of entries) {
      const x = place.left - offsetLeft;
      const y = place.top - offsetTop;
      const known = tracks.get(one);
      if (place.width === 0 || place.height === 0) {
        tracks.delete(one);
      } else if (known === undefined) {
        tracks.set(one, { across: trackFrom(x, now), down: trackFrom(y, now) });
      } else {
        known.across = follow(known.across, x, now);
        known.down = follow(known.down, y, now);
        for (const way of ["across", "down"] as const) {
          const { turns, path, since } = known[way];
          if (turns >= TURNS && since === now && isSeen(one, place) && !isRestless(one)) {
            const name = one.getAttribute("aria-label") ?? one.className;
            found.add(
              `${document.location.pathname}: ${one.localName} “${name}” went ${path.join(", ")} px ${way}`,
            );
            known[way] = trackFrom(way === "across" ? x : y, now);
          }
        }
      }
    }
  };
  followFrames(window, THINGS, look);
  return found;
}

const shaking = extract(({ window }) => {
  window.shaking ??= watchForShaking(window);
  const seen = [...window.shaking].slice(0, 3);
  window.shaking.clear();
  return seen;
});

/** Thomas, 30 December 2026, of a page that shook as he swiped it above the keyboard: "weird jitter". */
export const nothingShakes = always(() => shaking.current.length === 0);

const heldClicks = extract(({ window }) => {
  const seen = [...(window.heldClicks ?? [])];
  window.heldClicks?.clear();
  return seen;
});

/** Thomas, 30 December 2026, whose second tap on Send hit the microphone: the first had waited 413 ms for a timer. */
export const noTimerHoldsATap = always(() => heldClicks.current.length === 0);
