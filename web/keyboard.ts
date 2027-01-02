import { isIPhoneOrIPad } from "./home-screen.tsx";
import { DRAG_SURFACE } from "./haptics.ts";
import { isRoomToWrite, LOW, roomAbove } from "./keyboard-room.ts";
import { sayToTurn } from "./turn-to-write.ts";
import { elementOf } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-26 — how long the stand-in keeps the keyboard for the next screen's box.
const HOLD_MS = 2000;

// agent-default (not a user rule): 2026-12-29 — how often the page's height is measured again while the keyboard comes or goes, and for how long.
const MOVING_EVERY_MS = 250;
const MOVING_MS = 1500;
// agent-default (not a user rule): 2026-12-30 — how often it is while something is written and the keyboard rests.
const RESTING_EVERY_MS = 1000;
// agent-default (not a user rule): 2026-12-30 — how long an app that is back waits for the keyboard it was left with. An iPhone took 0.3 s.
const RETURN_MS = 1000;

const { documentElement: root } = document;
const TOUCH = window.matchMedia("(pointer: coarse)");

// Not on iOS, which can do this too since 27.3: it sometimes treats a closed keyboard as one as high as the screen,
// and a page laid out with no height receives no touches at all.
// https://bugs.webkit.org/show_bug.cgi?id=323322
export function resizeAboveKeyboard(): void {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport !== null && !isIPhoneOrIPad) {
    viewport.content += ", interactive-widget=resizes-content";
  }
}

let held: { stand: HTMLInputElement; path: string } | undefined;

// A phone opens its keyboard only for a field focused during a press, but the next screen focuses its box after the
// press, once it has slid in. So a hidden field takes the focus during the press, and the box then takes it over with
// the keyboard already open.
export function holdKeyboard(): void {
  if (!TOUCH.matches || !canWrite()) {
    return;
  }
  const stand = document.createElement("input");
  stand.className = "keyboard-hold";
  stand.tabIndex = -1;
  stand.setAttribute("aria-hidden", "true");
  document.body.append(stand);
  stand.addEventListener("blur", () => stand.remove(), { once: true });
  stand.focus({ preventScroll: true });
  held = { stand, path: location.pathname };
  setTimeout(() => stand.blur(), HOLD_MS);
}

export function releaseKeyboard(): void {
  if (held !== undefined && held.path !== location.pathname) {
    held.stand.blur();
    held = undefined;
  }
}

export const WRITTEN =
  "textarea, [contenteditable]:not([contenteditable='false']), input:not([type='button'], [type='checkbox'], [type='color'], [type='file'], [type='radio'], [type='range'], [type='reset'], [type='submit'])";

const MESSAGE_BOX = ".field [contenteditable]";
const IN_PLACE = `${MESSAGE_BOX}, textarea, input`;
const boxOf = (target: EventTarget | null): HTMLElement | null => {
  const box = elementOf(target)?.closest<HTMLElement>(IN_PLACE) ?? null;
  return box?.matches(WRITTEN) === true ? box : null;
};
const isTextControl = (
  element: Element | null,
): element is HTMLInputElement | HTMLTextAreaElement =>
  element !== null && /^(?:input|textarea)$/.test(element.localName);

const WRITTEN_IN = "data-written";
let markedWritten: Element | null = null;
function markWritten(field: Element | null): void {
  if (markedWritten !== null && !markedWritten.isConnected) {
    markedWritten = null;
  }
  if (markedWritten !== field) {
    markedWritten?.removeAttribute(WRITTEN_IN);
    field?.setAttribute(WRITTEN_IN, "");
    markedWritten = field;
  }
}

export const isWrittenIn = (element: Element): boolean =>
  element.querySelector(`[${WRITTEN_IN}]`) !== null;

export const boxWrittenIn = (): HTMLElement | undefined =>
  document.querySelector<HTMLElement>(`[contenteditable][${WRITTEN_IN}]`) ?? undefined;

// agent-default (not a user rule): 2027-01-01 — what is left to see around what is written in, above and below.
const AROUND_PX = 24;

