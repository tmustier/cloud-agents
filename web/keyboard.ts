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

/** The hidden field that has the keyboard, and the screen whose box it is kept for. */
let held: { stand: HTMLInputElement; path: string } | undefined;

/**
 * A phone opens its keyboard only for a field focused during a press, and the next screen focuses its box after the
 * press, once it has slid in. A hidden field takes the focus during the press; the box then takes it over with the
 * keyboard already open.
 */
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

/** Lets go of a keyboard held for the box of a screen that no longer shows. */
export function releaseKeyboard(): void {
  if (held !== undefined && held.path !== location.pathname) {
    held.stand.blur();
    held = undefined;
  }
}

/** What a phone opens its keyboard for. */
export const WRITTEN =
  "textarea, [contenteditable]:not([contenteditable='false']), input:not([type='button'], [type='checkbox'], [type='color'], [type='file'], [type='radio'], [type='range'], [type='reset'], [type='submit'])";

const MESSAGE_BOX = ".field [contenteditable]";
/** What takes the focus without iOS moving the page for it. An email has its own way to keep its line in sight. */
const IN_PLACE = `${MESSAGE_BOX}, textarea, input`;
const boxOf = (target: EventTarget | null): HTMLElement | null => {
  const box = elementOf(target)?.closest<HTMLElement>(IN_PLACE) ?? null;
  return box?.matches(WRITTEN) === true ? box : null;
};
const isTextControl = (
  element: Element | null,
): element is HTMLInputElement | HTMLTextAreaElement =>
  element !== null && /^(?:input|textarea)$/.test(element.localName);

/** What the keyboard is or was last there for, until it has gone: what lies over the page ends above it meanwhile. */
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

/** Whether the keyboard is there for something in `element`, which then stays where it is in sight. */
export const isWrittenIn = (element: Element): boolean =>
  element.querySelector(`[${WRITTEN_IN}]`) !== null;

// agent-default (not a user rule): 2027-01-01 — what is left to see around what is written in, above and below.
const AROUND_PX = 24;

type Span = { top: number; bottom: number };
/** Where a live page has the field that is written in, in the frame of that page, which is as tall as the page. */
const inFrames = new WeakMap<Element, Span>();
const isWritten = (focused: Element | null): boolean =>
  focused !== null && (focused.matches(WRITTEN) || inFrames.has(focused));

/** Of a field that grows with what is in it, the line of the caret. */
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
  // An empty line has no box of its own, nor has the caret that a tap below the text puts after the last line.
  const { startContainer, startOffset } = caret;
  const { childNodes } = startContainer;
  const at = childNodes[Math.min(startOffset, childNodes.length - 1)] ?? startContainer;
  return elementOf(at)?.getBoundingClientRect() ?? { top, bottom };
}

/** Scrolls `field` between the edges of all it scrolls in, and leaves the page as a whole where it is. */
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

let heedFocus = () => {};
/** A live page says where in its `frame` something is written, or that nothing is any more. */
export function writeInFrame(frame: Element, at: Span | undefined): void {
  if (at === undefined) {
    inFrames.delete(frame);
  } else {
    inFrames.set(frame, at);
  }
  heedFocus();
}

/** An iPhone on its side, whose keyboard leaves room for what is written and no more. */
export const isIPhoneOnItsSide = (): boolean => isIPhoneOrIPad && root.clientHeight < LOW;

/** A key was pressed that no keyboard on the glass has, or as only a real one can be. */
let pressedRealKey = false;
/** Kept between visits: whether the last key pressed on this device was a real one. */
const REAL = "keyboard/real";
/** An iPad has nothing that hovers but a mouse or a trackpad, as of a keyboard it is attached to. */
const HOVERS = window.matchMedia("(any-hover: hover)");
/** A phone is mostly written on without one, and its keyboard on the glass covers far more. It has to show one each time. */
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
/** What a browser takes of the height of an iPhone's screen on its side. iOS gives the screen as it is upright. */
const browserBars = (): number =>
  isIPhoneOnItsSide() ? Math.max(0, Math.min(screen.width, screen.height) - root.clientHeight) : 0;
/** Not in a browser on an iPhone on its side, where nothing is left between its bars and the keyboard. */
const canWrite = (): boolean =>
  !isIPhoneOnItsSide() || hasRealKeys() || isRoomToWrite(root.clientHeight, browserBars());

/** Where the height of this device's keyboard is kept, for a page as large as now: a turned phone has another one. */
const KEPT = "keyboard/";
const keptAs = () => `${KEPT}${root.clientWidth}x${root.clientHeight}`;

/** How high the keyboard was when iOS last said so for a second, in a visit in which the device had not been turned. */
export function keptHeight(): number | undefined {
  const kept = Number(localStorage.getItem(keptAs()));
  return kept > 0 && kept < root.clientHeight ? kept : undefined;
}

/** Kept for as long as iOS keeps what it counts: over a reload, not over the end of the app. */
const TURNED = "keyboard/turned";
/** Whether the device was turned on its side or back since the app began. */
export const wasTurned = (): boolean => sessionStorage.getItem(TURNED) !== null;

/** Keys that no keyboard on the glass has. */
const REAL_KEY = /^(?:Escape|Meta|Control|Alt|F\d)/;
/** Of these a keyboard on the glass says at odd times that they were pressed. */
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

