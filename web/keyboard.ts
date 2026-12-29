import { isIPhoneOrIPad } from "./home-screen.tsx";

// agent-default (not a user rule): 2026-12-26 — how long the stand-in keeps the keyboard for the next screen's box.
const HOLD_MS = 2000;

// agent-default (not a user rule): 2026-12-29 — how often the page's height is measured again while something is written.
const MEASURE_MS = 250;
// agent-default (not a user rule): 2026-12-29 — how long it still is after that, while the keyboard goes.
const CLOSING_MS = 1500;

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

/**
 * iOS lays the page out under its keyboard; only the visual viewport knows what is left. Its last `resize` can come
 * before the keyboard is all there, or not at all, so the height is also measured while something is written.
 */
export function followKeyboard(viewport: VisualViewport): void {
  let height: number | undefined;
  const fit = () => {
    const next = viewport.height * viewport.scale;
    if (next !== height) {
      height = next;
      const { style } = document.documentElement;
      // The height iOS gives is below zero while it takes a keyboard that is gone for one as high as the screen.
      if (next > 0) {
        style.setProperty("--page-height", `${next}px`);
      } else {
        style.removeProperty("--page-height");
      }
    }
    if (viewport.scale === 1) {
      window.scrollTo(0, 0);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closedBy = 0;
  const measure = () => {
    fit();
    const isWriting = document.activeElement?.matches("input, textarea, [contenteditable]");
    if (isWriting === true || performance.now() < closedBy) {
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