type Span = { top: number; bottom: number };
const inFrames = new WeakMap<Element, Span>();
const isWritten = (focused: Element | null): boolean =>
  focused !== null && (focused.matches(WRITTEN) || inFrames.has(focused));

function spanOf(field: Element): Span {
  const { top, bottom } = field.getBoundingClientRect();
  const inFrame = inFrames.get(field);
  if (inFrame !== undefined) {
    return { top: top + inFrame.top, bottom: top + inFrame.bottom };
  }
  const selection = getSelection();
  if (isTextControl(field) || !selection?.rangeCount || !field.contains(selection.focusNode)) {
    return { top, bottom };
  }
  const caret = selection.getRangeAt(0);
  const line = caret.getBoundingClientRect();
  if (line.height > 0) {
    return line;
  }
  // An empty line has no rectangle of its own, nor has the caret that a tap below the text puts after the last line.
  const { startContainer, startOffset } = caret;
  const { childNodes } = startContainer;
  const at = childNodes[Math.min(startOffset, childNodes.length - 1)] ?? startContainer;
  return elementOf(at)?.getBoundingClientRect() ?? { top, bottom };
}

function bringInSight(field: Element): void {
  for (let up = field.parentElement; up !== null && up !== root; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (/^(?:auto|scroll)$/.test(style.overflowY) && up.scrollHeight > up.clientHeight) {
      const { top, bottom } = spanOf(field);
      const start = up.getBoundingClientRect().top + up.clientTop;
      const from = start + (Number.parseFloat(style.scrollPaddingBlockStart) || 0);
      const to = start + up.clientHeight - (Number.parseFloat(style.scrollPaddingBlockEnd) || 0);
      const around = Math.max(0, Math.min(AROUND_PX, (to - from - (bottom - top)) / 2));
      const below = bottom + around - to;
      const above = top - around - from;
      if (below > 0 && above > 0) {
        up.scrollTop += Math.min(below, above);
      } else if (above < 0 && below < 0) {
        up.scrollTop += Math.max(above, below);
      }
    }
  }
}

function openerOf(field: Element): Element | null {
  const popup = field.closest("[role=dialog][id]");
  return popup === null
    ? null
    : document.querySelector(`[aria-expanded="true"][aria-controls="${CSS.escape(popup.id)}"]`);
}

let heedFocus = () => {};
export function writeInFrame(frame: Element, at: Span | undefined): void {
  if (at === undefined) {
    inFrames.delete(frame);
  } else {
    inFrames.set(frame, at);
  }
  heedFocus();
}

export const isIPhoneOnItsSide = (): boolean => isIPhoneOrIPad && root.clientHeight < LOW;

let pressedRealKey = false;
const REAL = "keyboard/real";
// On an iPad only a mouse or trackpad hovers, as of an attached keyboard.
const HOVERS = window.matchMedia("(any-hover: hover)");
function hasRealKeys(): boolean {
  if (pressedRealKey || Math.min(root.clientWidth, root.clientHeight) < LOW) {
    return pressedRealKey;
  }
  const kept = localStorage.getItem(REAL);
  return kept === null ? isIPhoneOrIPad && HOVERS.matches : kept === "true";
}
function keepRealKeys(areReal: boolean): void {
  pressedRealKey = areReal;
  if (localStorage.getItem(REAL) !== String(areReal)) {
    localStorage.setItem(REAL, String(areReal));
  }
}
// iOS reports the screen's size as it is upright.
const browserBars = (): number =>
  isIPhoneOnItsSide() ? Math.max(0, Math.min(screen.width, screen.height) - root.clientHeight) : 0;
const canWrite = (): boolean =>
  !isIPhoneOnItsSide() || hasRealKeys() || isRoomToWrite(root.clientHeight, browserBars());

const KEPT = "keyboard/";
const keptAs = () => `${KEPT}${root.clientWidth}x${root.clientHeight}`;

export function keptHeight(): number | undefined {
  const kept = Number(localStorage.getItem(keptAs()));
  return kept > 0 && kept < root.clientHeight ? kept : undefined;
}

// In sessionStorage, as iOS keeps the wrong keyboard height across a reload but not after the app is closed.
const TURNED = "keyboard/turned";
export const wasTurned = (): boolean => sessionStorage.getItem(TURNED) !== null;

