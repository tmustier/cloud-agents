import { isIPhoneOrIPad } from "./home-screen.tsx";
import { elementOf } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-26 — how long the stand-in keeps the keyboard for the next screen's box.
const HOLD_MS = 2000;

// agent-default (not a user rule): 2026-12-29 — how often the page's height is measured again while something is written.
const MEASURE_MS = 250;
// agent-default (not a user rule): 2026-12-29 — how long it still is after that, while the keyboard goes.
const CLOSING_MS = 1500;
// agent-default (not a user rule): 2026-12-30 — the part of the page that a keyboard takes at least. The bar that iOS shows alone, with a keyboard on a table, takes less.
const LEAST = 0.25;
// agent-default (not a user rule): 2026-12-30 — the part it is given while iOS has never said how high it is here.
const USUAL = 0.5;

const TOUCH = window.matchMedia("(pointer: coarse)");

/**
 * Has a browser lay all of the page out above its keyboard. Not on iOS, which since 27.3 can do so too: it now and then
 * takes a keyboard that is gone for one as high as the screen, and a page laid out in no height hears no touch at all.
 * https://bugs.webkit.org/show_bug.cgi?id=323322
 */
export function resizeAboveKeyboard(): void {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport !== null && !isIPhoneOrIPad) {
    viewport.content += ", interactive-widget=resizes-content";
  }
}

/**
 * A phone opens its keyboard only for a field focused during a press, and the next screen focuses its box after the
 * press, once it has slid in. A hidden field takes the focus during the press; the box then takes it over with the
 * keyboard already open.
 */
export function holdKeyboard(): void {
  if (!TOUCH.matches) {
    return;
  }
  const stand = document.createElement("input");
  stand.className = "keyboard-hold";
  stand.tabIndex = -1;
  stand.setAttribute("aria-hidden", "true");
  document.body.append(stand);
  stand.addEventListener("blur", () => stand.remove(), { once: true });
  stand.focus({ preventScroll: true });
  setTimeout(() => stand.blur(), HOLD_MS);
}

/** What a phone opens its keyboard for. */
const WRITTEN =
  "textarea, [contenteditable]:not([contenteditable='false']), input:not([type='button'], [type='checkbox'], [type='color'], [type='file'], [type='radio'], [type='range'], [type='reset'], [type='submit'])";

const MESSAGE_BOX = ".field [contenteditable]";

/** Where the height of this device's keyboard is kept, for a page as large as now: a turned phone has another one. */
const KEPT = "keyboard/";
const { documentElement: root } = document;
const keptAs = () => `${KEPT}${root.clientWidth}x${root.clientHeight}`;

/** How high the keyboard last was. */
function keptHeight(): number | undefined {
  const kept = Number(localStorage.getItem(keptAs()));
  return kept > 0 && kept < root.clientHeight ? kept : undefined;
}

function press(event: MouseEvent): void {
  const box = elementOf(event.target)?.closest<HTMLElement>(MESSAGE_BOX) ?? null;
  // In a box that has the focus already, iOS places the caret without moving the page.
  if (box === null || box === document.activeElement) {
    return;
  }
  event.preventDefault();
  const caret = document.caretRangeFromPoint(event.clientX, event.clientY);
  if (caret !== null && box.contains(caret.startContainer)) {
    getSelection()?.collapse(caret.startContainer, caret.startOffset);
  }
  box.focus({ preventScroll: true });
}

/** Focuses a message box again once what focused it has placed the caret. */
function settle({ target }: FocusEvent): void {
  const box = elementOf(target)?.closest<HTMLElement>(MESSAGE_BOX) ?? null;
  queueMicrotask(() => {
    if (box !== null && box === document.activeElement) {
      box.focus({ preventScroll: true });
    }
  });
}

/**
 * Has iOS leave the page where it is when a message box takes the focus. It would move all of it, to have the box in
 * the middle of what its keyboard leaves, and back once the page is laid out above that. It only spares a page whose
 * focus asks for no scrolling, and not if a press or a caret follows: `press` takes the place of the one, `settle`
 * comes after the other.
 */
export function focusInPlace(): void {
  if (isIPhoneOrIPad) {
    document.addEventListener("mousedown", press, { capture: true });
    document.addEventListener("focusin", settle);
  }
}

/**
 * Keeps the page above a phone's keyboard. iOS lays it out underneath, and only the visual viewport says what is left:
 * late, now and then not at all, and at times what can't be. It can take a keyboard for one as high as the screen,
 * which leaves less than nothing, or go on counting one that another app has opened.
 * https://bugs.webkit.org/show_bug.cgi?id=323322
 */
export function followKeyboard(viewport: VisualViewport): void {
  /** The height left above the keyboard, or undefined for all of it. */
  const room = (): number | undefined => {
    const focused = document.activeElement;
    const isWriting = focused?.matches(WRITTEN) === true;
    const whole = root.clientHeight;
    const left = viewport.height * viewport.scale;
    const mayBeOpen = isWriting || focused?.matches("iframe") === true;
    if (left >= whole || !mayBeOpen) {
      return undefined;
    }
    if (left > 0) {
      if (isWriting && whole - left > whole * LEAST) {
        localStorage.setItem(keptAs(), String(whole - left));
      }
      return left;
    }
    return isWriting ? whole - (keptHeight() ?? whole * USUAL) : undefined;
  };
  const fit = () => {
    const height = room();
    if (height === undefined) {
      root.style.removeProperty("--page-height");
    } else {
      root.style.setProperty("--page-height", `${height}px`);
    }
    if (viewport.scale === 1) {
      window.scrollTo(0, 0);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closedBy = 0;
  const measure = () => {
    fit();
    if (document.activeElement?.matches(WRITTEN) === true || performance.now() < closedBy) {
      timer = setTimeout(measure, MEASURE_MS);
    }
  };
  const follow = () => {
    clearTimeout(timer);
    closedBy = performance.now() + CLOSING_MS;
    measure();
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  document.addEventListener("focusin", follow);
  document.addEventListener("focusout", follow);
  document.addEventListener("visibilitychange", follow);
  window.addEventListener("pageshow", follow);
  fit();
}
