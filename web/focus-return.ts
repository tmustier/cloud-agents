import type { Item } from "./focus.ts";
import { HABITS } from "./habits/enabled.ts";

export const AWAY_MS = HABITS.openedAgainMs;

/** Tracks whether the document is hidden and since when, independent of list polling. */
export type VisibilityAwayState =
  | { readonly phase: "visible" }
  | { readonly phase: "hidden"; readonly hiddenAt: number };

/** Whether an initial load or long return to "/" is still armed to open Focus automatically. */
export type FocusReturnState =
  | { readonly phase: "armed"; readonly readAt: number }
  | { readonly phase: "settled" };

export function initialFocusReturn(isHome: boolean, bootedFresh: boolean): FocusReturnState {
  return isHome ? { phase: "armed", readAt: bootedFresh ? -1 : 0 } : { phase: "settled" };
}

export type VisibilityChangeResult = {
  readonly away: VisibilityAwayState;
  readonly focus: FocusReturnState | undefined;
};

export type FocusReturnEvaluation = {
  readonly opens: boolean;
  readonly nextFocus: FocusReturnState;
};

export function onVisibilityChange(
  away: VisibilityAwayState,
  visibilityState: DocumentVisibilityState,
  now: number,
  isAtRoot: boolean,
  listVersion: number,
): VisibilityChangeResult {
  if (visibilityState === "hidden") {
    return {
      away: away.phase === "hidden" ? away : { phase: "hidden", hiddenAt: now },
      focus: undefined,
    };
  }
  if (away.phase === "hidden" && now - away.hiddenAt > AWAY_MS) {
    return {
      away: { phase: "visible" },
      focus: isAtRoot ? { phase: "armed", readAt: listVersion } : { phase: "settled" },
    };
  }
  return { away: { phase: "visible" }, focus: undefined };
}

export function evaluateFocusReturn(
  focus: FocusReturnState,
  input: {
    readonly isHome: boolean;
    readonly items: ReadonlyArray<Pick<Item, "kind">>;
    readonly isReady: boolean;
    readonly listVersion: number;
  },
): FocusReturnEvaluation {
  const opens =
    HABITS.opensOnFocus &&
    input.isHome &&
    focus.phase === "armed" &&
    input.isReady &&
    input.items.some(({ kind }) => kind !== "result");
  if (
    focus.phase === "armed" &&
    (!input.isHome || (input.isReady && !opens && input.listVersion > focus.readAt))
  ) {
    return { opens, nextFocus: { phase: "settled" } };
  }
  return { opens, nextFocus: focus };
}
