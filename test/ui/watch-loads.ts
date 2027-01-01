export type Seen = {
  /** What stayed on the page and changed place with nobody pressing, and by how much. */
  moved: Array<{ what: string; by: number }>;
  /** The most that said at once that they load. */
  loaders: number;
  texts: Array<string>;
  /** Whether an answer took so long that the parts below its own went ahead (`InOrder`), and so may move when it comes. */
  isLate: boolean;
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
  let isLate = false;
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
  // For a row that glides, a busy Chrome at times gives the way its place in the layout went, though it was drawn where
  // it stood. So such a row moved only if it was drawn that far from where the frame before had it.
  let frames = [];
  const noteFrame = (at) => {
    const rows = new Map();
    for (const row of document.querySelectorAll("[data-flip-id]")) {
      rows.set(row, { top: row.getBoundingClientRect().top, glides: row.hasAttribute("data-gliding") });
    }
    frames = [...frames.slice(-60), { at, rows }];
  };
  const isGliding = (element, by, at) => {
    const row = element?.closest("[data-flip-id]");
    const index = frames.findLastIndex((frame) => frame.at <= at);
    const is = frames[index]?.rows.get(row);
    const was = frames[index - 1]?.rows.get(row);
    return is?.glides === true && was !== undefined && Math.abs(is.top - was.top) < by - ${SEEN_PX};
  };
  // A time at the end of its row that goes from “59m” to “1h” as a minute turns begins elsewhere and stands where it stood.
  const rewritten = new WeakMap();
  new MutationObserver((changes) => {
    for (const { target } of changes) {
      rewritten.set(target.parentElement ?? target, performance.now());
    }
  }).observe(document, { subtree: true, characterData: true });
  const acrossOf = (element, was, is, at) => {
    const left = Math.abs(is.left - was.left);
    const before = frames[frames.findLastIndex((frame) => frame.at <= at) - 1]?.at ?? 0;
    const since = rewritten.get(element);
    return since !== undefined && since >= before ? Math.min(left, Math.abs(is.right - was.right)) : left;
  };
  new MutationObserver(() => {
    isLate ||= document.querySelector("[data-late]") !== null;
  }).observe(document, { subtree: true, childList: true, attributeFilter: ["data-late"] });
  new PerformanceObserver((list) => {
    for (const { sources, hadRecentInput, startTime } of list.getEntries()) {
      for (const { node, previousRect: was, currentRect: is } of hadRecentInput || isLate || isOpening() ? [] : sources) {
        const element = node instanceof Element ? node : node?.parentElement;
        const by = Math.round(Math.max(Math.abs(is.top - was.top), acrossOf(element, was, is, startTime)));
        if (by >= ${SEEN_PX} && !isStandIn(node) && was.width > 0 && is.width > 0 && !isGliding(element, by, startTime)) {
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
    noteFrame(performance.now());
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
    begin: () => { moved = []; loaders = 0; texts = []; isLate = false; lastAt = performance.now(); },
    settled: async (expected) => {
      const shown = () => expected === undefined || [...document.querySelectorAll(expected)].some(isSeen);
      const sizing = () => document.querySelector(".chat .rows[data-sizing]") !== null;
      // A long synchronous render can use the entire wait before the browser gets a chance to paint.
      for (let waited = 0; waited < 6000; waited += 50) {
        if (!mounted || pending > 0 || sizing() || !shown()) {
          lastAt = performance.now();
        } else if (performance.now() - lastAt >= ${QUIET_MS}) {
          break;
        }
        await new Promise((done) => setTimeout(done, 50));
      }
      if (!mounted) throw new Error("The app has not started");
      if (!shown()) throw new Error("Not visible on " + location.pathname + location.hash + ": " + expected);
      return { moved, loaders, texts, isLate };
    },
  };
})()`;