const REAL_KEY = /^(?:Escape|Meta|Control|Alt|F\d)/;
// An on-screen keyboard reports these as pressed at odd times.
const SHIFTS = /^(?:Shift|CapsLock)/;
// agent-default (not a user rule): 2027-01-01 — how long a key is down that is a real one. On the glass of an iPad simulator it was 0 ms, however long a finger held it.
const REAL_MS = 20;
const GLASS_MS = 1;

function press(event: MouseEvent): void {
  const box = boxOf(event.target);
  // In a box that has the focus already, iOS places the caret without moving the page.
  if (box === null || box === document.activeElement) {
    return;
  }
  event.preventDefault();
  if (!canWrite()) {
    sayToTurn();
    return;
  }
  if (isTextControl(box)) {
    const at = document.caretPositionFromPoint(event.clientX, event.clientY);
    // Fields such as one for an email address have no caret to set.
    if (at?.offsetNode === box && box.selectionStart !== null) {
      box.setSelectionRange(at.offset, at.offset);
    }
    box.focus({ preventScroll: true });
    return;
  }
  const caret = document.caretRangeFromPoint(event.clientX, event.clientY);
  if (caret !== null && box.contains(caret.startContainer)) {
    getSelection()?.collapse(caret.startContainer, caret.startOffset);
  }
  box.focus({ preventScroll: true });
}

function settle({ target }: FocusEvent): void {
  const box = boxOf(target);
  queueMicrotask(() => {
    if (box !== null && box === document.activeElement) {
      box.focus({ preventScroll: true });
    }
  });
}

// When a message box or a text field takes the focus, iOS scrolls the whole page to put it in the middle of what the
// keyboard leaves, and back once the page is laid out above the keyboard. It only leaves alone a page whose focus
// asks for no scrolling and isn't followed by a press or a caret: `press` replaces the one, and `settle` comes after
// the other.
export function focusInPlace(): void {
  if (isIPhoneOrIPad) {
    document.addEventListener("mousedown", press, { capture: true });
    document.addEventListener("focusin", settle);
  }
}

function movesOwn(target: Element, isSideways: boolean): boolean {
  if (target.closest(DRAG_SURFACE) !== null && isSideways) {
    return true;
  }
  for (let up: Element | null = target; up !== null && up !== root; up = up.parentElement) {
    const { overflowX, overflowY, touchAction } = getComputedStyle(up);
    if (touchAction === "none") {
      return true;
    }
    const [overflow, room] = isSideways
      ? [overflowX, up.scrollWidth - up.clientWidth]
      : [overflowY, up.scrollHeight - up.clientHeight];
    if (room >= 1 && (overflow === "auto" || overflow === "scroll")) {
      return true;
    }
  }
  return false;
}

// agent-default (not a user rule): 2026-12-30 — how far a finger goes before it is no press but a swipe. iOS takes 10.
export const SWIPED = 6;

// An iPhone also reports a scale of 1.18 for a while after it was turned, when nothing is zoomed.
let hasPinched = false;
export const isZoomed = (): boolean => hasPinched && (window.visualViewport?.scale ?? 1) > 1;

let finger: { x: number; y: number; isHeld?: boolean } | undefined;

function land({ touches }: TouchEvent): void {
  const [touch] = touches;
  hasPinched = touches.length > 1 || isZoomed();
  finger =
    touch === undefined || touches.length > 1 ? undefined : { x: touch.clientX, y: touch.clientY };
}

function lift({ touches }: TouchEvent): void {
  if (touches.length === 0) {
    finger = undefined;
  }
}

// With a keyboard over the page, iOS lets a finger push the whole page, and it keeps moving for a second after the
// finger lifts. Scrolling back meanwhile doesn't stop it, and the page shakes between the two.
function holdStill(event: TouchEvent): void {
  const [touch] = event.touches;
  const target = elementOf(event.target);
  if (finger === undefined || touch === undefined || target === null || isZoomed()) {
    return;
  }
  const across = Math.abs(touch.clientX - finger.x);
  const down = Math.abs(touch.clientY - finger.y);
  // iOS fires no click after a `touchmove` was prevented, and no finger rests quite still.
  if (finger.isHeld === undefined && Math.max(across, down) <= SWIPED) {
    return;
  }
  finger.isHeld ??= !movesOwn(target, across > down);
  if (finger.isHeld && event.cancelable) {
    event.preventDefault();
  }
}

