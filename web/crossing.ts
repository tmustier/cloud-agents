import { useLayoutEffect, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { CROSSING_FLIGHT, settleIn } from "./flight.ts";
import { prefersReducedMotion } from "./held.tsx";
import { isNarrow, onMoved, showInstead } from "./hooks.ts";
import { PLACE_PATHS, placeAt } from "./places.ts";

/** The two places of the switch at the foot, which cross over while the one that leaves is still on screen. */
export type Crossing = "focus" | "threads";

let crossing: Crossing | undefined;
const listeners = new Set<() => void>();

function set(next: Crossing | undefined): void {
  if (crossing !== next) {
    crossing = next;
    for (const listener of listeners) {
      listener();
    }
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const isAtRest = ({ dataset }: HTMLElement): boolean =>
  dataset["menu"] === undefined &&
  dataset["menuPeek"] === undefined &&
  dataset["cloudOut"] === undefined;

export function crossTo(to: Crossing, move: (path: string) => void = showInstead): void {
  const from = placeAt(location.pathname);
  const main = document.querySelector("main");
  const crosses =
    isNarrow() &&
    !prefersReducedMotion() &&
    from === (to === "focus" ? "threads" : "focus") &&
    main !== null &&
    isAtRest(main);
  set(crosses ? to : undefined);
  move(PLACE_PATHS[to]);
}

/** Shows at once what the screens were crossing over to, for what begins from there, such as the menu. */
export function endCrossing(): void {
  if (crossing !== undefined) {
    flushSync(() => set(undefined));
  }
}

function endIfElsewhere(): void {
  if (placeAt(location.pathname) !== crossing) {
    set(undefined);
  }
}

export function useCrossing(main: RefObject<HTMLElement | null>): Crossing | undefined {
  const to = useSyncExternalStore(subscribe, () => crossing);
  useLayoutEffect(() => {
    if (to === undefined) {
      return undefined;
    }
    let isOver = false;
    const upper = main.current?.querySelector(":scope > .place");
    const moves = (upper?.getAnimations({ subtree: true }) ?? []).filter(
      (move) => "transitionProperty" in move || move.id === CROSSING_FLIGHT,
    );
    void Promise.allSettled(moves.map(({ finished }) => finished)).then(() => {
      if (isOver) {
        return;
      }
      endCrossing();
      if (to === "threads") {
        const home = main.current?.querySelector<HTMLElement>(":scope > .list [data-cloud-home]");
        if (home) {
          settleIn(home);
        }
      }
    });
    const ignore = onMoved(endIfElsewhere);
    return () => {
      isOver = true;
      ignore();
    };
  }, [main, to]);
  return to;
}
