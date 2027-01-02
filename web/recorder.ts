import type { JsonObject } from "@earendil-works/pi-durable";
import type { AppEvent } from "../src/app-events.ts";
import { tryParseJsonObject } from "../src/parse.ts";
import { onMoved } from "./hooks.ts";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { takeListMiss } from "./kept.ts";
import { outcomeOf } from "./outcome-path.ts";
import {
  isIPhoneOnItsSide,
  isZoomed,
  keptHeight,
  saidHeight,
  wasTurned,
  WRITTEN,
} from "./keyboard.ts";
import { DRAG_SURFACE } from "./haptics.ts";
import { hearNotes } from "./note.ts";
import { canPersist, fetchForOwner, ownerSignal, session, TIMEOUT_MS } from "./owner.ts";
import { elementOf } from "./swipe.ts";

// What happens in the page, for whoever looks into something that went wrong in it: agents read it as `app_events`
// (`src/session-query.ts`). It must never hold what someone wrote, nor slow the page down: while a finger or a key is
// at work it only adds to a list, and measures and sends later.

// agent-default (not a user rule): 2026-12-30 — how long what happens waits to be sent, and what is odd.
const SEND_MS = 30_000;
const SEND_ODD_MS = 3000;
// agent-default (not a user rule): 2026-12-30 — how long after a finger or a key the page counts as still.
const STILL_MS = 1000;
// agent-default (not a user rule): 2027-01-01 — how much of what is written in has to be in sight.
const A_LINE_PX = 24;
// agent-default (not a user rule): 2026-12-30 — how long things settle before they are looked at.
const SETTLED_MS = 700;
// agent-default (not a user rule): 2026-12-30 — what a page without a connection holds at most, the oldest go first.
const MOST_EVENTS = 4000;
const MOST_KEPT_CHARS = 200_000;
const MOST_BATCHES = 20;
// Browsers refuse requests that outlive their page when they hold more than 64 KiB together.
const LEAVING_CHARS = 15_000;
const PARALLEL_UPLOADS = 4;
const BATCH_CHARS = 200_000;
// agent-default (not a user rule): 2026-12-30 — a frame, a press and an answer that take longer are noted one by one.
const SLOW_FRAME_MS = 50;
const SLOW_PRESS_MS = 100;
const SLOW_ANSWER_MS = 2000;
// agent-default (not a user rule): 2026-12-30 — a finger that moves less, for less long, taps.
const TAP_PX = 10;
const TAP_MS = 500;
// agent-default (not a user rule): 2027-01-01 — how soon after a press a move is that press's doing.
const CAUSED_MS = 1000;
// agent-default (not a user rule): 2026-12-30 — how much of what the browser said of presses goes with an odd one.
const NEWS_MS = 2000;
const MOST_NEWS = 12;
// agent-default (not a user rule): 2026-12-30 — how often the same odd thing and the same error are noted.
const ODD_AGAIN_MS = 10_000;
const ERRORS_ALIKE = 5;

const { documentElement: root } = document;

const UNSENT = "kept/recorded/2";
const OPEN = "kept/recording/1";
const DEVICE = "kept/recorder/1";

const PRESSED =
  "a, button, summary, label, input, textarea, select, [role='button'], [role='option'], [role='tab'], [role='menuitem'], [contenteditable]";
const LOADING = "main .loading, main .cover";
const STREAM = /\/(?:stream|room|control)$/;

const whole = (value: number) => Math.round(value);
const shortId = () => crypto.randomUUID().slice(0, 8);

function fromStorage<T>(read: () => T): NonNullable<T> | null {
  try {
    return read() ?? null;
  } catch {
    return null;
  }
}

function restored(): Array<string> {
  if (!canPersist() || session === undefined) {
    return [];
  }
  keep("kept/recorded/1", undefined);
  const saved = fromStorage(() => localStorage.getItem(UNSENT));
  const kept = saved === null ? undefined : tryParseJsonObject(saved);
  if (kept?.["session"] !== session.id || !Array.isArray(kept["bodies"])) {
    return [];
  }
  const bodies = kept["bodies"].filter((body): body is string => typeof body === "string");
  return [...new Set(bodies)];
}

function keep(name: string, value: string | undefined): void {
  if (!canPersist()) {
    return;
  }
  try {
    if (value === undefined) {
      localStorage.removeItem(name);
    } else {
      localStorage.setItem(name, value);
    }
  } catch {
    // A full store only costs what this page could not send.
  }
}

