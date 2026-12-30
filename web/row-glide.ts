import { KEPT, SPEED_MS, STILL, TAP_MS } from "./glide.ts";
import { note } from "./note.ts";
import { SLOP } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-29 — how much of a finger's way a row follows past its end, and how fast it springs back, as iOS has it.
const GIVES = 0.55;
const SPRING = 0.015;

type Hit = "direct" | "nearest";

/** A project can be pressed just beside it, where a row of keys needs an exact hit. */
function controlAt(row: HTMLElement, x: number, y: number, hit: Hit): HTMLElement | undefined {
  let nearest: HTMLElement | undefined;
  let gap = SLOP;
  for (const control of row.querySelectorAll<HTMLElement>(":scope > :is(button, a[href])")) {
    const { left, right, top, bottom } = control.getBoundingClientRect();
    if (y < top || y > bottom) {
      continue;
    }
    const away = Math.max(left - x, x - right, 0);
    if (away === 0) {
      return control;
    }
    if (hit === "nearest" && away < gap) {
      nearest = control;
      gap = away;
    }
  }
  return nearest;
}

export type RowGlide = {
  /** Brings `button` to where the row starts, also the last one, until it is told of another or of none. */
  keepAtStart: (button: HTMLElement | undefined) => void;
  stop: () => void;
};

/** A ref for a strip of buttons or links that can be pressed while it moves. */
export const glideRow = (row: HTMLElement | null) =>
  row === null ? undefined : glidesUnderFinger(row, "direct").stop;

/**
 * Lets a finger push a row of buttons or links sideways, and press them while the row still moves.
 *
 * WebKit tells a page nothing of a finger that lands on what it scrolls, only stops it, and Chrome drops a quick tap
 * on one (`_shouldIgnoreTouchEvent` in
 * https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/ios/WKContentViewInteraction.mm). So the row's
 * `touch-action` leaves sideways to this, which moves it as iOS does and makes its own click of each tap: Chrome makes
 * none of the first after a flick that `touch-action` kept from it. The row's CSS leaves
 * `--room-start` before the first button and `--room-end` after the last.
 */
