import { openInChrome } from "../chrome.ts";
import { fc } from "../property.ts";
import { keyboardTop } from "./keyboard-top.ts";

const scroll = fc.record({
  // agent-default (not a user rule): 2027-01-02 — phones, and one or two lines that come above the message box and go.
  width: fc.integer({ min: 380, max: 440 }),
  taller: fc.integer({ min: 30, max: 90 }),
});

type Sample = typeof scroll extends fc.Arbitrary<infer T> ? T : never;
type Case = Sample & { by: "finger" | "wheel"; isReported: boolean };

declare global {
  interface Window {
    isReportLost?: boolean;
  }
}

/**
 * Chrome drops what it has to report to a ResizeObserver when a screenshot is taken while the page's script is paused, as
 * Bombadil does, and doesn't report it later.
 */
function loseReports() {
  const { ResizeObserver: Real } = window;
  window.ResizeObserver = class extends Real {
    constructor(report: ResizeObserverCallback) {
      super((changes, observer) => {
        if (window.isReportLost !== true) {
          report(changes, observer);
        }
      });
    }
  };
}

/** Runs inside Chrome. Opened from the list with its keyboard up, this chat holds the start of its last answer. */
async function read({ taller, by, isReported }: Case) {
  const SWIPE = 48;
  const STEPS = 8;
  const next = requestAnimationFrame.bind(window);
  const frame = () => new Promise(next);
  const find = document.querySelector.bind(document);
  const until = async (selector: string) => {
    // agent-default (not a user rule): 2027-01-02 — for a slow first paint.
    for (const end = performance.now() + 8000; performance.now() < end; await frame()) {
      const found = find<HTMLElement>(selector);
      if (found !== null) {
        return found;
      }
    }
    throw new Error(`Still waiting for ${selector} on ${location.pathname}`);
  };
  const rest = async (count: number) => {
    for (let at = 0; at < count; at++) {
      await frame();
    }
  };
  const ready = ".chat .rows:not([data-cover], [data-sizing])";
  await until(ready);
  (await until('.chat button[aria-label^="All threads"]')).click();
  (await until('.list a[data-agent="budget"]')).click();
  const fold = await until(`${ready} details.fold`);
  const view = await until(".chat > .scroll");
  const dock = await until(".chat > .dock");
  const box = await until(".chat .box [role=textbox]");
  await rest(12);
  box.focus();
  const end = performance.now() + 3000;
  while (keyboardTop() === window.innerHeight || view.clientHeight > keyboardTop()) {
    if (performance.now() > end) {
      throw new Error("No keyboard");
    }
    await frame();
  }
  await rest(12);
  const top = () => fold.getBoundingClientRect().top;
  const left = () => view.scrollHeight - view.clientHeight - view.scrollTop;

  const room = (px: number) => {
    dock.style.paddingBlockStart = `${px}px`;
  };
  // As much as the line of voice mode takes, which leaves the chat room to scroll.
  const LINE = 40;
  room(LINE);
  await rest(4);
  const settled = { top: top(), left: left() };
  if (settled.left < SWIPE) {
    throw new Error(`Only ${settled.left}px to scroll`);
  }
  room(LINE + taller);
  await rest(4);
  if (!isReported) {
    window.isReportLost = true;
    room(LINE);
    await rest(4);
    window.isReportLost = false;
  }

  const at = { x: 0.25 * window.innerWidth, y: 0.35 * keyboardTop() };
  const target = document.elementFromPoint(at.x, at.y);
  if (target === null) {
    throw new Error("Nothing to touch");
  }
  const touch = (kind: string, up: number) => {
    const one = new Touch({ identifier: 1, target, clientX: at.x, clientY: at.y - up });
    target.dispatchEvent(
      new TouchEvent(kind, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: kind === "touchend" ? [] : [one],
        changedTouches: [one],
      }),
    );
  };
  const scrollTo = (up: number) => {
    if (by === "finger") {
      touch("touchmove", up);
    } else {
      const deltaY = SWIPE / STEPS;
      target.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY }));
      view.scrollBy({ top: deltaY, behavior: "instant" });
    }
  };
  const tops = [top()];
  const from = view.scrollTop;
  let isShorter = !isReported;
  if (by === "finger") {
    touch("touchstart", 0);
  }
  for (let step = 1; step <= STEPS; step++) {
    await frame();
    tops.push(top());
    scrollTo((step * SWIPE) / STEPS);
    tops.push(top());
    if (!isShorter && view.scrollTop !== from) {
      isShorter = true;
      // After this frame, and before the browser fires the first scroll event.
      setTimeout(() => room(LINE));
    }
  }
  if (by === "finger") {
    touch("touchend", SWIPE);
  }
  for (let step = 0; step < 30; step++) {
    await frame();
    tops.push(top());
  }
  const went = settled.top - top();
  const falls = tops.flatMap((one, index) => {
    const last = tops[index - 1] ?? one;
    // What is scrolled to is whole pixels, and heights are not.
    return one > last + 1.5 ? [`${Math.round(last)} to ${Math.round(one)} px`] : [];
  });
  return { falls, went: Math.round(went) };
}

/** A chat goes where its reader scrolls it, whatever comes and goes above the message box meanwhile. */
export async function scrollWhileResizing(url: string, seed: number): Promise<string> {
  const [sample] = await fc.sample(scroll, { seed, numRuns: 1 });
  if (sample === undefined) {
    throw new Error("No scroll to make");
  }
  const broken: Array<string> = [];
  for (const by of ["finger", "wheel"] as const) {
    for (const isReported of [true, false]) {
      const one: Case = { ...sample, by, isReported };
      const page = await openInChrome(
        `${url}/a/merged`,
        { width: sample.width, height: 780 },
        `(${loseReports.toString()})()`,
        false,
      );
      try {
        await page.enableTouch();
        await page.reload();
        const { value } = await page.run(
          `(() => { const keyboardTop = ${keyboardTop.toString()}; return (${read.toString()})(${JSON.stringify(one)}); })()`,
        );
        const seen = JSON.stringify(value);
        const went = Number(/^\{"falls":\[\],"went":(\d+)\}$/.exec(seen)?.[1] ?? 0);
        // agent-default (not a user rule): 2027-01-02 — a finger moves 10 px before it scrolls, as on iOS.
        if (went < 30) {
          broken.push(`${JSON.stringify(one)}: ${seen}`);
        }
      } finally {
        await page.close();
      }
    }
  }
  if (broken.length > 0) {
    throw new Error(`The chat was put back as it was scrolled:\n${broken.join("\n")}`);
  }
  return `Scrolled a chat by finger and wheel at ${sample.width} px, as ${sample.taller} px below it went`;
}
