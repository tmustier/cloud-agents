import { note } from "./note.ts";
import { whenRested } from "./rest-timer.ts";

/** Where a finger lifted, and whether it had rested long enough by its own clock to be a hold. */
export type Lift = { readonly x: number; readonly y: number; readonly isHeld: boolean };

type Heard = {
  /** How long a finger rests for a hold. Without it a press is never one. */
  holdMs?: number | undefined;
  /**
   * The page has not heard of a lift for `holdMs`. The finger may have lifted all the same, with the news still on its
   * way, so this only shows what a hold does: `lifted` says whether it was one.
   */
  held?: () => void;
  moved?: (at: { readonly x: number; readonly y: number }) => void;
  lifted: (lift: Lift) => void;
  /** The browser took the press away, or this one's lift got lost before the next press. */
  dropped?: (why: "taken" | "lost") => void;
};

export type Press = {
  /** Aborted once the press is over. */
  readonly signal: AbortSignal;
  readonly isDown: () => boolean;
  /** Whether `held` ran and nothing has been heard of the finger's lift. */
  readonly isHeld: () => boolean;
  /** Leaves the press a tap or a slide, however long it lasts. */
  readonly noHold: () => void;
  /** Ends the press as a tap when its click comes without its lift; false when it was over already. */
  readonly takeClick: () => boolean;
  readonly end: () => void;
};

/**
 * Follows a press from where it landed until it lifts, however late or incomplete the browser's news of it is. A busy
 * page hears of a lift after its own timers ran, and iOS at times clicks without saying that the finger came or went.
 * So the times that the events carry tell a tap from a hold, not when they arrive, and a click tells of a lost lift.
 */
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
  // Only heard while the press goes on, so when its `pointerup` got lost.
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

/** Whether a point is on `box`, or near enough to be meant for it. */
export const isNear = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;
