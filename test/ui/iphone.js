/**
 * What an iPhone does that Chrome doesn't, put in the preview before the page's own script: its keyboard covers the page
 * instead of making it smaller, and a finger that has nothing to scroll pushes all of the page, which then goes on by
 * itself for a second. How far and how long was measured on an iPhone simulator with iOS 27. So was that a finger on the
 * results of Search pushes the page too while the keyboard is there, and that a press is lost once a move was prevented.
 */
{
  const KEYBOARD_PX = 396;
  // What the keyboard covers by how wide the page is: on a real iPhone 18 Pro with a row of suggestions, and on simulators of an iPhone Duo and an iPad Pro.
  const KEYBOARDS = new Map([
    [874, 292],
    [466, 320],
    [951, 295],
    [669, 364],
    [1032, 403],
    [1376, 498],
    // agent-default (not a user rule): 2026-12-31 — of an iPad mini, not measured: Apple's 353 with the bar above it.
    [1133, 408],
  ]);
  // agent-default (not a user rule): 2026-12-31 — the share of a page of any other size on its side, as of the iPhone's.
  const SIDEWAYS_SHARE = 0.62;
  const OPENS_MS = 100;
  const SLOP_PX = 10;
  const SPEED_MS = 50;
  const FADES_MS = 330;
  const REST_PX = 0.5;
  const WRITTEN =
    "textarea, [contenteditable='true'], input:not([type]), input:is([type='text'], [type='search'], [type='email'], [type='url'], [type='tel'], [type='number'], [type='password'])";

  function scrollerOf(target, isSideways) {
    for (let up = target; up !== null && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up);
      const overflow = isSideways ? style.overflowX : style.overflowY;
      const room = isSideways ? up.scrollWidth - up.clientWidth : up.scrollHeight - up.clientHeight;
      if (style.touchAction === "none") {
        return undefined;
      }
      if (room >= 1 && (overflow === "auto" || overflow === "scroll")) {
        return covered > 0 && up.closest(".palette") !== null ? "page" : up;
      }
    }
    return isSideways ? undefined : "page";
  }
  Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
  // An iPhone has a touch pointer, no Vibration API, and <input type="checkbox" switch> for haptics.
  delete Navigator.prototype.vibrate;
  if (!("switch" in HTMLInputElement.prototype)) {
    Object.defineProperty(HTMLInputElement.prototype, "switch", {
      configurable: true,
      get() {
        return this.hasAttribute("switch");
      },
      set(value) {
        this.toggleAttribute("switch", Boolean(value));
      },
    });
  }
  const askMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const list = askMedia(query);
    if (
      query === "(pointer: coarse)" ||
      query === "(hover: hover) and (pointer: fine)" ||
      query === "(any-hover: hover)"
    ) {
      return {
        get matches() {
          return query === "(any-hover: hover)"
            ? window.trackpad === true
            : query === "(pointer: coarse)";
        },
        media: list.media,
        onchange: null,
        addEventListener: (...args) => list.addEventListener(...args),
        removeEventListener: (...args) => list.removeEventListener(...args),
        addListener: (...args) => list.addListener(...args),
        removeListener: (...args) => list.removeListener(...args),
        dispatchEvent: (event) => list.dispatchEvent(event),
      };
    }
    return list;
  };
  // Its share sheet, which covers the page and leaves nothing in it.
  navigator.canShare = () => true;
  window.shareSheets = 0;
  navigator.share = () => {
    window.shareSheets++;
    return Promise.resolve();
  };
  const viewport = window.visualViewport;
  /**
   * What a real iPhone said while its keyboard was up once it had been turned, on 30 December 2026 to 1 January 2027: the
   * bar above its keys alone, no keyboard, one higher than the screen, the one of the other side, and nonsense.
   */
  const OTHER_SIDES = new Map([
    [951, 669],
    [669, 951],
    [1032, 1376],
    [1376, 1032],
    [744, 1133],
  ]);
  const MISREPORTS = {
    bar: (whole) => whole - 68,
    none: (whole) => whole,
    screen: () => -62,
    "other side": (whole) =>
      whole - (KEYBOARDS.get(OTHER_SIDES.get(window.innerWidth)) ?? (whole < 500 ? 396 : 292)),
    nonsense: () => -33_554_432,
  };
  let covered = 0;
  let misreport = sessionStorage.getItem("misreport") ?? undefined;
  let turns = 0;
  const keyboardHere = () =>
    KEYBOARDS.get(window.innerWidth) ??
    (window.innerWidth > window.innerHeight
      ? Math.round(window.innerHeight * SIDEWAYS_SHARE)
      : KEYBOARD_PX);
  /**
   * Where the keyboard truly begins, which no page on a phone can ask. As a device turns, the keys of one side fade into
   * those of the other, while iOS goes on telling of the first: for 112 ms on a simulator of an iPhone Duo with iOS 27.1.
   * Until then, the lower of the two is what a page can be held against.
   */
  window.keyboardTop = () => window.innerHeight - Math.min(covered, keyboardHere());
  /** iOS gives the screen as it is upright; a browser's bars take some of the height. */
  window.browserBars = 0;
  Object.defineProperties(window.screen, {
    width: { get: () => Math.min(window.innerWidth, window.innerHeight + window.browserBars) },
    height: { get: () => Math.max(window.innerWidth, window.innerHeight + window.browserBars) },
  });
  let pushed = 0;
  let reported;
  let sideways = window.innerWidth > window.innerHeight;
  Object.defineProperties(VisualViewport.prototype, {
    height: {
      configurable: true,
      get: () =>
        reported ??
        (covered > 0 && misreport !== undefined
          ? MISREPORTS[misreport](window.innerHeight)
          : window.innerHeight - covered),
    },
    offsetTop: { get: () => pushed },
    pageTop: { get: () => pushed },
  });
  const push = (to) => {
    const next = Math.min(Math.max(to, 0), covered);
    if (next !== pushed) {
      pushed = next;
      // The page hears of it a frame later, when it shows already.
      requestAnimationFrame(() => viewport.dispatchEvent(new Event("scroll")));
    }
  };
  window.scrollTo = () => push(0);

  const follow = () =>
    setTimeout(() => {
      const isWritten =
        document.hasFocus() &&
        (document.activeElement?.matches(WRITTEN) === true ||
          (document.activeElement?.localName === "iframe" && isWrittenInFrame));
      const next = isWritten ? keyboardHere() : 0;
      if (next !== covered) {
        covered = next;
        push(pushed);
        viewport.dispatchEvent(new Event("resize"));
      }
    }, OPENS_MS);
  window.addEventListener("resize", () => {
    const turned = window.innerWidth > window.innerHeight;
    if (sideways !== turned) {
      sideways = turned;
      if (window.misreportsOnceTurned) {
        misreport = ["bar", "screen", "other side", "nonsense", "none", undefined][turns++ % 6];
      }
      window.dispatchEvent(new Event("orientationchange"));
    }
    follow();
  });
  // https://bugs.webkit.org/show_bug.cgi?id=323322 — what WebKit reports after a turn can differ from what is covered.
  window.addEventListener("report-room", ({ detail }) => {
    reported = detail;
    viewport.dispatchEvent(new Event("resize"));
  });
  window.addEventListener("misreport", ({ detail }) => {
    misreport = detail ?? undefined;
    viewport.dispatchEvent(new Event("resize"));
  });
  // An iPhone Duo that is opened takes the focus from the app and its keyboard with it, and leaves `activeElement` as it was.
  window.addEventListener("lose-focus", () => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
    follow();
  });
  window.addEventListener("regain-focus", () => {
    delete document.hasFocus;
    window.dispatchEvent(new Event("focus"));
    follow();
  });
  document.addEventListener("focusin", follow);
  // A page sees nothing of what is written in a frame of another origin, but its keyboard comes all the same.
  let isWrittenInFrame = false;
  window.addEventListener("message", ({ data }) => {
    if (data?.kind === "written") {
      isWrittenInFrame = "top" in data;
      follow();
    }
  });
  // A field removed by its own blur handler no longer sends focusout to the document in Chrome.
  document.addEventListener("blur", follow, { capture: true });

  // A one-shot timer that begins as a finger lands holds the click back until it has run: `web/rest-timer.ts`.
  const HOLDS_MS = 400;
  // agent-default (not a user rule): 2026-12-31 — a click that waits less than this is not felt.
  const FELT_MS = 50;
  const startTimer = window.setTimeout.bind(window);
  window.heldClicks = new Set();
  window.setTimeout = (run, ms = 0, ...args) => {
    const { type, target } = window.event ?? {};
    if ((type === "touchstart" || type === "pointerdown") && ms > FELT_MS && ms <= HOLDS_MS) {
      window.heldClicks.add(`${ms} ms after a press on ${target.className || target.nodeName}`);
    }
    return startTimer(run, ms, ...args);
  };

  let finger;
  let glide = 0;
  let isPressLost = false;
  addEventListener(
    "click",
    (event) => {
      if (isPressLost && event.isTrusted) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    { capture: true },
  );
  const moveBy = (what, isSideways, by) => {
    if (what === "page") {
      push(pushed + by);
    } else {
      what.scrollBy({ [isSideways ? "left" : "top"]: by, behavior: "instant" });
    }
  };
  addEventListener("touchstart", ({ target, touches: [touch] }) => {
    cancelAnimationFrame(glide);
    isPressLost = false;
    finger = { target, x: touch.clientX, y: touch.clientY, trail: [] };
  });
  addEventListener("touchmove", (event) => {
    const [touch] = event.touches;
    isPressLost ||= event.defaultPrevented;
    if (finger === undefined || (finger.what === undefined && event.defaultPrevented)) {
      finger = undefined;
      return;
    }
    const across = finger.x - touch.clientX;
    const down = finger.y - touch.clientY;
    if (finger.what === undefined) {
      if (Math.max(Math.abs(across), Math.abs(down)) < SLOP_PX) {
        return;
      }
      finger.isSideways = Math.abs(across) > Math.abs(down);
      finger.what = scrollerOf(finger.target, finger.isSideways);
      if (finger.what === undefined) {
        finger = undefined;
        return;
      }
    }
    const by = finger.isSideways ? across : down;
    moveBy(finger.what, finger.isSideways, by);
    finger.x = touch.clientX;
    finger.y = touch.clientY;
    finger.trail = [...finger.trail, { by, at: performance.now() }];
  });
  addEventListener("touchcancel", () => {
    finger = undefined;
  });
  addEventListener("touchend", () => {
    const { what, isSideways, trail = [] } = finger ?? {};
    finger = undefined;
    if (what === undefined) {
      return;
    }
    const from = performance.now();
    const late = trail.filter(({ at }) => from - at < SPEED_MS);
    let speed = late.reduce((sum, { by }) => sum + by, 0) / SPEED_MS;
    let last = from;
    let at = pushed;
    const step = (now) => {
      // Without a keyboard the page has nowhere to go, so a swipe leaves nothing for a later keyboard to set off.
      if (what === "page" && covered === 0) {
        return;
      }
      const ms = Math.max(now - last, 0);
      last = now;
      speed *= Math.exp(-ms / FADES_MS);
      at += speed * ms;
      if (what === "page") {
        // It knows nothing of the page having been put back.
        push(at);
      } else {
        moveBy(what, isSideways, speed * ms);
      }
      if (Math.abs(speed) * FADES_MS > REST_PX) {
        glide = requestAnimationFrame(step);
      }
    };
    glide = requestAnimationFrame(step);
  });
}
