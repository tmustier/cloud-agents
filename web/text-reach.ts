import type { Box } from "./pdf-text.ts";

type Span = { from: number; to: number };

const meet = (one: Span, other: Span): boolean =>
  Math.min(one.to, other.to) > Math.max(one.from, other.from);

// agent-default (not a user rule): 2026-12-30 — how far neighbours overlap, in pixels, as rounding leaves a hairline between them.
const OVERLAP = 1;

const isFacing =
  (spans: ReadonlyArray<Span>, others: ReadonlyArray<Span>) =>
  (index: number, at: number): boolean => {
    const one = spans[index];
    const other = others[at];
    return one !== undefined && other !== undefined && meet(one, other);
  };

/**
 * How far each of `runs` can go one way, within `sheet`: back to halfway from those it `faces`, and on right up to them.
 * The one after lies over the one before, so that each has its half, and where it can't come nothing is left bare.
 */
const stretched = (
  runs: ReadonlyArray<Span>,
  sheet: Span,
  faces: (index: number, other: number) => boolean,
): Array<Span> =>
  runs.map((run, index) => {
    let { from, to } = sheet;
    for (const [at, other] of runs.entries()) {
      if (at === index || !faces(index, at)) {
        continue;
      }
      if (other.to <= run.from) {
        from = Math.max(from, (other.to + run.from) / 2);
      } else if (other.from >= run.to) {
        to = Math.min(to, other.from);
      }
    }
    return { from: Math.min(from, run.from) - OVERLAP, to: Math.max(to, run.to) };
  });

/** How far each run of text on `sheet` can reach until it meets its neighbours, none over another's words. */
export function reachesOf(runs: ReadonlyArray<Box>, sheet: Box): Array<Box> {
  const across = runs.map(({ left, right }) => ({ from: left, to: right }));
  const down = runs.map(({ top, bottom }) => ({ from: top, to: bottom }));
  const wide = stretched(across, { from: sheet.left, to: sheet.right }, isFacing(down, down));
  const high = stretched(down, { from: sheet.top, to: sheet.bottom }, isFacing(wide, across));
  return runs.map((run, index) => {
    const { from: left, to: right } = wide[index] ?? { from: run.left, to: run.right };
    const { from: top, to: bottom } = high[index] ?? { from: run.top, to: run.bottom };
    return { left, right, top, bottom };
  });
}

/** The runs of text in a page's layer. */
export const runsIn = (layer: ParentNode): Array<HTMLElement> =>
  [...layer.querySelectorAll<HTMLElement>("span")].filter(
    (run) => run.childElementCount === 0 && run.textContent?.trim(),
  );

/** Where the words of a run stand, however far it reaches. */
export function wordsBox(run: HTMLElement): DOMRect {
  const words = document.createRange();
  words.selectNodeContents(run);
  return words.getBoundingClientRect();
}

/**
 * While text in `pages` is being selected, lets each run reach to the next. PDF.js places them one by one, and Safari,
 * with the finger between two of them, takes the page from its start.
 */
export function reachWhileSelecting(pages: HTMLElement): () => void {
  const measured = new WeakSet<Element>();
  const measure = (layer: Element) => {
    // Its text may still be on its way.
    if (measured.has(layer) || layer.childElementCount === 0) {
      return;
    }
    measured.add(layer);
    const page = layer.getBoundingClientRect();
    const below = layer.closest("[data-page]")?.nextElementSibling?.getBoundingClientRect();
    const sheet = {
      left: page.left,
      right: page.right,
      top: page.top,
      bottom: below?.top ?? page.bottom,
    };
    const runs = runsIn(layer).filter((run) => run.style.getPropertyValue("--rotate") === "");
    const boxes = runs.map(wordsBox);
    const sizes = runs.map((run) => Number.parseFloat(getComputedStyle(run).fontSize));
    const reaches = reachesOf(boxes, sheet);
    for (const [index, run] of runs.entries()) {
      const box = boxes[index];
      const reach = reaches[index];
      const size = sizes[index];
      if (box === undefined || reach === undefined || size === undefined || !(size > 0)) {
        continue;
      }
      const narrowed = Number(run.style.getPropertyValue("--scale-x") || 1);
      const lengths = {
        "--reach-left": (box.left - reach.left) / narrowed,
        "--reach-right": (reach.right - box.right) / narrowed,
        "--reach-up": box.top - reach.top,
        "--reach-down": reach.bottom - box.bottom,
      };
      for (const [name, length] of Object.entries(lengths)) {
        run.style.setProperty(name, `${(length / size).toFixed(3)}em`);
      }
    }
  };
  const follow = () => {
    const selection = getSelection();
    const isSelecting =
      selection !== null && !selection.isCollapsed && pages.contains(selection.anchorNode);
    if (isSelecting) {
      for (const layer of pages.querySelectorAll(".textLayer")) {
        measure(layer);
      }
    }
    pages.toggleAttribute("data-selecting", isSelecting);
  };
  document.addEventListener("selectionchange", follow);
  return () => document.removeEventListener("selectionchange", follow);
}
