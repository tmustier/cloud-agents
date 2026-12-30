/** A stretch of the text within an element, counted in its letters: it holds when the element is drawn again. */
export type TextPlace = { start: number; end: number };

function lettersBefore(within: Node, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(within);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** Where `range` is in the text of `within`, without the space around it; undefined when it has no letter in it. */
export function placeIn(within: Element, range: Range): TextPlace | undefined {
  if (!range.intersectsNode(within)) {
    return undefined;
  }
  const inside = range.cloneRange();
  if (!within.contains(range.startContainer)) {
    inside.setStart(within, 0);
  }
  if (!within.contains(range.endContainer)) {
    inside.setEnd(within, within.childNodes.length);
  }
  const text = inside.toString();
  if (text.trim() === "") {
    return undefined;
  }
  const from = lettersBefore(within, inside.startContainer, inside.startOffset);
  return {
    start: from + text.length - text.trimStart().length,
    end: from + text.trimEnd().length,
  };
}

/** The pieces of text at a place, in order: Safari leaves out cells in the middle of a range over a table's row. */
export function rangesOf(within: Element, { start, end }: TextPlace): Array<Range> {
  const ranges: Array<Range> = [];
  const texts = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  let before = 0;
  for (let node = texts.nextNode(); node !== null && before < end; node = texts.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (start < before + length) {
      const range = document.createRange();
      range.setStart(node, Math.max(start - before, 0));
      range.setEnd(node, Math.min(end - before, length));
      ranges.push(range);
    }
    before += length;
  }
  return ranges;
}

/** All of a place in one; undefined when the text ends before it. */
export function rangeOf(within: Element, place: TextPlace): Range | undefined {
  const pieces = rangesOf(within, place);
  const first = pieces[0];
  const last = pieces.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const range = first.cloneRange();
  range.setEnd(last.endContainer, last.endOffset);
  return range;
}

/** Whether a finger or a mouse at `x` and `y` is on the text of `range`. */
export const isAt = (range: Range, x: number, y: number): boolean =>
  [...range.getClientRects()].some(
    ({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom,
  );

/** Which heading or spreadsheet row a comment quotes. */
export function locationIn(body: Element, place: TextPlace): string {
  const range = rangeOf(body, place);
  const heading = [...body.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].findLast(
    (one) => range !== undefined && range.comparePoint(one, 0) < 0,
  );
  const under = heading === undefined ? "" : `, under “${heading.innerText.trim()}”`;
  const row =
    range?.startContainer.parentElement?.closest<HTMLElement>("[data-row]")?.dataset["row"];
  return row === undefined ? under : `${under}, row ${row}`;
}
