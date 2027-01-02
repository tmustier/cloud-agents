const shown = (el: Element) =>
  el.checkVisibility({
    opacityProperty: true,
    visibilityProperty: true,
    contentVisibilityAuto: true,
  }) && el.closest("[inert], [aria-hidden=true], main[data-menu] .list") === null;
const name = (el: Element) => [el.localName, ...el.classList].join(".");

// agent-default (not a user rule): 2026-12-30 — Range measures the line including space for accents and descenders. Compare the middle of the lines, allowing a pixel for rounding.
const MARGIN = 1;
type Line = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  layer: Element;
  about: string;
  text: Node;
};

function overlaps(lines: Array<Line>, faults: Set<string>) {
  const active = new Set<Line>();
  for (const line of lines.sort((a, b) => a.top - b.top)) {
    for (const other of active) {
      if (other.bottom <= line.top + MARGIN) {
        active.delete(other);
      } else if (
        other.layer === line.layer &&
        line.text !== other.text &&
        Math.min(line.right, other.right) > Math.max(line.left, other.left) + MARGIN
      ) {
        faults.add(`${line.about} overlaps ${other.about}`);
      }
    }
    active.add(line);
  }
}

const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
const marked = (el: Element, style: CSSStyleDeclaration) =>
  (style.overflowX !== "visible" && style.textOverflow === "ellipsis") ||
  (style.webkitLineClamp !== "none" && style.overflowY !== "visible") ||
  el.matches(".clipped[data-state=cut]:has(+ button), .letter[data-cut]");

// Range includes hanging spaces in pre-wrapped lines, even though they leave no ink.
function isSpace(text: Node, rect: DOMRect) {
  const piece = new Range();
  for (const space of (text.textContent ?? "").matchAll(/\s+/g)) {
    piece.setStart(text, space.index);
    piece.setEnd(text, space.index + space[0].length);
    if (
      [...piece.getClientRects()].some(
        (r) => r.left === rect.left && r.top === rect.top && r.right === rect.right,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Each rendered line fits its box or signals that there is more. Count text below the fold too, comparing lines in the same scrolling layer. */
export function checkText(): Array<string> {
  const lines: Array<Line> = [];
  const faults = new Set<string>();
  const range = new Range();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    const el = text.parentElement;
    const sample = text.textContent?.trim();
    if (!sample || !el || el.matches("style, script, option, textarea, svg *") || !shown(el)) {
      continue;
    }
    const about = `${name(el)} “${sample.slice(0, 32)}”`;
    if (/\b(?:NaN|undefined|Invalid Date|Infinity)\b|\[object Object\]/.test(sample)) {
      faults.add(`Invalid value in ${about}`);
    }
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) {
      let { left, right } = rect;
      let top = rect.top + rect.height / 5;
      let bottom = rect.bottom - rect.height / 5;
      if (left === right || top === bottom) {
        continue;
      }
      let layer: Element | undefined;
      let xFree = false;
      let yFree = false;
      let box: HTMLElement | null = el;
      while (box !== null && box !== document.body && left < right && top < bottom) {
        const style = getComputedStyle(box);
        const b = box.getBoundingClientRect();
        if (b.width <= 1 && style.clipPath !== "none") {
          break;
        }
        const across = scrolls(style.overflowX);
        const down = scrolls(style.overflowY);
        if (
          layer === undefined &&
          (down || across || style.position === "fixed" || style.position === "sticky")
        ) {
          layer = box;
        }
        if (style.display !== "inline" && style.display !== "contents") {
          if (!xFree && !across && (left < b.left - MARGIN || right > b.right + MARGIN)) {
            if (!marked(box, style) && !isSpace(text, rect)) {
              faults.add(`${about} runs past ${name(box)} horizontally`);
            }
            left = Math.max(left, b.left);
            right = Math.min(right, b.right);
          }
          // What a step has no room for wraps to a second row, which is out of sight.
          if (box.matches(".step-fold > summary > .words") && top >= b.bottom - MARGIN) {
            break;
          }
          if (
            !yFree &&
            !down &&
            (box === el || style.overflowY !== "visible") &&
            (top < b.top - MARGIN || bottom > b.bottom + MARGIN)
          ) {
            if (!marked(box, style)) {
              faults.add(`${about} runs past ${name(box)} vertically`);
            }
            top = Math.max(top, b.top);
            bottom = Math.min(bottom, b.bottom);
          }
        }
        xFree ||= across;
        yFree ||= down;
        box = box.parentElement;
      }
      if (
        (box !== null && box !== document.body) ||
        el.matches(".clipped[data-state=cut] + .plain")
      ) {
        continue;
      }
      if (!xFree && (left < -MARGIN || right > innerWidth + MARGIN)) {
        faults.add(`${about} runs off the page`);
      }
      if (!yFree && (top < -MARGIN || bottom > innerHeight + MARGIN)) {
        faults.add(`${about} runs off the page`);
      }
      lines.push({ left, right, top, bottom, layer: layer ?? document.body, about, text });
    }
  }
  overlaps(lines, faults);
  return [...faults];
}
