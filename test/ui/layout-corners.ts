import { keyboardTop } from "./keyboard-top.ts";
const CORNERS = [
  ["borderTopLeftRadius", "left", "top"],
  ["borderTopRightRadius", "right", "top"],
  ["borderBottomRightRadius", "right", "bottom"],
  ["borderBottomLeftRadius", "left", "bottom"],
] as const;
type Corner = (typeof CORNERS)[number];

// agent-default (not a user rule): 2027-01-01 — what the eye doesn't tell apart, and rounding.
const MARGIN = 2;
// agent-default (not a user rule): 2027-01-01 — how near its surface's edge a shape has to follow that surface's corner, and from where it has its own. Ariakit takes the same: https://www.npmjs.com/package/@ariakit/tailwind#ak-frame
const FOLLOWS = 8;
const OWN = 16;
// agent-default (not a user rule): 2027-01-01 — marks, dots and the like, whose shape says what they are.
const MARK = 24;

const PICTURES = "img, video, iframe, canvas";

const alphaOf = (colour: string): number => {
  const parts = /^(?:rgba?|color|oklch|oklab|lab|lch)\((.*)\)$/.exec(colour)?.[1];
  const alpha = parts?.includes("/")
    ? parts.split("/")[1]
    : colour.startsWith("rgba")
      ? parts?.split(",")[3]
      : "1";
  return Number.parseFloat(alpha ?? "1");
};

function isPainted(one: Element, style: CSSStyleDeclaration): boolean {
  return (
    one.matches(PICTURES) ||
    style.backgroundImage !== "none" ||
    alphaOf(style.backgroundColor) > 0.03 ||
    (Number.parseFloat(style.borderTopWidth) > 0 &&
      Number.parseFloat(style.borderLeftWidth) > 0 &&
      alphaOf(style.borderTopColor) > 0.03)
  );
}

/** Lies over the page, wherever in it it was written. */
const isOver = (one: Element): boolean =>
  one.matches(":modal, :popover-open") || getComputedStyle(one).position === "fixed";

/** The radius that is drawn: two that don't fit on a side are made smaller together. */
function radiusOf(box: DOMRect, style: CSSStyleDeclaration, [corner]: Corner): number {
  const raw = style[corner];
  const first = Number.parseFloat(raw);
  const radius = raw.includes("%") ? (first / 100) * Math.min(box.width, box.height) : first;
  return Math.min(radius, box.width / 2, box.height / 2);
}

const nameOf = (one: Element): string =>
  [one.localName, ...[...one.classList].filter((name) => !name.includes("module_"))].join(".");

const clips = (style: CSSStyleDeclaration) =>
  style.overflowX !== "visible" && style.overflowY !== "visible";

/** The corner that each kind of thing has, by its name at the top of `web/page.css`, whoever made it. */
const KINDS = [
  {
    what: "what opens over the page",
    name: "--round-card",
    // A tooltip or popup of the component library has its module in its class.
    selector:
      'dialog, [role="dialog"], [role="menu"], [popover]:not(video, .recording), [class*="-module_popup__"]',
  },
  {
    what: "a field",
    name: "--round-field",
    // Writing an answer of one's own is one of the answers, which are cards.
    selector:
      'textarea, select, input:not([type="range"], [type="radio"], [type="checkbox"], [type="file"], .own-words *)',
  },
  {
    what: "a switch",
    name: "--round-full",
    selector:
      '[class*="segmented-control-module_root__"], [class*="segmented-control-module_item__"]',
  },
  {
    what: "a card in a chat",
    name: "--round-card",
    selector: ".made > :is(article, figure, section)",
  },
] as const;

