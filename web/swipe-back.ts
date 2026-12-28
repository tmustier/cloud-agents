import { useEffect } from "react";
import type { RefObject } from "react";
import { back, useNarrow } from "./hooks.ts";
import { followSwipes, scrollsSideways } from "./swipe.ts";

// agent-default (not a user rule): 2026-12-26 — how long a screen takes to settle after the finger lets go.
const SETTLE_MS = 180;
// agent-default (not a user rule): 2026-12-26 — the share of the screen's width from which a swipe goes back.
const FAR = 0.35;
// agent-default (not a user rule): 2026-12-26 — how far a quick swipe has to go at least.
const FLICKED = 40;

const NOT_FROM =
  ".field, .desktop .screen, .slippy, dialog, [role='dialog'], input, textarea, [data-base-ui-swipe-ignore]";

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
 * under a chat that is leaving. Undefined `to` is the list itself, which has nowhere to go back to.
 */
export function useSwipeBack(main: RefObject<HTMLElement | null>, to: string | undefined): void {
  const narrow = useNarrow();
  useEffect(() => {
    const element = main.current;
    if (element === null || to === undefined || !narrow) {
      return undefined;
    }
    const shown = () => element.querySelector<HTMLElement>(":scope > .agent, :scope > .chat");
    const rest = (screen: HTMLElement) => {
      screen.style.transition = "";
      screen.style.translate = "";
    };
    let settling: ReturnType<typeof setTimeout> | undefined;
    const stop = followSwipes<{ screen: HTMLElement; target: Element }>(element, {
      start: (target) => {
        const screen = shown();
        const isFree =
          screen?.contains(target) === true &&
          target.closest(NOT_FROM) === null &&
          getSelection()?.isCollapsed !== false;
        return isFree && screen !== null ? { screen, target } : undefined;
      },
      goes: ({ screen, target }, by) => by > 0 && !scrollsSideways(target, screen),
      move: ({ screen }, by) => {
        clearTimeout(settling);
        moving = screen;
        element.dataset["peek"] = to === "/" ? "list" : "";
        screen.style.transition = "none";
        screen.style.translate = `${Math.max(by, 0)}px 0`;
      },
      end: ({ screen }, by, isFlick) => {
        const leaves = by > screen.clientWidth * FAR || (isFlick && by > FLICKED);
        screen.style.transition = `translate ${SETTLE_MS}ms ease-out`;
        screen.style.translate = leaves ? "100% 0" : "0 0";
        settling = setTimeout(() => {
          if (leaves) {
            back(to, false);
          } else {
            rest(screen);
            delete element.dataset["peek"];
            settled();
          }
        }, SETTLE_MS);
      },
    });
    return () => {
      stop();
      clearTimeout(settling);
      const screen = shown();
      if (screen !== null) {
        rest(screen);
      }
      delete element.dataset["peek"];
      settled();
    };
  }, [main, to, narrow]);
}