const named = (element: Element): string => {
  const [first] = (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  return first === undefined ? element.localName : `${element.localName}.${first}`;
};

/** Which control of the page `element` is in, as the build named it from the source (`scripts/control-names.ts`). */
const controlOf = (element: Element | null | undefined): { control?: string } => {
  const control = element?.closest("[data-control]")?.getAttribute("data-control");
  return typeof control === "string" ? { control } : {};
};

/** Where an element is, never what it holds or is called, which may be what someone wrote. */
export function describe(element: Element | null): string | null {
  if (element === null) {
    return null;
  }
  const parts = [named(element)];
  const { parentElement } = element;
  if (parentElement !== null && parentElement.childElementCount > 1) {
    parts[0] += `:${[...parentElement.children].indexOf(element) + 1}`;
  }
  for (
    let above = parentElement;
    above !== null && above !== document.body && parts.length < 4;
    above = above.parentElement
  ) {
    // The component library's own wrappers say little of where something is.
    if (above.hasAttribute("class") && !above.className.toString().includes("-module_")) {
      parts.unshift(named(above));
    }
  }
  return parts.join(" > ");
}

const standardMessage =
  /^(?:ResizeObserver loop completed with undelivered notifications\.|Script error\.|(?:TypeError: )?(?:Load failed|Failed to fetch))$/;
const errorType =
  /^(?:Uncaught )?(?:TypeError|SyntaxError|ReferenceError|RangeError|AbortError|SecurityError|QuotaExceededError|NetworkError|Error)\b/;
const problem = (message: string) =>
  standardMessage.test(message) ? message : `${errorType.exec(message)?.[0] ?? ""}…`;

const framesOf = (stack: string): string =>
  stack
    .slice(0, 1500)
    .split("\n")
    .flatMap((line) => {
      const frame =
        /^\s*(?:at )?([\w.$]+)?(?: \(|@)?(https?:\/\/[^/]+)(\/assets\/[\w.-]+\.js:\d+:\d+)\)?$/.exec(
          line,
        );
      return frame?.[2] === location.origin ? [`${frame[1] ?? ""}@${frame[3]}`] : [];
    })
    .join("\n");

const layoutState =
  /^data-(?:(?:inside|over|from-list|menu-cut|menu-peek|dragging-new)=|nav=(?:forward|back)|place=(?:focus|threads|scheduled|archive)|peek=(?:list|place)?|menu=open|cloud-out=(?:under|over)|color-scheme=(?:light|dark))$/;

const place = (element: Element | null): Array<number> | null => {
  if (element === null) {
    return null;
  }
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return [left, top, right, bottom].map(whole);
};

const withoutNames = (path: string) =>
  path
    .split(/[?#]/, 1)[0]
    ?.replace(
      /^(\/(?:api\/)?(?:secrets|projects|profiles|connectors|files|drafts|credentials|logins|providers|users)\/)[^/]+/,
      "$1:name",
    ) ?? "";

/** An address without the ids and names in it, so that alike requests count together. */
export const alike = (path: string): string =>
  withoutNames(path).replaceAll(/[\da-f]{8}-[\da-f-]{27}|(?<=\/)\d+(?=\/|$)/g, ":id");

const isResource = (entry: PerformanceEntry): entry is PerformanceResourceTiming =>
  entry.entryType === "resource";
const isNavigation = (entry: PerformanceEntry): entry is PerformanceNavigationTiming =>
  entry.entryType === "navigation";
const isPress = (entry: PerformanceEntry): entry is PerformanceEventTiming =>
  entry.entryType === "event";
const isDrawn = (entry: PerformanceEntry): entry is LargestContentfulPaint =>
  entry.entryType === "largest-contentful-paint";
const isShift = (
  entry: PerformanceEntry,
): entry is PerformanceEntry & { value: number; hadRecentInput: boolean } =>
  entry.entryType === "layout-shift";

const writes = () => document.activeElement?.matches(WRITTEN) === true;
const touchAt = ({ touches, changedTouches }: TouchEvent) => ({
  touch: changedTouches[0],
  fingers: touches.length,
});
const stackOf = (error: unknown): JsonObject =>
  error instanceof Error && typeof error.stack === "string" ? { stack: framesOf(error.stack) } : {};

/** Records what happens from now on; returns the way to stop. */
export function record(): () => void {
  const over = new AbortController();
  const { signal } = over;
  const visit = crypto.randomUUID();
  const heldDevice = fromStorage(() => localStorage.getItem(DEVICE));
  const device =
    heldDevice ?? `${isIPhoneOrIPad ? "ios" : navigator.platform.split(" ")[0]}-${shortId()}`;
  if (heldDevice === null) {
    keep(DEVICE, device);
  }
  const build =
    document.querySelector<HTMLScriptElement>('script[src^="/assets/"]')?.src.split("/").at(-1) ??
    "";
  const stops: Array<() => void> = [() => over.abort()];

  let events: Array<AppEvent> = [];
  let batches = restored();
  let sent = 0;
  let dropped = 0;
  let shownAt = performance.now();
  let busyUntil = 0;

  const add = (
    kind: string,
    details?: JsonObject,
    from: readonly [at: number, path: string] = [Date.now(), location.pathname],
  ) => {
    if (signal.aborted) {
      return;
    }
    const event: AppEvent = [from[0], kind, from[1]];
    if (details !== undefined) {
      event.push(details);
    }
    events.push(event);
    if (events.length > MOST_EVENTS) {
      dropped += events.splice(0, MOST_EVENTS / 4).length;
    }
    sendIn(SEND_MS);
  };

  // Sending

  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Number.POSITIVE_INFINITY;
  const sendIn = (ms: number) => {
    const at = performance.now() + ms;
    if (at < dueAt) {
      dueAt = at;
      clearTimeout(timer);
      timer = setTimeout(sendWhenStill, ms);
    }
  };
  const sendWhenStill = () => {
    dueAt = Number.POSITIVE_INFINITY;
    const wait = busyUntil - performance.now();
    if (wait > 0) {
      sendIn(wait);
    } else {
      seal(BATCH_CHARS);
      void sendAll(false);
    }
  };
  const answers = new Map<string, { n: number; ms: number; most: number }>();
  const seal = (most: number) => {
    if (events.length === 0) {
      return;
    }
    if (answers.size > 0) {
      add(
        "answers",
        Object.fromEntries(
          [...answers].map(([path, { n, ms, most: longest }]) => [
            path,
            [n, whole(ms / n), longest],
          ]),
        ),
      );
      answers.clear();
    }
    if (dropped > 0) {
      events.push([Date.now(), "lost", location.pathname, { events: dropped }]);
      dropped = 0;
    }
    let part: Array<string> = [];
    let length = 0;
    const close = () => {
      const head = JSON.stringify({ visit, n: sent, device, build });
      batches.push(`${head.slice(0, -1)},"events":[${part.join(",")}]}`);
      sent += 1;
      part = [];
      length = 0;
    };
    for (const event of events) {
      const text = JSON.stringify(event);
      if (length > 0 && length + text.length > most) {
        close();
      }
      part.push(text);
      length += text.length + 1;
    }
    close();
    events = [];
  };
  let hasKept = batches.length > 0;
  const keepUnsent = () => {
    if (batches.length > 0 || hasKept) {
      const bodies = [...batches];
      while (
        bodies.length > 0 &&
        bodies.reduce((sum, body) => sum + body.length, 0) > MOST_KEPT_CHARS
      ) {
        bodies.shift();
      }
      hasKept = bodies.length > 0;
      keep(UNSENT, hasKept ? JSON.stringify({ session: session?.id, bodies }) : undefined);
    }
  };
  const inFlight = new Set<string>();
  /** Not through `api.ts`: it would note its own requests, and hold back a newer page while one is under way. */
  const send = async (batch: string, isLeaving: boolean) => {
    inFlight.add(batch);
    try {
      const { status } = await fetchForOwner("/api/app-events", {
        method: "POST",
        body: batch,
        priority: "low",
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        keepalive: isLeaving,
      });
      if (status === 410) {
        stop();
      }
      // One that is refused will be so again.
      if (status === 204 || status === 400 || status === 410) {
        batches = batches.filter((one) => one !== batch);
      }
    } catch {
      // Sent again with the next.
    } finally {
      inFlight.delete(batch);
    }
  };
  const sendAll = async (isLeaving: boolean) => {
    if (navigator.onLine) {
      const waiting = batches.filter((body) => !inFlight.has(body));
      const ready = waiting.slice(0, PARALLEL_UPLOADS - inFlight.size);
      await Promise.all(ready.map((body) => send(body, isLeaving)));
    }
    if (signal.aborted) {
      return;
    }
    if (batches.length > MOST_BATCHES) {
      batches = batches.slice(-MOST_BATCHES);
    }
    if (hasKept) {
      keepUnsent();
    }
    if (
      navigator.onLine &&
      !ownerSignal.aborted &&
      document.visibilityState === "visible" &&
      batches.some((body) => !inFlight.has(body))
    ) {
      sendIn(SEND_MS);
    }
  };

  // What is odd

  const viewport = window.visualViewport;
  const measured = () => ({
    left: viewport === null ? null : whole(saidHeight()),
    moved: viewport === null ? null : whole(viewport.offsetTop),
    scale: viewport?.scale ?? null,
    pageHeight: root.style.getPropertyValue("--page-height"),
  });
  /** All that tells where things are. It lays the page out, so only once things have settled. */
  const layout = () => ({
    ...measured(),
    window: [window.innerWidth, window.innerHeight],
    page: [root.clientWidth, root.clientHeight],
    scrolled: whole(window.scrollY),
    kept: fromStorage(keptHeight),
    wasTurned: fromStorage(wasTurned),
    focused: describe(document.activeElement),
    focusedAt: place(document.activeElement),
    boxAt: place(document.querySelector(".field")),
    mainAt: place(document.querySelector("main")),
    inMiddle: describe(document.elementFromPoint(root.clientWidth / 2, root.clientHeight / 2)),
    state: [root, document.querySelector("main")].flatMap((element) =>
      [...(element?.attributes ?? [])].flatMap(({ name, value }) =>
        layoutState.test(`${name}=${value}`) ? [`${name}=${value}`] : [],
      ),
    ),
    hasFocus: document.hasFocus(),
    shownFor: whole(performance.now() - shownAt),
  });
  const oddAt = new Map<string, number>();
  const odd = (what: string, more: JsonObject = {}) => {
    const now = performance.now();
    if (now - (oddAt.get(what) ?? Number.NEGATIVE_INFINITY) > ODD_AGAIN_MS) {
      oddAt.set(what, now);
      add("odd", { what, ...more, ...layout() });
      sendIn(SEND_ODD_MS);
    }
  };
  let lastRoom = viewport === null ? undefined : saidHeight();
  /** iOS at times changes the room a keyboard leaves without an event. */
  const lookAtRoom = (isTold: boolean) => {
    if (viewport !== null && (isTold || saidHeight() !== lastRoom)) {
      lastRoom = saidHeight();
      add("room", { ...measured(), isWriting: writes(), ...(!isTold && { isUntold: true }) });
    }
  };
  const look = (checkingAgain = false) => {
    lookAtRoom(false);
    if (document.visibilityState !== "visible" || viewport === null || isZoomed()) {
      return;
    }
    const isWriting = writes();
    const left = saidHeight();
    if (left <= 0) {
      odd("keyboard as high as the screen");
    } else if (!isWriting && document.activeElement?.localName !== "iframe") {
      if (left < root.clientHeight - 50) {
        if (checkingAgain) {
          odd("keyboard that is not there");
        } else {
          looking = setTimeout(() => look(true), SETTLED_MS);
        }
      }
    } else if (isWriting) {
      const given = Number.parseFloat(root.style.getPropertyValue("--page-height"));
      const isOnItsSide = isIPhoneOnItsSide();
      if (given > 0 && !isOnItsSide && Math.abs(given - left) > 1) {
        odd("page height differs from the viewport");
      }
      const [, top = 0, , bottom = 0] = place(document.activeElement) ?? [];
      const to =
        viewport.offsetTop + (isOnItsSide && given > 0 ? given : Math.min(left, given || left));
      const inSight = Math.min(bottom, to) - Math.max(top, viewport.offsetTop);
      if (inSight < Math.min(bottom - top, A_LINE_PX)) {
        if (checkingAgain) {
          odd("box out of sight");
        } else {
          looking = setTimeout(() => look(true), SETTLED_MS);
        }
      }
    }
    if ((place(document.querySelector("main"))?.[3] ?? 0) < 100) {
      odd("page without height");
    }
  };
  let looking: ReturnType<typeof setTimeout> | undefined;
  const lookSoon = () => {
    clearTimeout(looking);
    looking = setTimeout(look, SETTLED_MS);
  };

  // Frames, only while something moves

  let framesUntil = 0;
  let isWatching = false;
  const watchFrames = (ms: number, why: string) => {
    framesUntil = Math.max(framesUntil, performance.now() + ms);
    if (isWatching) {
      return;
    }
    isWatching = true;
    let last = 0;
    let from = 0;
    let frames = 0;
    let slow = 0;
    let most = 0;
    const pulls: Record<string, { frames: number; slow: number; most: number }> = {};
    const step = (now: number) => {
      if (last === 0) {
        from = now;
      } else {
        const took = now - last;
        frames += 1;
        slow += took > SLOW_FRAME_MS ? 1 : 0;
        most = Math.max(most, took);
        const where = document.querySelector("[data-pulled]")?.getAttribute("data-pulled");
        if (where) {
          const pull = (pulls[where] ??= { frames: 0, slow: 0, most: 0 });
          pull.frames += 1;
          pull.slow += took > SLOW_FRAME_MS ? 1 : 0;
          pull.most = Math.max(pull.most, whole(took));
        }
      }
      last = now;
      if (now < framesUntil && document.visibilityState === "visible" && !signal.aborted) {
        requestAnimationFrame(step);
        return;
      }
      isWatching = false;
      if (slow > 0) {
        add("slow frames", {
          why,
          ms: whole(now - from),
          frames,
          slow,
          most: whole(most),
          ...(Object.keys(pulls).length > 0 && { pulls }),
        });
      }
    };
    requestAnimationFrame(step);
  };

  // Visits

  const lastVisit = fromStorage(() => localStorage.getItem(OPEN));
  const isApp = window.matchMedia("(display-mode: standalone)").matches;
  // Several tabs of a browser would take each other's visits for cut off.
  if (isApp && lastVisit !== null) {
    add("last visit was cut off", { last: lastVisit });
  }
  const markOpen = () =>
    keep(OPEN, document.visibilityState === "visible" ? `${visit} ${Date.now()}` : undefined);
  markOpen();
  const navigation = performance.getEntriesByType("navigation").find(isNavigation);
  add("opened", {
    agent: navigator.userAgent,
    screen: [screen.width, screen.height, devicePixelRatio],
    isApp,
    isTouch: window.matchMedia("(pointer: coarse)").matches,
    isStill: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: navigator.language,
    online: navigator.onLine,
    cores: navigator.hardwareConcurrency,
    keptThings: fromStorage(() => localStorage.length),
    hasWorker: "serviceWorker" in navigator && navigator.serviceWorker.controller !== null,
    recordedFrom: whole(performance.now()),
    names: true,
    ...(navigation !== undefined && {
      how: navigation.type,
      firstByte: whole(navigation.responseStart),
      ready: whole(navigation.domInteractive),
      loaded: whole(navigation.loadEventEnd),
    }),
    ...layout(),
  });

  const heard = { capture: true, passive: true, signal };
  const leave = () => {
    keep(OPEN, undefined);
    finishWriting();
    seal(LEAVING_CHARS);
    keepUnsent();
    void sendAll(true);
  };
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") {
        shownAt = performance.now();
        add("brought back", measured());
        markOpen();
        watchFrames(1000, "brought back");
        startWriting(document.activeElement);
        lookSoon();
      } else {
        add("put away");
        leave();
      }
    },
    heard,
  );
  for (const type of ["pageshow", "pagehide"] as const) {
    window.addEventListener(
      type,
      ({ persisted }) => {
        add(type, { isKept: persisted });
        if (type === "pagehide") {
          leave();
        }
      },
      heard,
    );
  }
  window.addEventListener(
    "orientationchange",
    () => {
      add("turned", { ...measured(), window: [window.innerWidth, window.innerHeight] });
      lookSoon();
    },
    heard,
  );
  for (const type of ["online", "offline"] as const) {
    window.addEventListener(
      type,
      () => {
        add(type);
        if (type === "online") {
          sendIn(SEND_ODD_MS);
        }
      },
      heard,
    );
  }
  for (const type of ["focus", "blur"] as const) {
    window.addEventListener(
      type,
      ({ target }) => {
        if (target === window) {
          add(`window ${type}`);
        }
      },
      heard,
    );
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => add("new service worker"),
      heard,
    );
  }

  // Where the reader goes

  let response: { went: boolean; clickedOn?: Element | null } | undefined;
  let lastAct: { by: "tap" | "hold" | "swipe" | "click" | "key" | "back"; at: number } | undefined;
  const acted = (by: NonNullable<typeof lastAct>["by"]) => {
    lastAct = { by, at: performance.now() };
  };
  /** What led to another place: a press or a key of the reader's, the browser's way back, or the page by itself. */
  const causeOfMove = () => {
    if (finger !== undefined) {
      return Math.hypot(finger.toX - finger.x, finger.toY - finger.y) > TAP_PX ? "swipe" : "tap";
    }
    return lastAct !== undefined && performance.now() - lastAct.at < CAUSED_MS
      ? lastAct.by
      : "page";
  };
  window.addEventListener(
    "popstate",
    () => {
      if (finger === undefined && causeOfMove() === "page") {
        acted("back");
      }
    },
    heard,
  );
  window.addEventListener("keydown", () => acted("key"), heard);
  let path = location.pathname;
  let stopArrival: (() => void) | undefined;
  stops.push(
    onMoved(() => {
      const from = path;
      path = location.pathname;
      if (from === path) {
        return;
      }
      if (response) {
        response.went = true;
      }
      add("went", { from, by: causeOfMove() });
      watchFrames(1000, "went");
      const at = performance.now();
      stopArrival?.();
      let frame = 0;
      let observer: MutationObserver | undefined;
      let fallback: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        if (frame !== 0) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
        observer?.disconnect();
        observer = undefined;
        clearTimeout(fallback);
        fallback = undefined;
        if (stopArrival === cancel) {
          stopArrival = undefined;
        }
      };
      const finish = () => {
        cancel();
        add("arrived", { ms: whole(performance.now() - at) });
      };
      const check = () => {
        frame = 0;
        if (signal.aborted) {
          cancel();
          return;
        }
        const ms = whole(performance.now() - at);
        if (document.querySelector(LOADING) === null || ms > 20_000) {
          finish();
          return;
        }
        if (observer === undefined) {
          const target = document.querySelector("main") ?? document.body;
          if (target !== null) {
            observer = new MutationObserver(() => {
              if (frame === 0) {
                frame = requestAnimationFrame(check);
              }
            });
            observer.observe(target, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ["class"],
            });
          }
        }
      };
      stopArrival = cancel;
      frame = requestAnimationFrame(check);
      fallback = setTimeout(finish, 20_000);
      lookSoon();
    }),
  );

  // The keyboard and what it does to the page

  let pans = 0;
  let farthest = 0;
  let panned: ReturnType<typeof setTimeout> | undefined;
  const endPan = () => {
    const isWriting = writes();
    if (pans > 0) {
      add("page moved", { times: pans, most: farthest, isWriting });
      if (pans > 2 && isWriting) {
        odd("page jumps while writing", { times: pans, most: farthest });
      }
    }
    pans = 0;
    farthest = 0;
  };
  if (viewport !== null) {
    viewport.addEventListener(
      "resize",
      () => {
        lookAtRoom(true);
        lookSoon();
      },
      heard,
    );
    viewport.addEventListener(
      "scroll",
      () => {
        if (viewport.offsetTop > 0) {
          pans += 1;
          farthest = Math.max(farthest, whole(viewport.offsetTop));
          clearTimeout(panned);
          panned = setTimeout(endPan, SETTLED_MS);
        }
      },
      heard,
    );
  }

  // Writing: that, how much and how smoothly, never what

  let writing:
    | {
        on: string | null;
        control?: string;
        from: number;
        keys: number;
        deleted: number;
        slow: number;
        most: number;
      }
    | undefined;
  const startWriting = (element: Element | null) => {
    if (writing === undefined && element?.matches(WRITTEN) === true) {
      writing = {
        on: describe(element),
        ...controlOf(element),
        from: performance.now(),
        keys: 0,
        deleted: 0,
        slow: 0,
        most: 0,
      };
    }
  };
  const finishWriting = () => {
    if (writing !== undefined) {
      const { from, most, ...rest } = writing;
      writing = undefined;
      add("wrote", { ...rest, most: whole(most), ms: whole(performance.now() - from) });
    }
  };
  const focus = ({ type, target }: FocusEvent) => {
    const element = elementOf(target);
    finishWriting();
    if (type === "focusin") {
      startWriting(element);
    }
    if (element?.matches(WRITTEN) === true) {
      add(type === "focusin" ? "focused" : "left", { on: describe(element), ...measured() });
      lookSoon();
    }
  };
  if (document.activeElement?.matches(WRITTEN) === true) {
    add("focused", { on: describe(document.activeElement), ...measured() });
  }
  document.addEventListener("focusin", focus, heard);
  document.addEventListener(
    "toggle",
    ({ target }) => {
      if (elementOf(target)?.matches(".turn-to-write:popover-open") === true) {
        odd("no room to write, turn-upright prompt shown");
      }
    },
    heard,
  );
  document.addEventListener("focusout", focus, heard);
  let isDrawing = false;
  document.addEventListener(
    "beforeinput",
    ({ inputType, timeStamp }) => {
      const now = performance.now();
      busyUntil = now + STILL_MS;
      const current = writing;
      if (current === undefined) {
        return;
      }
      current.keys += 1;
      lookSoon();
      if (inputType.startsWith("delete")) {
        current.deleted += 1;
      }
      if (!isDrawing) {
        isDrawing = true;
        requestAnimationFrame((drawn) => {
          isDrawing = false;
          const took = drawn - timeStamp;
          current.most = Math.max(current.most, took);
          current.slow += took > SLOW_PRESS_MS ? 1 : 0;
        });
      }
    },
    heard,
  );

  // Fingers and presses

  /** What the browser said of the latest presses, for finding out what it left out or said late. */
  let news: Array<{ type: string; by: string; at: number; late: number }> = [];
  for (const type of [
    "pointerdown",
    "pointerup",
    "pointercancel",
    "touchstart",
    "touchend",
    "touchcancel",
    "mousedown",
  ] as const) {
    window.addEventListener(
      type,
      (event) => {
        const at = event.timeStamp;
        news = [
          ...news.filter((one) => at - one.at < NEWS_MS).slice(1 - MOST_NEWS),
          {
            type,
            by: "pointerType" in event ? event.pointerType : "",
            at,
            late: performance.now() - at,
          },
        ];
      },
      heard,
    );
  }
  const newsUntil = (now: number) =>
    news
      .filter(({ at }) => now - at < NEWS_MS)
      .map(({ type, by, at, late }) => [type, by, whole(at - now), whole(late)]);

  let finger:
    | {
        x: number;
        y: number;
        toX: number;
        toY: number;
        at: number;
        late: number;
        fingers: number;
        on: Element | null;
      }
    | undefined;
  let touchedAt = Number.NEGATIVE_INFINITY;
  let unheard: Array<number> = [];
  document.addEventListener(
    "touchstart",
    (event) => {
      const { touch, fingers } = touchAt(event);
      const now = performance.now();
      busyUntil = now + STILL_MS;
      if (touch === undefined || (finger !== undefined && fingers > 1)) {
        if (finger !== undefined) {
          finger.fingers = Math.max(finger.fingers, fingers);
        }
        return;
      }
      const { clientX: x, clientY: y } = touch;
      response = { went: false };
      finger = {
        x,
        y,
        toX: x,
        toY: y,
        at: now,
        late: now - event.timeStamp,
        fingers,
        on: elementOf(event.target),
      };
    },
    heard,
  );
  document.addEventListener(
    "touchmove",
    (event) => {
      const { touch } = touchAt(event);
      if (finger !== undefined && touch !== undefined) {
        finger.toX = touch.clientX;
        finger.toY = touch.clientY;
        busyUntil = performance.now() + STILL_MS;
        watchFrames(300, "finger");
      }
    },
    heard,
  );
  const lifted = (event: TouchEvent) => {
    if (finger === undefined || response === undefined || touchAt(event).fingers > 0) {
      return;
    }
    const { x, y, toX, toY, at, late, fingers, on } = finger;
    finger = undefined;
    const now = performance.now();
    const liftedFrom = [Date.now(), location.pathname] as const;
    busyUntil = now + STILL_MS;
    touchedAt = now;
    // These answer the finger themselves, not a press: the haptic strip and an agent's screen.
    const isOwn = (on?.closest(`${DRAG_SURFACE}, .desktop .screen`) ?? null) !== null;
    const pressed = isOwn ? null : (on?.closest(PRESSED) ?? null);
    const said: JsonObject = {
      at: [whole(x), whole(y)],
      on: describe(pressed ?? on),
      ...controlOf(on),
      ms: whole(now - at),
      ...(late > SLOW_PRESS_MS && { late: whole(late) }),
      ...(fingers > 1 && { fingers }),
      ...(news.some((one) => one.at >= at - SLOW_PRESS_MS && one.late > SLOW_PRESS_MS) && {
        news: newsUntil(now),
      }),
    };
    if (event.type === "touchcancel" || Math.hypot(toX - x, toY - y) > TAP_PX) {
      response = undefined;
      watchFrames(600, "finger");
      acted("swipe");
      add("swiped", {
        ...said,
        by: [whole(toX - x), whole(toY - y)],
        ...(event.type === "touchcancel" && { isTaken: true }),
      });
      return;
    }
    if (now - at > TAP_MS) {
      response = undefined;
      acted("hold");
      add("held", said);
      return;
    }
    acted("tap");
    const answer = response;
    // The press itself comes a moment after the finger has left, or never.
    setTimeout(() => {
      if (signal.aborted) {
        return;
      }
      if (response === answer) {
        response = undefined;
      }
      const { clickedOn, went } = answer;
      const isHeard = clickedOn !== undefined || went || isOwn;
      add("tapped", { ...said, ...(!isHeard && { isUnheard: true }) }, liftedFrom);
      if (
        pressed?.isConnected === true &&
        clickedOn?.isConnected === true &&
        !pressed.contains(clickedOn) &&
        !clickedOn.contains(pressed)
      ) {
        odd("press landed elsewhere", {
          on: describe(pressed),
          at: [whole(x), whole(y)],
          landedOn: describe(clickedOn),
        });
      }
      unheard = isHeard ? [] : [...unheard.filter((one) => now - one < 4000), now];
      if (pressed !== null && !isHeard && pressed.isConnected) {
        odd("press without effect", { on: describe(pressed), at: [whole(x), whole(y)] });
      } else if (unheard.length > 3) {
        odd("taps without effect", { at: [whole(x), whole(y)] });
      }
    }, 400);
  };
  document.addEventListener("touchend", lifted, heard);
  document.addEventListener("touchcancel", lifted, heard);
  // Listened to on the window, which hears of a press before what stops it further down.
  window.addEventListener(
    "click",
    (event) => {
      const clickedAt = performance.now();
      if (response) {
        response.clickedOn ??= elementOf(event.target);
      }
      // iOS says "mouse" of a tap too.
      if (
        "pointerType" in event &&
        event.pointerType === "mouse" &&
        clickedAt - touchedAt > STILL_MS
      ) {
        const element = elementOf(event.target);
        acted("click");
        add("clicked", {
          at: [whole(event.clientX), whole(event.clientY)],
          on: describe(element?.closest(PRESSED) ?? element),
          ...controlOf(element),
          ms: whole(event.timeStamp - clickedAt),
          news: newsUntil(clickedAt),
        });
      }
    },
    heard,
  );
  document.addEventListener(
    "contextmenu",
    ({ target }) => add("menu asked", { on: describe(elementOf(target)) }),
    heard,
  );

  // What goes wrong

  const errors = new Map<string, number>();
  const wrong = (kind: string, message: string, more: JsonObject = {}) => {
    const times = (errors.get(message) ?? 0) + 1;
    errors.set(message, times);
    if (times <= ERRORS_ALIKE) {
      add(kind, {
        message: kind === "error" || kind === "unhandled" ? problem(message) : message,
        times,
        ...more,
      });
      sendIn(SEND_ODD_MS);
    }
  };
  window.addEventListener(
    "error",
    (event) => {
      const element = event.target === window ? null : elementOf(event.target);
      if (element === null) {
        wrong("error", event.message, stackOf(event.error));
      } else {
        wrong("not loaded", describe(element) ?? "");
      }
    },
    heard,
  );
  window.addEventListener(
    "unhandledrejection",
    ({ reason }) =>
      wrong(
        "unhandled",
        reason instanceof Error || typeof reason === "string" ? String(reason) : "…",
        stackOf(reason),
      ),
    heard,
  );
  document.addEventListener(
    "securitypolicyviolation",
    ({ violatedDirective, blockedURI }) =>
      wrong(
        "blocked",
        `${violatedDirective} ${/^(?:https?|blob|data):/.exec(blockedURI)?.[0] ?? "…"}`,
      ),
    heard,
  );
  const missing = takeListMiss();
  if (missing !== undefined) {
    add("list missing", missing);
  }
  hearNotes((kind, details) => {
    if (details === undefined) {
      add(kind);
      return;
    }
    if (kind === "did") {
      add(kind, { what: outcomeOf(details) });
      return;
    }
    const { error, under, path } = details;
    add(kind, {
      ...details,
      ...(typeof error === "string" && { error: problem(error) }),
      ...(typeof under === "string" && { under: framesOf(under) }),
      ...(typeof path === "string" && { path: withoutNames(path) }),
    });
  });
  stops.push(() => hearNotes(undefined));

  // What the browser measures by itself

  const answered = ({
    name,
    startTime,
    duration,
    ...timing
  }: Pick<
    PerformanceResourceTiming,
    "name" | "startTime" | "duration" | "requestStart" | "responseStart" | "transferSize"
  >) => {
    const { origin, pathname } = new URL(name, location.href);
    if (
      origin !== location.origin ||
      !pathname.startsWith("/api/") ||
      pathname === "/api/app-events"
    ) {
      return;
    }
    const about = alike(pathname);
    const ms = whole(duration);
    if (STREAM.test(pathname)) {
      add("stream ended", { path: withoutNames(pathname), ms });
      return;
    }
    const before = answers.get(about) ?? { n: 0, ms: 0, most: 0 };
    answers.set(about, { n: before.n + 1, ms: before.ms + ms, most: Math.max(before.most, ms) });
    if (ms > SLOW_ANSWER_MS) {
      const { requestStart, responseStart, transferSize } = timing;
      add("slow answer", {
        path: about,
        ms,
        ...(requestStart > 0 && {
          queued: whole(requestStart - startTime),
          waited: whole(responseStart - requestStart),
        }),
        bytes: transferSize,
      });
    }
  };
  const measuredByBrowser = (entry: PerformanceEntry) => {
    const { name, startTime, duration } = entry;
    if (isResource(entry)) {
      const { requestStart, responseStart, transferSize } = entry;
      answered({ name, startTime, duration, requestStart, responseStart, transferSize });
    } else if (isPress(entry)) {
      if (entry.interactionId > 0) {
        add("slow press", {
          name,
          ms: whole(duration),
          waited: whole(entry.processingStart - startTime),
          worked: whole(entry.processingEnd - entry.processingStart),
          on: describe(elementOf(entry.target)),
        });
      }
    } else if (isDrawn(entry)) {
      add("drawn", { ms: whole(startTime), on: describe(entry.element) });
    } else if (isShift(entry)) {
      if (entry.value > 0.05 && !entry.hadRecentInput) {
        add("shifted", { by: Math.round(entry.value * 1000) / 1000 });
      }
    } else if (entry.entryType === "longtask") {
      add("busy", { ms: whole(duration) });
    } else {
      add("painted", { name, ms: whole(startTime) });
    }
  };
  for (const type of [
    "resource",
    "longtask",
    "paint",
    "largest-contentful-paint",
    "layout-shift",
    "event",
  ]) {
    if (PerformanceObserver.supportedEntryTypes.includes(type)) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          measuredByBrowser(entry);
        }
      });
      observer.observe({
        type,
        buffered: true,
        ...(type === "event" && { durationThreshold: SLOW_PRESS_MS }),
      });
      stops.push(() => observer.disconnect());
    }
  }

  startWriting(document.activeElement);
  lookSoon();
  let isOver = false;
  const stop = () => {
    if (!isOver) {
      isOver = true;
      clearTimeout(timer);
      clearTimeout(looking);
      stopArrival?.();
      clearTimeout(panned);
      keep(OPEN, undefined);
      keep(UNSENT, undefined);
      for (const end of stops) {
        end();
      }
    }
  };
  return stop;
}
