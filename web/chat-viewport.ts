export type ChatViewportMode =
  | { readonly kind: "following"; readonly atAsk: boolean }
  | { readonly kind: "holding"; readonly showToEnd: boolean }
  | { readonly kind: "reading"; readonly showToEnd: boolean; readonly opened?: true }
  | { readonly kind: "jumping"; readonly target: string };

export const FOLLOWING_END: ChatViewportMode = { kind: "following", atAsk: false };
export const FOLLOWING_ASK: ChatViewportMode = { kind: "following", atAsk: true };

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
      return b.kind === "reading" && a.showToEnd === b.showToEnd && a.opened === b.opened;
    case "jumping":
      return b.kind === "jumping" && a.target === b.target;
  }
}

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

export function onViewportLeaveAsk(mode: ChatViewportMode, nearEnd: boolean): ChatViewportMode {
  if (mode.kind === "following" && mode.atAsk) {
    return nearEnd ? FOLLOWING_END : { kind: "reading", showToEnd: false };
  }
  return mode;
}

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

export function onViewportResizeNearEnd(
  mode: ChatViewportMode,
  nearEnd: boolean,
): ChatViewportMode {
  if (mode.kind === "reading" && mode.opened) {
    return { ...mode, showToEnd: !nearEnd };
  }
  if (mode.kind === "reading" && nearEnd) {
    return FOLLOWING_END;
  }
  return mode;
}

export function onViewportJumpSettled(found: boolean): ChatViewportMode {
  return found ? { kind: "reading", showToEnd: false } : FOLLOWING_END;
}

/** What was pressed to open it stays under the finger, however much appears below it and when. */
export function onViewportOpened(mode: ChatViewportMode): ChatViewportMode {
  return { kind: "reading", showToEnd: isAwayMode(mode), opened: true };
}

/** What closes can bring the end back into view, which is followed again then. */
export function onViewportClosed(mode: ChatViewportMode): ChatViewportMode {
  return mode.kind === "reading" ? detachViewport(mode.showToEnd) : mode;
}

export function detachViewport(showToEnd = false): ChatViewportMode {
  return { kind: "reading", showToEnd };
}
