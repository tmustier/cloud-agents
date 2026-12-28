import { elementOf, SLOP } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-28 — how much of its speed a list keeps for each millisecond after a finger let go, as iOS has it.
const KEPT = 0.998;
// agent-default (not a user rule): 2026-12-28 — over how long before it lets go a finger's speed is taken.
const SPEED_MS = 80;
// agent-default (not a user rule): 2026-12-28 — pixels per millisecond below which a list stands still.
const STILL = 0.02;
// agent-default (not a user rule): 2026-12-28 — a finger that stays longer has not tapped.
const TAP_MS = 500;

/** Moves `scroller` by parts of a pixel, which `scrollTop` rounds off, and along with what others scroll meanwhile. */
function movesOf(scroller: HTMLElement): (by: number) => boolean {
  let at = scroller.scrollTop;
  let left = at;
  return (by) => {
    const now = scroller.scrollTop;
    at = now === left ? at : now;
    const most = scroller.scrollHeight - scroller.clientHeight;
    const wanted = at + by;
    at = Math.min(Math.max(wanted, 0), most);
    scroller.scrollTop = at;
    left = scroller.scrollTop;
    return at === wanted;
  };
}

/** Presses what lies under `strip`, and leaves a text box as a press elsewhere does. */
function pressUnder(strip: HTMLElement, { clientX, clientY }: Touch): void {
  const under = document
    .elementsFromPoint(clientX, clientY)
    .find((element) => !strip.contains(element));
  const focused = document.querySelector<HTMLElement>(":focus");
  if (under !== undefined && focused?.contains(under) === false) {
    focused.blur();
  }
  under?.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX, clientY }),
  );
}

/**
 * Lets a finger on `strip`, a switch that WebKit scrolls nothing under, scroll `scroller` and press what lies
 * there. Text that is selected gets its handles back: the strip is out of the way as long as it is.
 */
export function scrollsFrom(strip: HTMLElement, scroller: HTMLElement): () => void {
  const ended = new AbortController();
  const { signal } = ended;
  let from: { x: number; y: number; at: number; isTap: boolean } | undefined;
  let trail: Array<{ y: number; at: number }> = [];
  let move: ((by: number) => boolean) | undefined;
  let gliding = 0;
  const halt = () => {
    cancelAnimationFrame(gliding);
    gliding = 0;
  };
  const glide = (speed: number) => {
    const moveBy = movesOf(scroller);
    let left = speed;
    let last = performance.now();
    const step = (now: number) => {
      const kept = KEPT ** Math.max(now - last, 0);
      last = now;
      const isFree = moveBy((left * (1 - kept)) / -Math.log(KEPT));
      left *= kept;
      gliding = isFree && Math.abs(left) > STILL ? requestAnimationFrame(step) : 0;
    };
    gliding = requestAnimationFrame(step);
  };

  scroller.addEventListener(
    "touchstart",
    ({ target, touches, timeStamp }) => {
      const wasGliding = gliding !== 0;
      halt();
      from = undefined;
      move = undefined;
      const [touch] = touches;
      if (touches.length === 1 && touch !== undefined) {
        from = strip.contains(elementOf(target))
          ? { x: touch.clientX, y: touch.clientY, at: timeStamp, isTap: !wasGliding }
          : undefined;
        trail = [{ y: touch.clientY, at: timeStamp }];
      }
    },
    { passive: true, signal },
  );
  scroller.addEventListener(
    "touchmove",
    ({ touches: [touch], timeStamp }) => {
      if (from === undefined || touch === undefined) {
        return;
      }
      const last = trail.at(-1)?.y ?? touch.clientY;
      trail = [
        ...trail.filter(({ at }) => timeStamp - at < SPEED_MS),
        { y: touch.clientY, at: timeStamp },
      ];
      if (move !== undefined) {
        move(last - touch.clientY);
        return;
      }
      const by = touch.clientX - from.x;
      const down = Math.abs(touch.clientY - from.y);
      if (Math.abs(by) < SLOP && down < SLOP) {
        return;
      }
      if (by >= down) {
        from = undefined;
        return;
      }
      from.isTap = false;
      move = movesOf(scroller);
    },
    { passive: true, signal },
  );
  scroller.addEventListener(
    "touchend",
    ({ changedTouches: [touch], timeStamp }) => {
      if (from === undefined || touch === undefined) {
        return;
      }
      const since = trail.find(({ at }) => timeStamp - at < SPEED_MS);
      const last = trail.at(-1);
      if (from.isTap && timeStamp - from.at < TAP_MS) {
        pressUnder(strip, touch);
      } else if (move !== undefined && since !== undefined && last !== undefined) {
        glide((since.y - last.y) / Math.max(timeStamp - since.at, 1));
      }
      from = undefined;
    },
    { passive: true, signal },
  );
  scroller.addEventListener("touchcancel", () => (from = undefined), { signal });
  scroller.addEventListener("wheel", halt, { passive: true, signal });
  document.addEventListener(
    "selectionchange",
    () => {
      strip.hidden = getSelection()?.isCollapsed === false;
    },
    { signal },
  );

  const fit = new ResizeObserver(() =>
    strip.style.setProperty("--shown", `${scroller.clientHeight}px`),
  );
  fit.observe(scroller);
  return () => {
    halt();
    fit.disconnect();
    ended.abort();
  };
}
