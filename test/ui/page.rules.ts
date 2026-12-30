import { always } from "@antithesishq/bombadil";
import type { ActionGenerator } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import { back, scroll } from "@antithesishq/bombadil/browser/defaults/actions";

export * from "@antithesishq/bombadil/browser/defaults/properties";

/** What came of the last press. */
type Press = {
  label: string;
  /** The page showed within a second that it was heard. */
  isHeard: boolean;
  /** Nothing needs to come of it, such as of a press on what is picked already. */
  isMoot: boolean;
  /** Where the page was a moment later, after a press on the + of the list. */
  plusLedTo: string | null;
};

declare global {
  interface Window {
    lastPress?: Press;
  }
}

/**
 * Presses as a finger does: beside the middle, and sliding a little. The browser's own clicks land in the middle and
 * keep still, so they never found that the + took a slide for a drag.
 */
const fingerPress = registerCustomAction(
  "FingerPress",
  async (document, window, x: number, y: number, dx: number, dy: number, label: string) => {
    const PRESSABLE = "button, a[href], summary, [role=option], [role=menuitem]";
    // A device's files, microphone, voice and place, which a test browser has none of, its own dialog, and what may be where it leads already.
    const MOOT =
      ":disabled, [aria-disabled=true], [aria-pressed=true], [aria-current=page], [aria-selected=true], [inert] *, .call, .install, [aria-label='Attach files'], [aria-label='Download'], [aria-label='Fit all places'], [aria-label='Show my location'], [aria-label='Dictate message'], [aria-label='Record voice message'], [aria-label^='Read a']";
    // agent-default (not a user rule): 2026-12-28 — how far a finger slides before a browser makes no click of it.
    const TAP_PX = 10;
    const target = document.elementFromPoint(x, y);
    const button = target?.closest(PRESSABLE);
    if (target === null || button === null || button === undefined) {
      return;
    }
    const shown = () =>
      [
        location.href,
        document.body.innerText,
        document.activeElement?.outerHTML.slice(0, 80),
        ...[...document.querySelectorAll("*")].map(
          (one) =>
            `${one.getAttribute("aria-expanded")} ${one.getAttribute("aria-pressed")} ${one.hasAttribute("open")} ${Math.round(one.scrollTop)} ${Math.round(one.scrollLeft)}`,
        ),
        ...[...document.querySelectorAll("svg path")].map((one) => one.getAttribute("d")),
        ...[...document.querySelectorAll("iframe")].map((one) => one.src),
        ...[...document.querySelectorAll<HTMLImageElement>(".slippy-tiles img")].map(
          (tile) => tile.src,
        ),
        ...[...document.querySelectorAll<HTMLInputElement>("input, textarea")].map(
          (one) => one.value,
        ),
      ].join("|");
    const touch = (kind: string, atX: number, atY: number) =>
      target.dispatchEvent(
        new PointerEvent(kind, {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 7,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          clientX: atX,
          clientY: atY,
        }),
      );
    const isPlus = button.matches(".list .drags, .hold-new .new[aria-expanded=false]");
    const isMoot =
      button.matches(MOOT) ||
      button.matches(".diff > [data-asks]:has(+ form.comment) > button.number");
    const before = shown();
    const labelBefore = button.textContent;
    let changed = false;
    const labels = new MutationObserver(() => {
      changed ||= button.textContent !== labelBefore;
    });
    labels.observe(button, { subtree: true, childList: true, characterData: true });
    touch("pointerdown", x, y);
    for (const part of [0.25, 0.5, 0.75, 1]) {
      await new Promise((resolve) => {
        setTimeout(resolve, 12);
      });
      touch("pointermove", x + dx * part, y + dy * part);
    }
    touch("pointerup", x + dx, y + dy);
    if (Math.hypot(dx, dy) < TAP_PX) {
      // What browsers make of a tap.
      for (const kind of ["mousedown", "mouseup", "click"]) {
        target.dispatchEvent(
          new MouseEvent(kind, { bubbles: true, cancelable: true, composed: true, detail: 1 }),
        );
      }
    }
    const from = performance.now();
    while (!changed && shown() === before && performance.now() - from < 1000) {
      await new Promise((resolve) => {
        setTimeout(resolve, 30);
      });
    }
    labels.disconnect();
    window.lastPress = {
      label,
      isHeard: changed || shown() !== before,
      isMoot,
      // A busy page can take so long over a press that it was one that holds.
      plusLedTo: isPlus && button.ariaExpanded !== "true" ? location.pathname : null,
    };
  },
);

