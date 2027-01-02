import { note } from "./note.ts";
import { whenRested } from "./rest-timer.ts";

export type Lift = { readonly x: number; readonly y: number; readonly isHeld: boolean };

type Heard = {
  holdMs?: number | undefined;
  held?: () => void;
  moved?: (at: { readonly x: number; readonly y: number }) => void;
  lifted: (lift: Lift) => void;
  dropped?: (why: "taken" | "lost") => void;
};

export type Press = {
  readonly signal: AbortSignal;
  readonly isDown: () => boolean;
  readonly isHeld: () => boolean;
  readonly noHold: () => void;
  readonly takeClick: () => boolean;
  readonly end: () => void;
};

// On a busy page pointerup arrives after the page's own timers ran, and iOS sometimes fires click without pointerdown or
// pointerup. So the events' timestamps, not their arrival, tell a tap from a hold, and a click reveals a lost pointerup.
export function followPress(
  down: Pick<PointerEvent, "pointerId" | "timeStamp">,
  { holdMs, held, moved, lifted, dropped }: Heard,
): Press {
  const { pointerId, timeStamp: landedAt } = down;
  const ended = new AbortController();
  const { signal } = ended;
  let isShown = false;
  let stopResting: (() => void) | undefined;
  const end = () => {
    stopResting?.();
    ended.abort();
  };
  const drop = (why: "taken" | "lost") => {
    end();
    dropped?.(why);
  };
  const lift = (x: number, y: number, at: number) => {
    const isHeld = isShown && holdMs !== undefined && at - landedAt >= holdMs;
    end();
    if (isShown && !isHeld) {
      note("late lift", {
        ms: Math.round(at - landedAt),
        late: Math.round(performance.now() - at),
      });
    }
    lifted({ x, y, isHeld });
  };
  if (holdMs !== undefined) {
    stopResting = whenRested(holdMs, () => {
      isShown = true;
      held?.();
    });
  }
  const options = { capture: true, signal };
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId === pointerId) {
        moved?.({ x: event.clientX, y: event.clientY });
      }
    },
    options,
  );
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId === pointerId) {
        lift(event.clientX, event.clientY, event.timeStamp);
      }
    },
    options,
  );
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerId === pointerId) {
        drop("taken");
      }
    },
    options,
  );
  window.addEventListener(
    "touchend",
    ({ touches, changedTouches: [finger], timeStamp }) => {
      if (touches.length > 0) {
        return;
      }
      if (finger === undefined) {
        drop("lost");
      } else {
        lift(finger.clientX, finger.clientY, timeStamp);
      }
    },
    options,
  );
  window.addEventListener("touchcancel", () => drop("taken"), options);
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event !== down && event.isPrimary) {
        note("lost lift", { by: "press" });
        drop("lost");
      }
    },
    options,
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        drop("taken");
      }
    },
    options,
  );
  return {
    signal,
    isDown: () => !signal.aborted,
    isHeld: () => isShown && !signal.aborted,
    noHold: () => stopResting?.(),
    takeClick: () => {
      if (signal.aborted) {
        return false;
      }
      note("lost lift", { by: "click" });
      end();
      return true;
    },
    end,
  };
}

// agent-default (not a user rule): 2026-12-28 — how far beside a button a finger may lift and still have pressed it.
const NEAR_PX = 16;

export const isNear = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;
