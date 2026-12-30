export type Seen = {
  /** What stayed on the page and changed place with nobody pressing, and by how much. */
  moved: Array<{ what: string; by: number }>;
  /** The most that said at once that they load. */
  loaders: number;
  texts: Array<string>;
};

// agent-default (not a user rule): 2026-12-30 — a move this small is not seen.
const SEEN_PX = 4;
// agent-default (not a user rule): 2026-12-30 — how long nothing is asked for or answered before a screen counts as there.
const QUIET_MS = 400;
// agent-default (not a user rule): 2026-12-30 — on the second visit order the stream answers after the list and snapshot.
const STREAM_LAST_MS = 800;

/**
 * Runs in the page before its own scripts: each kind of answer takes its own time, other in each `loadOrder`, and what
 * moves meanwhile is noted.
 */
export const WATCH = `(() => {
  const waitFor = (path) => {
    let hash = window.loadOrder * 7919;
    for (const letter of path.split(/[?/]/)[2] ?? "") {
      hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    }
    return 80 + (hash % 9) * 80;
  };
  let pending = 0;
  let lastAt = performance.now();
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, location.href);
    if (!pathname.startsWith("/api/")) {
      return real(input, init);
    }
    pending += 1;
    try {
      const delay = pathname.endsWith("/stream") ? (window.loadOrder === 1 ? 0 : ${STREAM_LAST_MS}) : waitFor(pathname + search);
      await new Promise((done) => setTimeout(done, delay));
      return await real(input, init);
    } finally {
      pending -= 1;
      lastAt = performance.now();
    }
  };
  let moved = [];
  let loaders = 0;
  let texts = [];
  const nameOf = (node) => {
    const element = node instanceof Element ? node : node?.parentElement;
    if (!element) return "something gone";
    const text = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/\\s+/g, " ").slice(0, 40);
    const tag = element.tagName.toLowerCase() + (typeof element.className === "string" && element.className !== "" ? "." + element.className.split(" ").join(".") : "");
    return tag + (text === "" ? "" : " “" + text + "”");
  };
  /** The cloud that covers the page until there is something on it. */
  const isOpening = () => {
    const opening = document.querySelector("#opening:not([data-off])");
    return opening !== null && getComputedStyle(opening).display !== "none";
  };
  const isStandIn = (node) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return !element || element.closest("[aria-hidden=true]") !== null || element.matches(":has(> [aria-hidden=true]:only-child)");
  };
  new PerformanceObserver((list) => {
    for (const { sources, hadRecentInput, startTime } of list.getEntries()) {
      for (const { node, previousRect: was, currentRect: is } of hadRecentInput || isOpening() ? [] : sources) {
        const by = Math.round(Math.max(Math.abs(is.top - was.top), Math.abs(is.left - was.left)));
        if (by >= ${SEEN_PX} && !isStandIn(node) && was.width > 0 && is.width > 0) {
          moved.push({ what: nameOf(node), by, at: Math.round(startTime) });
          lastAt = performance.now();
        }
      }
    }
  }).observe({ type: "layout-shift", buffered: true });
  const isSeen = (element) => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  let mounted = false;
  const look = () => {
    if (!mounted && document.querySelector("#root main") !== null) {
      mounted = true;
      lastAt = performance.now();
    }
    const now = [...document.querySelectorAll(".loading, .cover p.quiet")].filter((one) => isSeen(one) && one.closest(".updating") === null);
    if (now.length > loaders && !isOpening()) {
      loaders = now.length;
      texts = now.map((one) => one.textContent.trim());
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  window.watching = {
    begin: () => { moved = []; loaders = 0; texts = []; lastAt = performance.now(); },
    check: (selector) => {
      const seen = [...document.querySelectorAll(selector)].some(isSeen);
      if (!seen) throw new Error("Not visible on " + location.pathname + location.hash + ": " + selector);
    },
    settled: async () => {
      const from = performance.now();
      const sizing = () => document.querySelector(".chat .rows[data-sizing]") !== null;
      while ((!mounted || sizing() || pending > 0 || performance.now() - lastAt < ${QUIET_MS}) && performance.now() - from < 6000) {
        await new Promise((done) => setTimeout(done, 50));
      }
      if (!mounted) throw new Error("The app has not started");
      return { moved, loaders, texts };
    },
  };
})()`;