function checkKinds(): Array<string> {
  const faults = new Set<string>();
  const root = getComputedStyle(document.documentElement);
  // A sheet stands flat on the keyboard, as it does on the bottom of the screen.
  const given = document.documentElement.style.getPropertyValue("--page-height");
  const bottom = given === "" ? keyboardTop() : Number.parseFloat(given);
  for (const { what, name, selector } of KINDS) {
    const wanted = Number.parseFloat(root.getPropertyValue(name));
    for (const one of document.querySelectorAll(selector)) {
      const style = getComputedStyle(one);
      if (
        !one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        !isPainted(one, style)
      ) {
        continue;
      }
      const box = one.getBoundingClientRect();
      const expected = Math.min(wanted, box.width / 2, box.height / 2);
      for (const corner of CORNERS) {
        const [, x, y] = corner;
        const radius = radiusOf(box, style, corner);
        const isAtEdge =
          box[x] <= 1 || box[x] >= innerWidth - 1 || box[y] <= 1 || box[y] >= bottom - 1;
        if (Math.abs(radius - expected) > 0.5 && !(isAtEdge && radius === 0)) {
          faults.add(
            `${nameOf(one)} is ${what} with a corner of ${Math.round(radius)} px, not ${name} (${Math.round(expected)})`,
          );
        }
      }
    }
  }
  return [...faults];
}

/** What scrolls past a corner is near it just for now. At the start and the end of its way it is there to stay. */
function isPassing(scroller: Element, { overflowY }: CSSStyleDeclaration, [, , y]: Corner) {
  const { scrollTop, scrollHeight, clientHeight } = scroller;
  const end = scrollHeight - clientHeight;
  return /auto|scroll/.test(overflowY) && (y === "top" ? scrollTop > 1 : scrollTop < end - 1);
}

/** A shape that lies close in the corner of another has the same centre to its corner, so that the gap is as wide all the way round. */
export function checkCorners(): Array<string> {
  const faults = new Set(checkKinds());
  for (const one of document.querySelectorAll("body *")) {
    if (
      one.closest("svg, [inert], [aria-hidden=true]") !== null ||
      !one.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    ) {
      continue;
    }
    const style = getComputedStyle(one);
    const box = one.getBoundingClientRect();
    if (style.display === "inline" || (box.width <= MARK && box.height <= MARK)) {
      continue;
    }
    if (isOver(one)) {
      continue;
    }
    const painted = isPainted(one, style);
    const isPressed = !painted && one.matches("button, a, [role=option], [role=menuitem], summary");
    if (!painted && !isPressed) {
      continue;
    }
    for (const corner of CORNERS) {
      const [, x, y] = corner;
      const radius = radiusOf(box, style, corner);
      if (isPressed && radius === 0) {
        continue;
      }
      for (let up = one.parentElement; up !== null && up !== document.body; up = up.parentElement) {
        const around = getComputedStyle(up);
        if (isPassing(up, around, corner)) {
          break;
        }
        const outer = up.getBoundingClientRect();
        const gaps = [Math.abs(box[x] - outer[x]), Math.abs(box[y] - outer[y])];
        const gap = Math.max(...gaps);
        if (gap > OWN) {
          break;
        }
        const outerRadius = radiusOf(outer, around, corner);
        if (outerRadius === 0 || !(isPainted(up, around) || clips(around))) {
          if (isOver(up)) {
            break;
          }
          continue;
        }
        const least = Math.max(0, outerRadius - gap);
        const most = Math.max(0, outerRadius - Math.min(...gaps));
        const border = Number.parseFloat(around.borderTopWidth);
        // A corner past the curve of what clips it isn't seen, such as that of a slice under a thin one in a bar.
        const isCut =
          clips(around) &&
          (gap <= border + 0.5 ||
            (gap < outerRadius &&
              Math.hypot(...gaps.map((one) => outerRadius - one)) > outerRadius - border));
        const isSharp = !isCut && radius < least - MARGIN;
        const isRound = gap < FOLLOWS && radius > most + MARGIN;
        if (isSharp || isRound) {
          const words = (one.ariaLabel ?? one.textContent ?? "").trim().replaceAll(/\s+/g, " ");
          const about = `${nameOf(one)} “${words.slice(0, 24)}”`;
          faults.add(
            `${isPressed ? "Pressed, " : ""}${about} has a corner of ${Math.round(radius)} px, ${gaps.map(Math.round).join(" and ")} px inside ${nameOf(up)} with ${Math.round(outerRadius)}: ${Math.round(least)}${Math.round(most) === Math.round(least) ? "" : ` to ${Math.round(most)}`} follows it`,
          );
        }
        break;
      }
    }
  }
  return [...faults];
}
