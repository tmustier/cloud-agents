/** Where a run of text stands on a page. */
export type Box = { left: number; right: number; top: number; bottom: number };

const heightOf = ({ top, bottom }: Box): number => bottom - top;

const isOnLine = (one: Box, other: Box): boolean =>
  Math.abs((one.top + one.bottom) / 2 - (other.top + other.bottom) / 2) <
  Math.max(heightOf(one), heightOf(other)) / 2;

/** Whether `next` goes on from `before`, on its line or on the one under it. */
function goesOn(before: Box, next: Box): boolean {
  const height = Math.max(heightOf(before), heightOf(next));
  if (Math.min(heightOf(before), heightOf(next)) < height * 0.7) {
    return false;
  }
  if (isOnLine(before, next)) {
    const gap = Math.max(next.left - before.right, before.left - next.right);
    return gap < height * 2;
  }
  return next.top > before.top && next.top - before.bottom < height;
}

/**
 * Which of a page's runs of text, in the order they are read, are in one paragraph with the one at `index`. A PDF only
 * says where its text stands: a gap, another size, a short line before or an indented one after ends a paragraph.
 */
export function paragraphAt(boxes: ReadonlyArray<Box>, index: number) {
  let first = index;
  let last = index;
  const joins = (at: number) => {
    const before = boxes[at];
    const next = boxes[at + 1];
    return before !== undefined && next !== undefined && goesOn(before, next);
  };
  while (joins(first - 1)) {
    first -= 1;
  }
  while (joins(last)) {
    last += 1;
  }
  const run = boxes.slice(first, last + 1);
  const left = Math.min(...run.map((box) => box.left));
  const right = Math.max(...run.map((box) => box.right));
  /** Whether a paragraph begins at the one after `at`. */
  const ends = (at: number) => {
    const before = boxes[at];
    const next = boxes[at + 1];
    if (before === undefined || next === undefined || isOnLine(before, next)) {
      return false;
    }
    const height = heightOf(before);
    let lineLeft = before.left;
    let lineRight = before.right;
    for (let i = at - 1; i >= first; i -= 1) {
      const span = boxes[i];
      if (span === undefined || !isOnLine(before, span)) {
        break;
      }
      lineLeft = Math.min(lineLeft, span.left);
      lineRight = Math.max(lineRight, span.right);
    }
    const isShort = right - lineRight > Math.max(height * 4, (right - left) * 0.15);
    const isIndented = next.left - left > height && lineLeft - left <= height;
    return isShort || isIndented;
  };
  let start = index;
  let end = index;
  while (start > first && !ends(start - 1)) {
    start -= 1;
  }
  while (end < last && !ends(end)) {
    end += 1;
  }
  return { first: start, last: end };
}

/** How far a point is from a box; 0 within it. */
export const distanceTo = ({ left, right, top, bottom }: Box, x: number, y: number): number =>
  Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));

/** What a paragraph's runs say in one line. */
export const joined = (runs: ReadonlyArray<{ box: Box; text: string }>): string =>
  runs
    .map(({ box, text }, index) => {
      const next = runs[index + 1];
      const isWhole =
        next === undefined ||
        (isOnLine(box, next.box)
          ? next.box.left - box.right < heightOf(box) * 0.1
          : /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next.text));
      return isWhole ? text : `${text} `;
    })
    .join("")
    .replaceAll(/\s+/g, " ")
    .trim();
