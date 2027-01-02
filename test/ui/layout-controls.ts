import { keyboardTop } from "./keyboard-top.ts";
/** Hit-test controls, including their padding and pseudo-elements, where a finger can scroll them. */
export function checkControls(): Array<string> {
  return faultsOf(document.querySelector("dialog:modal, main[data-menu] .place-menu") ?? document);
}

/** What in `root` can't be scrolled to where a finger finds it, however small it is there. */
export const outOfReach = (root: Element): Array<string> => faultsOf(root, true);

function faultsOf(root: ParentNode, anySize = false): Array<string> {
  const selector = [
    "button",
    "a[href]",
    "summary",
    "input:not(.tick-held, .tick > input)",
    "textarea",
    "select",
    "[role=option]",
    "[role=button]",
    "[role=menuitem]",
    "[role=tab]",
    "[role=textbox]",
  ].join(",");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const finger = 44;
  const errors: Array<string> = [];
  const saved = new Map<Element, ScrollToOptions>();
  const shownTo = keyboardTop();
  const name = (one: Element | null) => {
    if (one === null) {
      return "outside the viewport";
    }
    const target = one.closest(selector) ?? one;
    const label = target.ariaLabel ?? target.textContent?.trim().replaceAll(/\s+/g, " ") ?? "";
    return `${target.localName}${target.classList.length ? `.${target.classList[0]}` : ""} ${label.slice(0, 50)}`;
  };

  /** `off` is how far above the middle, for what a bar that stays at the end of a low list covers there. */
  function bringIntoView(control: Element, off: number) {
    for (let parent = control.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const x = /auto|scroll/.test(style.overflowX) && parent.scrollWidth > parent.clientWidth;
      const y = /auto|scroll/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight;
      if (!x && !y) {
        continue;
      }
      if (!saved.has(parent)) {
        saved.set(parent, { left: parent.scrollLeft, top: parent.scrollTop, behavior: "instant" });
      }
      const box = control.getBoundingClientRect();
      const port = parent.getBoundingClientRect();
      parent.scrollBy({
        left:
          x && (box.left < port.left || box.right > port.right)
            ? box.x + box.width / 2 - port.x - parent.clientWidth / 2
            : 0,
        top: y ? box.y + box.height / 2 - port.y - parent.clientHeight / 2 + off : 0,
        behavior: "instant",
      });
    }
  }

  function fits(hit: (offset: number) => boolean): boolean {
    const edge = (finger - 1) / 2;
    if (hit(-edge) && hit(edge)) {
      return true;
    }
    let pixels = 1;
    for (const direction of [-1, 1]) {
      for (let step = 1; pixels < finger && hit(step * direction); step++) {
        pixels++;
      }
    }
    return pixels === finger;
  }

  function faultOf(control: HTMLElement, off: number): string | undefined {
    if (control.localName === "select" && getComputedStyle(control).appearance !== "none") {
      return `${name(control)} is 29px high on an iPhone, which draws a menu itself`;
    }
    const isInline =
      getComputedStyle(control).display === "inline" ||
      control.matches("p .link, p .inline, .agent-chip, .title .agent-link");
    const needsRoom =
      !anySize &&
      coarse &&
      !isInline &&
      !control.matches(
        ".diff .number, .step-fold > summary, .days button, [role=textbox], textarea, input:not([type=checkbox],[type=radio])",
      );
    const label = control.closest("label");
    const region = control.matches("input[type=checkbox],input[type=radio]")
      ? (label ?? control)
      : control;
    bringIntoView(region, off);
    const rect = region.getBoundingClientRect();
    const at = (cx: number, cy: number) => {
      // Chrome tests a one-pixel square down and right of the supplied point.
      const x = rect.width >= finger ? cx - 0.5 : Math.floor(cx);
      const y = rect.height >= finger ? cy - 0.5 : Math.floor(cy);
      let hit = document.elementFromPoint(x, y);
      if (hit?.closest(".to-end")) {
        const scroll = control.closest(".chat > .scroll");
        // Chrome delivers scroll events after this script returns, so the jump button can still be over the end.
        if (scroll && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1) {
          hit = document.elementsFromPoint(x, y).find((one) => !one.closest(".to-end")) ?? null;
        }
      }
      const button = hit?.closest(selector) ?? null;
      return (
        y < shownTo &&
        (button === control ||
          (button === null && label?.control === control && label.contains(hit)))
      );
    };
    const middleX = rect.x + rect.width / 2;
    const middleY = rect.y + rect.height / 2;
    let reachable = false;
    function enough(x: number, y: number): boolean {
      if (!at(x, y)) {
        return false;
      }
      reachable = true;
      if (!needsRoom) {
        return true;
      }
      return fits((offset) => at(x + offset, y)) && fits((offset) => at(x, y + offset));
    }
    if (enough(middleX, middleY)) {
      return undefined;
    }
    for (const box of region.getClientRects()) {
      const xs = [box.x + box.width / 2];
      const ys = [box.y + box.height / 2];
      if (box.width > finger) {
        xs.push(box.left + finger / 2, box.right - finger / 2);
      }
      if (box.height > finger) {
        ys.push(box.top + finger / 2, box.bottom - finger / 2);
      }
      for (const x of xs) {
        for (const y of ys) {
          if (enough(x, y)) {
            return undefined;
          }
        }
      }
    }
    const hit = document.elementFromPoint(middleX, middleY);
    // The first press beside an open menu closes it.
    const menu = hit?.closest(":popover-open");
    if (menu && !menu.contains(control)) {
      return undefined;
    }
    const problem = reachable
      ? `no ${finger}×${finger} touch target`
      : `cannot reach; hit ${name(hit)}`;
    return `${name(control)} (${Math.round(rect.width)}×${Math.round(rect.height)} at ${Math.round(middleX)},${Math.round(middleY)}): ${problem}`;
  }

  for (const control of root.querySelectorAll<HTMLElement>(selector)) {
    if (
      control.matches(":disabled,[aria-disabled=true],.map-pin") ||
      control.closest("[inert],[data-base-ui-inert],[aria-hidden=true]") ||
      !control.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    ) {
      continue;
    }
    const fault = faultOf(control, 0);
    if (fault !== undefined && faultOf(control, finger / 2) !== undefined) {
      errors.push(fault);
    }
  }
  for (const [parent, scroll] of saved) {
    parent.scrollTo(scroll);
  }
  return errors;
}
