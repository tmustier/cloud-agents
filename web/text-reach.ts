import type { Box } from "./pdf-text.ts";

type Span = { from: number; to: number };

const meet = (one: Span, other: Span): boolean =>
  Math.min(one.to, other.to) > Math.max(one.from, other.from);

// agent-default (not a user rule): 2026-12-30 — how far neighbours overlap, in pixels, as rounding leaves a hairline between them.
const OVERLAP = 1;

/**
 * How far each of `runs` can go one way, within `sheet`: back to halfway from those it faces on the cross-axis, and on
 * right up to them. Sorts indices by cross-axis start so each run only checks overlapping cross-axis intervals.
 */
function stretched(
  runs: ReadonlyArray<Span>,
  sheet: Span,
  crossMine: ReadonlyArray<Span>,
  crossOther: ReadonlyArray<Span>,
): Array<Span> {
  const count = runs.length;
  if (count === 0) {
    return [];
  }
  // Sort other indices by crossOther.from and track prefix max of crossOther.to so we can binary search / prune.
  const order = Array.from({ length: count }, (_, i) => i).sort(
    (a, b) => (crossOther[a]?.from ?? 0) - (crossOther[b]?.from ?? 0),
  );
  const starts = order.map((idx) => crossOther[idx]?.from ?? 0);
  const maxEnd = new Array<number>(count);
  let runningMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const idx = order[i];
    const to =
      idx === undefined
        ? Number.NEGATIVE_INFINITY
        : (crossOther[idx]?.to ?? Number.NEGATIVE_INFINITY);
    if (to > runningMax) {
      runningMax = to;
    }
    maxEnd[i] = runningMax;
  }
  return runs.map((run, index) => {
    let { from, to } = sheet;
    const mine = crossMine[index];
    if (mine !== undefined) {
      // Find upper bound: largest position with starts[pos] < mine.to.
      let lo = 0;
      let hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((starts[mid] ?? 0) < mine.to) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      for (let pos = lo - 1; pos >= 0; pos -= 1) {
        if ((maxEnd[pos] ?? Number.NEGATIVE_INFINITY) <= mine.from) {
          break;
        }
        const at = order[pos];
        if (at === undefined || at === index) {
          continue;
        }
        const otherCross = crossOther[at];
        const other = runs[at];
        if (otherCross === undefined || other === undefined || !meet(mine, otherCross)) {
          continue;
        }
        if (other.to <= run.from) {
          from = Math.max(from, (other.to + run.from) / 2);
        } else if (other.from >= run.to) {
          to = Math.min(to, other.from);
        }
      }
    }
    return { from: Math.min(from, run.from) - OVERLAP, to: Math.max(to, run.to) };
  });
}

/** How far each run of text on `sheet` can reach until it meets its neighbours, none over another's words. */
export function reachesOf(runs: ReadonlyArray<Box>, sheet: Box): Array<Box> {
  const across = runs.map(({ left, right }) => ({ from: left, to: right }));
  const down = runs.map(({ top, bottom }) => ({ from: top, to: bottom }));
  const wide = stretched(across, { from: sheet.left, to: sheet.right }, down, down);
  const high = stretched(down, { from: sheet.top, to: sheet.bottom }, wide, across);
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

function layerOf(node: Node | null): Element | null {
  return node?.parentElement?.closest(".textLayer") ?? null;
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
      const activeLayers = new Set<Element>();
      const anchorLayer = layerOf(selection.anchorNode);
      const focusLayer = layerOf(selection.focusNode);
      if (anchorLayer !== null) {
        activeLayers.add(anchorLayer);
      }
      if (focusLayer !== null) {
        activeLayers.add(focusLayer);
      }
      if (activeLayers.size > 0) {
        for (const layer of activeLayers) {
          measure(layer);
        }
      } else {
        for (const layer of pages.querySelectorAll(".textLayer")) {
          measure(layer);
        }
      }
    }
    pages.toggleAttribute("data-selecting", isSelecting);
  };
  document.addEventListener("selectionchange", follow);
  return () => document.removeEventListener("selectionchange", follow);
}
