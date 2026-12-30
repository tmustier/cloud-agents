import { CELL_WORDS, colorOf } from "./ghostty.ts";
import type { Frame } from "./ghostty.ts";

const BOLD = 1;
const ITALIC = 1 << 1;
const FAINT = 1 << 2;
const INVERSE = 1 << 4;
const HIDDEN = 1 << 5;
const STRIKE = 1 << 6;
const UNDERLINE = 7 << 8;
const SPACER = 2 << 16;
const WIDE = 1 << 16;
const WIDTH = 3 << 16;
/** The rest of a cell's attributes doesn't change how it looks. */
const LOOKS = 0x7_ff;

const PLAIN = /^[\u0020-\u007E]*$/;

function styled(text: string, frame: Frame, fg: number, bg: number, attrs: number): HTMLElement {
  const span = document.createElement("span");
  span.textContent = text;
  const isInverse = (attrs & INVERSE) !== 0;
  const front = colorOf(fg);
  const behind = colorOf(bg);
  const color = isInverse ? (behind ?? frame.background) : front;
  const background = isInverse ? (front ?? frame.foreground) : behind;
  const { style } = span;
  style.color = (attrs & HIDDEN) === 0 ? (color ?? "") : "transparent";
  style.backgroundColor = background ?? "";
  style.fontWeight = (attrs & BOLD) === 0 ? "" : "600";
  style.fontStyle = (attrs & ITALIC) === 0 ? "" : "italic";
  style.opacity = (attrs & FAINT) === 0 ? "" : "0.6";
  style.textDecorationLine =
    `${(attrs & UNDERLINE) === 0 ? "" : "underline"} ${(attrs & STRIKE) === 0 ? "" : "line-through"}`.trim();
  return span;
}

function drawRow(row: Element, frame: Frame, y: number): void {
  const spans: Array<HTMLElement> = [];
  let text = "";
  let fg = 0;
  let bg = 0;
  let attrs = 0;
  const flush = () => {
    if (text !== "") {
      spans.push(styled(text, frame, fg, bg, attrs));
      text = "";
    }
  };
  for (let x = 0; x < frame.cols; x += 1) {
    const at = (y * frame.cols + x) * CELL_WORDS;
    const [cell = 0, front = 0, behind = 0, all = 0] = frame.cells.subarray(at, at + CELL_WORDS);
    if ((all & WIDTH) >= SPACER) {
      continue;
    }
    const looks = all & LOOKS;
    if (front !== fg || behind !== bg || looks !== attrs) {
      flush();
      [fg, bg, attrs] = [front, behind, looks];
    }
    const written = frame.text(cell);
    if (PLAIN.test(written)) {
      text += written;
    } else {
      // Another font may draw it, at a width of its own.
      flush();
      const span = styled(written, frame, fg, bg, attrs);
      span.className = (all & WIDTH) === WIDE ? "wide" : "one";
      spans.push(span);
    }
  }
  flush();
  row.replaceChildren(...spans);
}

/** Draws only the rows that changed. */
export class Screen {
  readonly #rows: HTMLElement;
  readonly #cursor: HTMLElement;
  #before = new Uint32Array(0);
  #cols = 0;

  constructor(rows: HTMLElement, cursor: HTMLElement) {
    this.#rows = rows;
    this.#cursor = cursor;
  }

  draw(frame: Frame): void {
    const width = frame.cols * CELL_WORDS;
    const isNew = this.#cols !== frame.cols;
    while (this.#rows.childElementCount < frame.rows) {
      this.#rows.append(document.createElement("div"));
    }
    while (this.#rows.childElementCount > frame.rows) {
      this.#rows.lastElementChild?.remove();
    }
    for (const [y, row] of [...this.#rows.children].entries()) {
      const now = frame.cells.subarray(y * width, (y + 1) * width);
      const before = this.#before.subarray(y * width, (y + 1) * width);
      if (isNew || before.length !== width || now.some((word, at) => word !== before[at])) {
        drawRow(row, frame, y);
      }
    }
    this.#before = frame.cells.slice();
    this.#cols = frame.cols;
    const { cursor } = frame;
    this.#cursor.hidden = cursor === undefined;
    if (cursor !== undefined) {
      this.#cursor.style.setProperty("--x", String(cursor.x));
      this.#cursor.style.setProperty("--y", String(cursor.y));
      this.#cursor.style.setProperty("--cursor", cursor.color ?? frame.foreground);
    }
  }
}