/** What a finger can press now: what is in view and lies under nothing. */
const pressable = extract(({ document, window }) => {
  const LEAVES = "[target='_blank'], [download]";
  return [
    ...document.querySelectorAll<HTMLElement>(
      "button, a[href], summary, [role=option], [role=menuitem]",
    ),
  ].flatMap((one) => {
    const { left, top, width, height } = one.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;
    const isInView = x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight;
    const hit = isInView ? document.elementFromPoint(x, y) : null;
    return hit !== null && one.contains(hit) && !one.matches(LEAVES)
      ? [
          {
            x,
            y,
            width,
            height,
            label: (one.getAttribute("aria-label") ?? (one.innerText || one.className)).slice(
              0,
              40,
            ),
            isPlus: one.matches(".list .drags, .hold-new .new[aria-expanded=false]"),
          },
        ]
      : [];
  });
});

const PLACES = [
  { x: 0, y: 0 },
  { x: -0.3, y: 0.25 },
  { x: 0.35, y: 0.35 },
];
const SLIDES = [
  { x: 0, y: 0 },
  { x: 4, y: -5 },
  { x: 9, y: 12 },
  { x: -14, y: 6 },
];
/** Sliding from the + shows the projects, so it has to tell that from a press that slid. A slide anywhere else is a scroll. */
const STILL = SLIDES.slice(0, 1);

const presses: ActionGenerator<ActionTemplate> = actions(() =>
  pressable.current.flatMap(({ x, y, width, height, label, isPlus }) =>
    PLACES.flatMap((place) =>
      (isPlus ? SLIDES : STILL).map((slide) =>
        fingerPress(x + place.x * width, y + place.y * height, slide.x, slide.y, label),
      ),
    ),
  ),
);

const openingDialog = extract(({ document }) =>
  [...document.querySelectorAll("dialog[open]")].some((dialog) =>
    dialog
      .getAnimations()
      .some((animation) => animation.playState === "running" && "transitionProperty" in animation),
  ),
);

export const useThePage = weighted([
  [8, presses],
  [2, scroll],
  [1, back],
  [1, actions(() => (openingDialog.current && pressable.current.length === 0 ? ["Wait"] : []))],
]);

const press = extract(({ window }) => window.lastPress ?? null);

/** Thomas, 28 December 2026: "the + to create chat button is not working (hit box)?" */
export const plusStartsAnAgent = always(() => (press.current?.plusLedTo ?? "/new") === "/new");

/** An ordinary expectation: whatever is pressed shows that it was. */
export const aPressIsHeard = always(
  () => press.current === null || press.current.isMoot || press.current.isHeard,
);

/** The buttons that float over what scrolls, and what scrolls itself, where something else would take their presses. */
const covered = extract(({ document, window }) => {
  const FLOATING = ".bar button, .dock button, button.new, .chat > .scroll";
  const OVER =
    "dialog[open], [role=dialog], [role=listbox], [role=menu], .sheet, :popover-open, main[data-menu]";
  if (document.querySelector(OVER) !== null) {
    return [];
  }
  const hasChatOver = document.querySelector("main[data-inside]") !== null;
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
    const row = one.closest(".filters")?.getBoundingClientRect();
    const isPushedOut = row !== undefined && (x < row.left || x > row.right);
    const isBehind = hasChatOver && one.closest(".list") !== null;
    let isMoving = false;
    for (let up: Element | null = one; up !== null; up = up.parentElement) {
      isMoving ||= up.getAnimations().length > 0;
    }
    const hit = document.elementFromPoint(x, y);
    return !isShown || isPushedOut || isBehind || isMoving || hit === null || one.contains(hit)
      ? []
      : [`${one.getAttribute("aria-label") ?? one.className} under ${hit.outerHTML.slice(0, 90)}`];
  });
});

/** 28 December 2026: headings lay over the +, a map's buttons over the ring, and an invisible one over a whole chat. */
export const nothingCoversTheControls = always(() => covered.current.length === 0);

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
    return (
      question.querySelector('[aria-pressed="true"]') !== null ||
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
  // The dots of an agent at work never rest.
  const isMoving = document
    .getAnimations()
    .some((one) => one.effect?.getComputedTiming().iterations !== Infinity);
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

const plusOverRow = extract(({ document }) => {
  const plus = document.querySelector(".list .hold-new > button.new");
  const list = document.querySelector(".list > .scroll");
  if (plus === null || list === null || document.querySelector("main[data-inside]") !== null) {
    return false;
  }
  if (list.querySelector(".row[data-open]") !== null) {
    return true;
  }
  if (list.scrollTop + list.clientHeight < list.scrollHeight - 1) {
    return false;
  }
  if (
    list
      .getAnimations({ subtree: true })
      .some((one) => one.effect?.getComputedTiming().iterations !== Infinity)
  ) {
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

const movesElement = (effect: AnimationEffect | null): effect is KeyframeEffect =>
  effect !== null && "target" in effect;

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
      const alteredRate =
        one.playbackRate !== 1 &&
        !one.pending &&
        !target?.closest('.flyer .busy[data-face="glad"]');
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

const appClouds = extract(({ document, window }) =>
  window.innerWidth >= 860
    ? 0
    : [
        ...document.querySelectorAll(
          "[data-cloud-out='over'] > .menu-cloud, [data-cloud-home], .pulled > div",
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
