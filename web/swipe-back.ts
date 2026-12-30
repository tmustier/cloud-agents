import { reveal } from "./covered.ts";
import { useEffect } from "react";
import type { RefObject } from "react";
import { DRAG_SURFACE, tickDrag } from "./haptics.ts";
import { back, endSlide, useNarrow } from "./hooks.ts";
import { placeAt } from "./places.ts";
import { followSwipes, scrollsBack } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-28 — how long a screen takes at most to settle after the finger lets go.
const SETTLE_MS = 140;
// agent-default (not a user rule): 2026-12-28 — how fast a screen leaves at least, in pixels per millisecond.
const LEAVE_SPEED = 2.5;
// agent-default (not a user rule): 2026-12-28 — the share of the screen's width from which a swipe goes back.
const FAR = 0.3;
// agent-default (not a user rule): 2026-12-28 — how much further a finger's speed carries the screen it lets go of.
const CARRY_MS = 200;

// agent-default (not a user rule): 2026-12-30 — in a file, a finger that sets off later than this is selecting text: Thomas's
// swipes set off within a tenth of a second, and his holds after two to four.
const FILE_WITHIN_MS = 150;
// agent-default (not a user rule): 2026-12-30 — how near the left side a swipe back may be as slow as it likes, in pixels.
const SIDE = 40;

const NOT_FROM =
  ".field:focus-within, .desktop .screen, .slippy, .poked, dialog, [role='dialog'], input, textarea, [data-base-ui-swipe-ignore]";

type Grip = { screen: HTMLElement; target: Element; caughtAt?: number };

/** The screen a finger moves, until it is back in its place or gone. */
let moving: HTMLElement | undefined;
let waiting: (() => void) | undefined;

function settled(): void {
  const run = waiting;
  moving = undefined;
  waiting = undefined;
  run?.();
}

/** Runs `run` now, or once the swipe under way has settled: another screen in its place would end the swipe there. */
export function afterSwipe(run: () => void): void {
  if (moving?.isConnected === true) {
    waiting = run;
  } else {
    run();
  }
}

/**
 * On a phone, lets a swipe to the right take the screen that shows with it and go back to `to`: the list shows
 * or another place shows under a chat that is leaving, and takes presses from the moment the finger lets go. `to` is
 * undefined in a place itself, where a swipe brings out the menu (`menu.tsx`). A new `screenKey` drops the old grip
 * even when Back would still lead to the same place.
 */
export function useSwipeBack(
  main: RefObject<HTMLElement | null>,
  to: string | undefined,
  screenKey: string,
): void {
  const narrow = useNarrow();
  useEffect(() => {
    const element = main.current;
    if (element === null || to === undefined || !narrow) {
      return undefined;
    }
    const shown = () => element.querySelector<HTMLElement>(":scope > .agent, :scope > .chat");
    const rest = (screen: HTMLElement | null) => {
      screen?.style.removeProperty("transition");
      screen?.style.removeProperty("translate");
      delete element.dataset["peek"];
    };
    let settling:
      | { screen: HTMLElement; timer: ReturnType<typeof setTimeout>; leaves: boolean }
      | undefined;
    const settle = (screen: HTMLElement, leaves: boolean, ms: number) => {
      screen.style.transition = `translate ${ms}ms var(--slide-ease)`;
      screen.style.translate = leaves ? "100% 0" : "0 0";
      settling = { screen, timer: setTimeout(finish, ms), leaves };
    };
    const pressed = new AbortController();
    const finish = () => {
      if (settling === undefined) {
        return;
      }
      const { screen, timer, leaves } = settling;
      clearTimeout(timer);
      settling = undefined;
      if (leaves) {
        window.addEventListener("popstate", () => requestAnimationFrame(() => arrive(screen)), {
          once: true,
          signal: pressed.signal,
        });
        back(to, false);
      } else {
        rest(screen);
        settled();
      }
    };
    /** Has what shows be in its place, where going back led to the same chat or to another one over the same place. */
    const arrive = (left: HTMLElement) => {
      if (moving === left) {
        rest(shown());
        settled();
      }
    };
    element.addEventListener("pointerdown", () => settling?.leaves === true && finish(), {
      capture: true,
      signal: pressed.signal,
    });
    // Suspense can replace its fallback at the same address. Touch events keep targeting the detached node.
    const replaced = new MutationObserver(() => {
      if (moving !== undefined && !moving.isConnected) {
        replaced.disconnect();
        rest(moving);
        settled();
      }
    });
    const stop = followSwipes<Grip>(element, {
      start: (target) => {
        const screen = shown();
        const isFree =
          screen?.contains(target) === true &&
          (target.closest(NOT_FROM) === null || target.closest(DRAG_SURFACE) !== null) &&
          getSelection()?.isCollapsed !== false;
        return isFree && screen !== null ? { screen, target } : undefined;
      },
      within: (target, x) =>
        x > SIDE && target.closest(".file-page > .scroll") !== null ? FILE_WITHIN_MS : Infinity,
      goes: ({ screen, target }, by) => by > 0 && !scrollsBack(target, screen),
      move: (grip, by) => {
        const { screen, target } = grip;
        if (!screen.isConnected) {
          return;
        }
        if (grip.caughtAt === undefined) {
          grip.caughtAt =
            settling?.screen === screen ? screen.getBoundingClientRect().left : endSlide(screen);
          replaced.observe(element, { childList: true });
          tickDrag(target);
        }
        clearTimeout(settling?.timer);
        settling = undefined;
        if (moving !== screen) {
          moving = screen;
          const under = placeAt(to);
          if (under !== undefined) {
            reveal(under);
          }
          element.dataset["peek"] =
            under === undefined ? "" : under === "threads" ? "list" : "place";
        }
        screen.style.transition = "none";
        screen.style.translate = `${Math.max(grip.caughtAt + by, 0)}px 0`;
      },
      end: ({ screen, caughtAt = 0 }, by, speed) => {
        replaced.disconnect();
        if (!screen.isConnected) {
          return;
        }
        const width = screen.clientWidth;
        if (by + speed * CARRY_MS > width * FAR) {
          const ms = (width - caughtAt - by) / Math.max(speed, LEAVE_SPEED);
          settle(screen, true, Math.min(Math.max(ms, 0), SETTLE_MS));
        } else {
          settle(screen, false, SETTLE_MS);
        }
      },
    });
    return () => {
      replaced.disconnect();
      stop();
      pressed.abort();
      clearTimeout(settling?.timer);
      rest(shown());
      settled();
    };
  }, [main, to, narrow, screenKey]);
}