let said: (() => number) | undefined;
export const saidHeight = (): number =>
  said?.() ?? window.visualViewport?.height ?? root.clientHeight;

// Elanor lays out its menus by `visualViewport` too, so its height getter is replaced to give them the corrected
// height.
function correct(viewport: VisualViewport, believed: () => number | undefined): void {
  const ofAll = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height");
  const ask = () => Number(ofAll?.get?.call(viewport));
  said = ask;
  Object.defineProperty(viewport, "height", {
    configurable: true,
    get: () => (isZoomed() ? undefined : believed()) ?? ask(),
  });
}

export function followKeyboard(viewport: VisualViewport): void {
  let believed: number | undefined;
  if (isIPhoneOrIPad) {
    correct(viewport, () => believed);
  }
  // iOS opens the keyboard again when the app comes back.
  let awaited: { height: number; until: number } | undefined;
  let resting: { as: string; taken: number; since: number } | undefined;
  // iOS reports other heights on the way, as the keyboard opens, closes or turns.
  const keepOnceItRests = (taken: number) => {
    const as = keptAs();
    const now = performance.now();
    if (resting?.as !== as || resting.taken !== taken) {
      resting = { as, taken, since: now };
    } else if (now - resting.since >= RESTING_EVERY_MS && taken !== keptHeight()) {
      localStorage.setItem(as, String(taken));
    }
  };
  let isToShow = false;
  const show = () => {
    isToShow = false;
    const { activeElement } = document;
    if (activeElement !== null && isWritten(activeElement)) {
      const opener = openerOf(activeElement);
      if (opener !== null) {
        bringInSight(opener);
      }
      bringInSight(activeElement);
    }
  };
  const room = (): number | undefined => {
    const focused = document.activeElement;
    const isWriting = isWritten(focused);
    const whole = root.clientHeight;
    const left = saidHeight() * (isZoomed() ? viewport.scale : 1);
    const isAwaited = awaited !== undefined && performance.now() < awaited.until;
    if (left >= whole && isWriting && awaited !== undefined && isAwaited) {
      return awaited.height;
    }
    if (!isWriting) {
      return focused?.matches("iframe") === true && left > 0 && left < whole ? left : undefined;
    }
    const isTurned = isIPhoneOrIPad && wasTurned();
    const { height, isOnGlass } = roomAbove({
      isIPhone: isIPhoneOrIPad && Math.min(root.clientWidth, whole) < LOW,
      width: root.clientWidth,
      whole,
      bars: browserBars(),
      left,
      kept: keptHeight(),
      hasRealKeys: hasRealKeys(),
      wasTurned: isTurned,
      hasFocus: document.hasFocus() || isAwaited,
    });
    if (isOnGlass) {
      keepRealKeys(false);
      if (!isTurned) {
        keepOnceItRests(whole - left);
      }
    }
    return height;
  };
  const fit = () => {
    const height = room();
    if (height !== undefined || isWritten(document.activeElement)) {
      document.addEventListener("touchmove", holdStill, { passive: false });
    } else {
      document.removeEventListener("touchmove", holdStill);
    }
    if (height === undefined) {
      markWritten(null);
    } else if (document.activeElement?.matches(`${WRITTEN}, iframe`) === true) {
      markWritten(document.activeElement);
    }
    const before = viewport.height;
    believed = height;
    const wanted = height === undefined ? "" : `${height}px`;
    if (root.style.getPropertyValue("--page-height") !== wanted) {
      root.style.setProperty("--page-height", wanted);
      if (height !== undefined) {
        show();
      }
    }
    const isMoved = window.scrollX !== 0 || window.scrollY !== 0 || viewport.offsetTop !== 0;
    if (isMoved && !isZoomed()) {
      window.scrollTo(0, 0);
    }
    if (isIPhoneOrIPad && viewport.height !== before) {
      viewport.dispatchEvent(new Event("resize"));
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let movesUntil = 0;
  const measure = () => {
    if (document.visibilityState === "hidden") {
      return;
    }
    const { activeElement } = document;
    if (isWritten(activeElement) && !canWrite()) {
      // A focused iframe doesn't match `:focus`.
      const frame = [...document.querySelectorAll("iframe")].find((one) => one === activeElement);
      (frame ?? document.querySelector<HTMLElement>(":focus"))?.blur();
      sayToTurn();
    }
    fit();
    if (performance.now() < movesUntil) {
      timer = setTimeout(measureAgain, MOVING_EVERY_MS);
    } else if (isWritten(document.activeElement)) {
      timer = setTimeout(measureAgain, RESTING_EVERY_MS);
    }
  };
  const measureAgain = () => {
    if (isToShow && root.style.getPropertyValue("--page-height") !== "") {
      show();
    }
    measure();
  };
  const follow = () => {
    clearTimeout(timer);
    movesUntil = performance.now() + MOVING_MS;
    measure();
  };
  // iOS takes the focus from the box in the middle of a press: a page that grew at once would move what is pressed
  // from under the finger before its click. The viewport reports when the keyboard closes, or else a later measure
  // finds it.
  const refocus = () => {
    if (isWritten(document.activeElement)) {
      isToShow = true;
      follow();
      return;
    }
    clearTimeout(timer);
    movesUntil = performance.now() + MOVING_MS;
    timer = setTimeout(measure, MOVING_EVERY_MS);
  };
  heedFocus = refocus;
  const removed = new MutationObserver(() => {
    if (markedWritten?.isConnected === false) {
      requestAnimationFrame(() => {
        if (!isWritten(document.activeElement)) {
          follow();
        }
      });
    }
  });
  removed.observe(document.body, { childList: true, subtree: true });
  const comeOrGo = () => {
    const height = Number.parseFloat(root.style.getPropertyValue("--page-height"));
    if (document.visibilityState === "hidden") {
      awaited = height > 0 ? { height, until: Number.POSITIVE_INFINITY } : undefined;
    } else if (awaited !== undefined) {
      awaited.until = performance.now() + RETURN_MS;
    }
    follow();
  };
  document.addEventListener("touchstart", land, { passive: true });
  document.addEventListener("touchend", lift, { passive: true });
  document.addEventListener("touchcancel", lift, { passive: true });
  const turn = () => {
    sessionStorage.setItem(TURNED, "1");
    follow();
  };
  window.addEventListener("orientationchange", turn);
  const heedKeys = (areReal: boolean) => {
    const before = hasRealKeys();
    keepRealKeys(areReal);
    if (before !== hasRealKeys()) {
      follow();
    }
  };
  const pressed = new Map<string, number>();
  document.addEventListener(
    "keydown",
    ({ key, code, repeat, timeStamp }) => {
      if (REAL_KEY.test(key)) {
        heedKeys(true);
      } else if (!repeat) {
        pressed.set(code, timeStamp);
      }
    },
    { capture: true },
  );
  document.addEventListener(
    "keyup",
    ({ key, code, timeStamp }) => {
      const since = pressed.get(code);
      pressed.delete(code);
      if (since === undefined || SHIFTS.test(key)) {
        return;
      }
      const held = timeStamp - since;
      if (held >= REAL_MS || held < GLASS_MS) {
        heedKeys(held >= REAL_MS);
      }
    },
    { capture: true },
  );
  // An editor can put the caret elsewhere once it has the focus.
  document.addEventListener("selectionchange", () => {
    isToShow ||= performance.now() < movesUntil;
  });
  viewport.addEventListener("resize", follow);
  viewport.addEventListener("scroll", fit);
  document.addEventListener("focusin", refocus);
  document.addEventListener("focusout", refocus);
  // Opening or closing an iPhone Duo takes the focus from the app, not from the field in it.
  window.addEventListener("focus", refocus);
  window.addEventListener("blur", refocus);
  document.addEventListener("visibilitychange", comeOrGo);
  window.addEventListener("pageshow", follow);
  fit();
}