export function glidesUnderFinger(row: HTMLElement, hit: Hit): RowGlide {
  row.dataset["glides"] = "";
  const ended = new AbortController();
  const { signal } = ended;
  let finger:
    | {
        id: number;
        x: number;
        y: number;
        at: number;
        button: HTMLElement | undefined;
        drags: boolean;
      }
    | undefined;
  let trail: Array<{ x: number; at: number }> = [];
  let at = 0;
  let past = 0;
  let room = 0;
  let goal: number | undefined;
  let gliding = 0;
  let isClickSpent = false;

  const endOfButtons = () => Math.max(row.scrollWidth - row.clientWidth - Math.abs(past) - room, 0);
  const end = () => endOfButtons() + room;
  const put = (to: number) => {
    const most = end();
    at = to;
    past = Math.min(to, 0) + Math.max(to - most, 0);
    row.style.setProperty("--room-start", `${Math.max(-past, 0)}px`);
    row.style.setProperty("--room-end", `${room + Math.max(past, 0)}px`);
    row.scrollLeft = Math.max(to, 0);
  };
  const halt = () => {
    cancelAnimationFrame(gliding);
    gliding = 0;
    goal = undefined;
  };
  const glide = (from: number) => {
    let speed = from;
    let last = performance.now();
    const step = (now: number) => {
      const ms = Math.max(now - last, 0);
      last = now;
      const bound = Math.min(Math.max(goal ?? at, 0), end());
      if (at === bound) {
        goal = undefined;
        const kept = KEPT ** ms;
        put(at + (speed * (1 - kept)) / -Math.log(KEPT));
        speed *= kept;
      } else {
        const off = at - bound;
        const pull = speed + SPRING * off;
        const left = Math.exp(-SPRING * ms);
        put(bound + (off + pull * ms) * left);
        speed = (speed - SPRING * pull * ms) * left;
        if (Math.abs(at - bound) < 0.5 && Math.abs(speed) < STILL) {
          put(bound);
        }
      }
      const isMoving = goal !== undefined || past !== 0 || Math.abs(speed) > STILL;
      gliding = isMoving ? requestAnimationFrame(step) : 0;
    };
    gliding = requestAnimationFrame(step);
  };

  row.addEventListener(
    "pointerdown",
    ({ pointerId, pointerType, isPrimary, clientX: x, clientY: y, timeStamp }) => {
      // The first finger of a new touch says that the one before has left, though iOS may not have.
      if (finger !== undefined && !isPrimary) {
        return;
      }
      isClickSpent = false;
      if (pointerType === "mouse") {
        return;
      }
      isClickSpent = true;
      const button = controlAt(row, x, y, hit);
      halt();
      if (past === 0) {
        at = row.scrollLeft;
      }
      finger = { id: pointerId, x, y, at: timeStamp, button, drags: false };
      trail = [{ x, at: timeStamp }];
    },
    { signal },
  );
  row.addEventListener(
    "pointermove",
    ({ pointerId, clientX: x, clientY: y, timeStamp }) => {
      if (finger?.id !== pointerId) {
        return;
      }
      const by = (trail.at(-1)?.x ?? x) - x;
      trail = [...trail.filter((one) => timeStamp - one.at < SPEED_MS), { x, at: timeStamp }];
      if (!finger.drags) {
        if (Math.hypot(x - finger.x, y - finger.y) < SLOP) {
          return;
        }
        finger.button = undefined;
        if (end() === 0) {
          return;
        }
        finger.drags = true;
        row.setPointerCapture(pointerId);
        return;
      }
      const isOut = past !== 0 || at + by < 0 || at + by > end();
      put(at + (isOut ? by * GIVES * (1 - Math.abs(past) / row.clientWidth) ** 2 : by));
    },
    { signal },
  );
  const lift = ({ type, pointerId, timeStamp }: PointerEvent) => {
    if (finger?.id !== pointerId) {
      return;
    }
    const { button, drags, at: landed } = finger;
    finger = undefined;
    const isLetGo = type === "pointerup";
    const since = trail.find((one) => timeStamp - one.at < SPEED_MS);
    const last = trail.at(-1);
    if (isLetGo && drags && since !== undefined && last !== undefined) {
      glide((since.x - last.x) / Math.max(timeStamp - since.at, 1));
    } else if (past !== 0) {
      glide(0);
    }
    if (isLetGo && timeStamp - landed < TAP_MS) {
      button?.click();
    }
  };
  // Wherever the finger lifts: a button that goes away under it takes its events along.
  window.addEventListener("pointerup", lift, { signal });
  window.addEventListener("pointercancel", lift, { signal });
  row.addEventListener(
    "click",
    (event) => {
      const isFromFinger = event.detail !== 0;
      if (finger !== undefined && !finger.drags && isFromFinger) {
        const { button } = finger;
        finger = undefined;
        note("lost lift", { by: "click" });
        event.preventDefault();
        event.stopPropagation();
        button?.click();
        return;
      }
      if (isClickSpent && isFromFinger) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true, signal },
  );
  row.addEventListener("wheel", () => past === 0 && halt(), { passive: true, signal });
  return {
    keepAtStart: (button) => {
      halt();
      if (past === 0) {
        at = row.scrollLeft;
      }
      const most = endOfButtons();
      const first = row.firstElementChild;
      const start =
        button === undefined || first === null || most === 0
          ? undefined
          : button.getBoundingClientRect().left - first.getBoundingClientRect().left;
      room = start === undefined ? 0 : Math.max(Math.ceil(start - most), 0);
      put(at);
      if (finger !== undefined) {
        return;
      }
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        put(Math.min(Math.max(start ?? at, 0), end()));
        return;
      }
      goal = start;
      glide(0);
    },
    stop: () => {
      halt();
      ended.abort();
      delete row.dataset["glides"];
    },
  };
}
