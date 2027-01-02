const visible = (node: Element) =>
  node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
  node.closest("[inert], [aria-hidden=true]") === null;

const isSeen = (color: string) =>
  color !== "transparent" && !/(?:,|\/)\s*0(?:\.0+)?%?\)$/.test(color);

/** Whether an edge or a background shows how high it is. */
const hasFrame = (node: Element) =>
  ["", "::before", "::after"].some((part) => {
    const style = getComputedStyle(node, part || undefined);
    const fills =
      part === "" ||
      (style.content !== "none" && style.position === "absolute" && style.inset === "0px");
    return (
      fills &&
      (isSeen(style.backgroundColor) ||
        (Number.parseFloat(style.borderTopWidth) > 0 && isSeen(style.borderTopColor)))
    );
  });

// agent-default (not a user rule): 2027-01-02 — how high a frame around one line is at most, and how far from its middle the line may be.
const HIGHEST = 64;
const OFF = 2.5;

/** One line in a frame is halfway up it. */
export function checkMiddle(): Array<string> {
  const errors = new Set<string>();
  const range = new Range();
  for (const box of document.querySelectorAll("a, article, button, summary, [role=button]")) {
    const { top, bottom, height } = box.getBoundingClientRect();
    if (height === 0 || height > HIGHEST || !visible(box) || !hasFrame(box)) {
      continue;
    }
    const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const lines: Array<DOMRect> = [];
    for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
      if (
        text.nodeValue?.trim() &&
        text.parentElement?.closest(".sr-only") === null &&
        visible(text.parentElement)
      ) {
        range.selectNodeContents(text);
        lines.push(...range.getClientRects());
      }
    }
    const highest = Math.min(...lines.map((line) => line.top));
    const lowest = Math.max(...lines.map((line) => line.bottom));
    const isOneLine = lines.every((line) => line.top < lowest - line.height / 2);
    const off = (highest + lowest) / 2 - (top + bottom) / 2;
    if (lines.length > 0 && isOneLine && Math.abs(off) > OFF) {
      errors.add(
        `“${box.textContent.trim().slice(0, 32)}” is ${Math.abs(off).toFixed(1)} px ${off < 0 ? "above" : "below"} the middle of its frame (${Math.round(height)} px)`,
      );
    }
  }
  return [...errors];
}