/** Focuses a message box again once what focused it has placed the caret. */
function settle({ target }: FocusEvent): void {
  const box = boxOf(target);
  queueMicrotask(() => {
    if (box !== null && box === document.activeElement) {
      box.focus({ preventScroll: true });
    }
  });
}

/**
 * Has iOS leave the page where it is when a message box or a text field takes the focus. It would move all of it, to have the box in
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

/** Whether a finger on `target` has something else than the page to move that way. */
function movesOwn(target: Element, isSideways: boolean): boolean {
  // Its ticks end with a move that the page takes from it.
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

/** Two fingers were on the page since it last had its own size. An iPhone also gives a scale of 1.18 for a while once it was turned, when nothing is larger. */
let hasPinched = false;
/** A finger moves the part that shows of a page that was pinched larger. */
export const isZoomed = (): boolean => hasPinched && (window.visualViewport?.scale ?? 1) > 1;

/** Where a finger landed, and whether the page keeps still under it once it is clear which way it goes. */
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

/**
 * Has a finger scroll what it is on, and never the page as a whole. With a keyboard over the page iOS lets a finger push
 * all of it, and it goes on for a second after the finger has let go. Scrolling back meanwhile doesn't end that: the
 * page shakes between the two.
 */
function holdStill(event: TouchEvent): void {
  const [touch] = event.touches;
  const target = elementOf(event.target);
  if (finger === undefined || touch === undefined || target === null || isZoomed()) {
    return;
  }
  const across = Math.abs(touch.clientX - finger.x);
  const down = Math.abs(touch.clientY - finger.y);
  // iOS hears no press once a move was kept from it, and no finger rests quite still.
  if (finger.isHeld === undefined && Math.max(across, down) <= SWIPED) {
    return;
  }
  finger.isHeld ??= !movesOwn(target, across > down);
  if (finger.isHeld && event.cancelable) {
    event.preventDefault();
  }
}

let said: (() => number) | undefined;
/** What iOS says the keyboard leaves. `visualViewport.height` says what the page takes for true once it follows the keyboard. */
export const saidHeight = (): number =>
  said?.() ?? window.visualViewport?.height ?? root.clientHeight;

/** The menus of our components are laid out by `visualViewport` too, so they get the height that the page goes by. */
function correct(viewport: VisualViewport, believed: () => number | undefined): void {
  const ofAll = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height");
  const ask = () => Number(ofAll?.get?.call(viewport));
  said = ask;
  Object.defineProperty(viewport, "height", {
    configurable: true,
    get: () => (isZoomed() ? undefined : believed()) ?? ask(),
  });
}

/** Keeps the page above a phone's keyboard, as far as `roomAbove` believes what iOS says of it. */
export function followKeyboard(viewport: VisualViewport): void {
  let believed: number | undefined;
  if (isIPhoneOrIPad) {
    correct(viewport, () => believed);
  }
  /** What was left above a keyboard that was open as the app was put away: iOS opens it again once the app is back. */
  let awaited: { height: number; until: number } | undefined;
  let resting: { as: string; taken: number; since: number } | undefined;
  /** iOS says other heights on the way, as the keyboard comes, goes or turns. */
  const keepOnceItRests = (taken: number) => {
    const as = keptAs();
    const now = performance.now();
    if (resting?.as !== as || resting.taken !== taken) {
      resting = { as, taken, since: now };
    } else if (now - resting.since >= RESTING_EVERY_MS && taken !== keptHeight()) {
      localStorage.setItem(as, String(taken));
    }
  };
  /** What is written in has the focus, and may not be in sight yet. */
  let isToShow = false;
  const show = () => {
    isToShow = false;
    const { activeElement } = document;
    if (activeElement !== null && isWritten(activeElement)) {
      bringInSight(activeElement);
    }
  };
  /** The height left above the keyboard, or undefined for all of it. */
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
    // From the caret on, as a finger can be on its way when the keyboard comes.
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
      // A frame that holds the focus is no `:focus`.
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
  /**
   * iOS takes the focus from the box in the middle of a press: a page that grew at once would move what is pressed
   * from under the finger before its click. The viewport says when the keyboard goes, or else a later measure finds it.
   */
  const refocus = () => {
    if (isWritten(document.activeElement)) {
      // Scrolled only by a later measure: the press that gave it the focus may still be on its way to a click.
      isToShow = true;
      follow();
      return;
    }
    clearTimeout(timer);
    movesUntil = performance.now() + MOVING_MS;
    timer = setTimeout(measure, MOVING_EVERY_MS);
  };
  heedFocus = refocus;
  /**
   * With what was written in gone from the page, as after an answer or on the way to another screen, the bars that waited
   * for it are back, and would cover the rest in the little room above a keyboard that is leaving.
   */
  const removed = new MutationObserver(() => {
    if (markedWritten?.isConnected === false) {
      // A press that takes the focus from it may remove it before its click.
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
  // An iPhone Duo that is opened or closed takes the focus from the app, not from the field in it.
  window.addEventListener("focus", refocus);
  window.addEventListener("blur", refocus);
  document.addEventListener("visibilitychange", comeOrGo);
  window.addEventListener("pageshow", follow);
  fit();
}
