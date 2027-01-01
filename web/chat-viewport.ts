/**
 * Explicit scroll/viewport mode for a chat transcript:
 * - `following`: pinned to the live end (optionally framing an open question via `atAsk`)
 * - `holding`: pinned to the start of an answer that is longer than the screen, until the reader moves
 * - `reading`: detached from the end while reading earlier content (`showToEnd` controls the jump-to-end arrow)
 * - `jumping`: seeking a specific message `#m<target>` until it arrives
 *
 * Illegal combinations (`atEnd && away`, `atAsk && isJumping`) are unrepresentable.
 */
export type ChatViewportMode =
  | { readonly kind: "following"; readonly atAsk: boolean }
  | { readonly kind: "holding"; readonly showToEnd: boolean }
  | { readonly kind: "reading"; readonly showToEnd: boolean }
  | { readonly kind: "jumping"; readonly target: string };

export const FOLLOWING_END: ChatViewportMode = { kind: "following", atAsk: false };
export const FOLLOWING_ASK: ChatViewportMode = { kind: "following", atAsk: true };

/** At the start of an answer, which `showToEnd` says goes on below. */
export const holdViewport = (showToEnd: boolean): ChatViewportMode => ({
  kind: "holding",
  showToEnd,
});

export function initialViewportMode(target: string | undefined): ChatViewportMode {
  return target === undefined ? FOLLOWING_END : { kind: "jumping", target };
}

export const isFollowingMode = (
  mode: ChatViewportMode,
): mode is Extract<ChatViewportMode, { kind: "following" }> => mode.kind === "following";

export const isAtEndMode = (mode: ChatViewportMode): boolean =>
  mode.kind === "following" && !mode.atAsk;

export const isAtAskMode = (mode: ChatViewportMode): boolean =>
  mode.kind === "following" && mode.atAsk;

export const isHoldingMode = (mode: ChatViewportMode): boolean => mode.kind === "holding";

/** Whether the page places the chat by itself as it grows. */
export const isPinnedMode = (mode: ChatViewportMode): boolean =>
  isFollowingMode(mode) || isHoldingMode(mode);

export const isAwayMode = (mode: ChatViewportMode): boolean =>
  mode.kind === "reading" && mode.showToEnd;

export const hasMoreBelow = (mode: ChatViewportMode): boolean =>
  (mode.kind === "reading" || mode.kind === "holding") && mode.showToEnd;

export const isJumpingMode = (mode: ChatViewportMode): boolean => mode.kind === "jumping";

export function sameViewportMode(a: ChatViewportMode, b: ChatViewportMode): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case "following":
      return b.kind === "following" && a.atAsk === b.atAsk;
    case "holding":
      return b.kind === "holding" && a.showToEnd === b.showToEnd;
    case "reading":
      return b.kind === "reading" && a.showToEnd === b.showToEnd;
    case "jumping":
      return b.kind === "jumping" && a.target === b.target;
  }
}

/** Transitions when the user scrolls the transcript. */
export function onViewportScroll(
  mode: ChatViewportMode,
  input: {
    readonly nearEnd: boolean;
    readonly wentUp: boolean;
    readonly showsQuestionButtons: boolean;
  },
): ChatViewportMode {
  if (input.nearEnd) {
    return FOLLOWING_END;
  }
  if (mode.kind === "following" && !mode.atAsk && !input.wentUp) {
    return FOLLOWING_END;
  }
  return { kind: "reading", showToEnd: !input.showsQuestionButtons };
}

/** Transitions when the user interacts with the scroller (pointer/wheel/key), detaching ask-framing. */
export function onViewportLeaveAsk(mode: ChatViewportMode, nearEnd: boolean): ChatViewportMode {
  if (mode.kind === "following" && mode.atAsk) {
    return nearEnd ? FOLLOWING_END : { kind: "reading", showToEnd: false };
  }
  return mode;
}

/** Transitions when a leading question appears or disappears. Never overrides `jumping` or `reading`. */
export function onViewportLeadingAsk(
  mode: ChatViewportMode,
  hasLeadingAsk: boolean,
): ChatViewportMode {
  if (mode.kind === "holding") {
    return hasLeadingAsk ? FOLLOWING_ASK : mode;
  }
  if (mode.kind !== "following") {
    return mode;
  }
  return hasLeadingAsk ? FOLLOWING_ASK : FOLLOWING_END;
}

/** Transitions when ResizeObserver detects the viewport is back near the end. */
export function onViewportResizeNearEnd(
  mode: ChatViewportMode,
  nearEnd: boolean,
): ChatViewportMode {
  if (mode.kind === "reading" && nearEnd) {
    return FOLLOWING_END;
  }
  return mode;
}

/** Transitions when a `#m<target>` jump finishes (either landed on the row or missing). */
export function onViewportJumpSettled(found: boolean): ChatViewportMode {
  return found ? { kind: "reading", showToEnd: false } : FOLLOWING_END;
}

/** Transitions when the user or chat detaches from the live end to read a specific position. */
export function detachViewport(showToEnd = false): ChatViewportMode {
  return { kind: "reading", showToEnd };
}
