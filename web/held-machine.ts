import type { PendingAnswer } from "./list-motion.ts";

/** Until when an agent can wait: a time, when it has `news`, or as long as that among the pinned ones. */
export type LaterUntil = number | "news" | "pin";

/** Typed target for held actions so consumers never parse space-delimited keys. */
export type HeldTarget =
  | { readonly kind: "archive"; readonly ids: ReadonlyArray<string> }
  | { readonly kind: "later"; readonly agentId: string; readonly until: LaterUntil }
  | { readonly kind: "end"; readonly agentId: string; readonly item: string }
  | { readonly kind: "other" };

export const OTHER_TARGET: HeldTarget = { kind: "other" };

/** A press that has not been sent yet. */
export type Press = {
  readonly said: string;
  readonly about?: string | undefined;
  readonly ms: number;
  readonly until: number;
  readonly answers?: PendingAnswer | undefined;
  readonly target: HeldTarget;
};

/** Explicit lifecycle of a held action on the undo bus. */
export type HeldAction =
  | {
      readonly phase: "holding";
      readonly key: string;
      readonly target: HeldTarget;
      readonly press: Press;
    }
  | {
      readonly phase: "committing";
      readonly key: string;
      readonly target: HeldTarget;
      readonly answers?: PendingAnswer | undefined;
      readonly startedAt: number;
    }
  | {
      readonly phase: "settled";
      readonly key: string;
      readonly target: HeldTarget;
      readonly answers?: PendingAnswer | undefined;
      readonly settledAt: number;
    }
  | {
      readonly phase: "undone";
      readonly key: string;
      readonly target: HeldTarget;
      readonly undoneAt: number;
    };

// agent-default (not a user rule): 2026-12-31 — cap retained settled/undone held actions so long sessions stay bounded.
export const MAX_RETAINED_HELD = 64;
// agent-default (not a user rule): 2026-12-31 — drop settled/undone actions once the list has had ample time to catch up.
export const RETAINED_TTL_MS = 5 * 60_000;

export function heldKey(target: Exclude<HeldTarget, { kind: "other" }>): string {
  switch (target.kind) {
    case "archive":
      return `archive:${JSON.stringify(target.ids)}`;
    case "later":
      return `later:${JSON.stringify([target.agentId, target.until])}`;
    case "end":
      return `end:${JSON.stringify([target.agentId, target.item])}`;
  }
}

export const isListTarget = (target: HeldTarget): boolean =>
  target.kind === "archive" || target.kind === "later" || target.kind === "end";

export const isActiveAction = (
  action: HeldAction,
): action is Extract<HeldAction, { phase: "holding" | "committing" | "settled" }> =>
  action.phase !== "undone";

function retainedAt(action: HeldAction): number | undefined {
  if (action.phase === "settled") {
    return action.settledAt;
  }
  if (action.phase === "undone") {
    return action.undoneAt;
  }
  return undefined;
}

/** Evicts expired or excess settled/undone entries while never dropping holding or committing actions. */
export function pruneHeldActions(
  actions: ReadonlyMap<string, HeldAction>,
  now: number,
  maxRetained = MAX_RETAINED_HELD,
  ttlMs = RETAINED_TTL_MS,
): ReadonlyMap<string, HeldAction> {
  const retained: Array<{ key: string; at: number }> = [];
  let dirty = false;
  const next = new Map<string, HeldAction>();
  for (const [key, action] of actions) {
    const at = retainedAt(action);
    if (at === undefined) {
      next.set(key, action);
      continue;
    }
    if (now - at > ttlMs) {
      dirty = true;
      continue;
    }
    next.set(key, action);
    retained.push({ key, at });
  }
  if (retained.length > maxRetained) {
    dirty = true;
    retained.sort((a, b) => a.at - b.at);
    const drop = retained.length - maxRetained;
    for (let i = 0; i < drop; i++) {
      const entry = retained[i];
      if (entry !== undefined) {
        next.delete(entry.key);
      }
    }
  }
  return dirty ? next : actions;
}

export function holdAction(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
  press: Press,
  now: number,
): ReadonlyMap<string, HeldAction> {
  if (actions.get(key)?.phase === "committing") {
    return actions;
  }
  const next = new Map(actions);
  next.set(key, { phase: "holding", key, target: press.target, press });
  return pruneHeldActions(next, now);
}

export type UndoResult = {
  readonly actions: ReadonlyMap<string, HeldAction>;
  readonly cancelled: boolean;
};

export function undoAction(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
  now: number,
): UndoResult {
  const existing = actions.get(key);
  if (existing?.phase !== "holding") {
    return { actions, cancelled: false };
  }
  const next = new Map(actions);
  next.set(key, { phase: "undone", key, target: existing.target, undoneAt: now });
  return { actions: pruneHeldActions(next, now), cancelled: true };
}

export function commitAction(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
  target: HeldTarget,
  answers: PendingAnswer | undefined,
  now: number,
): ReadonlyMap<string, HeldAction> {
  const existing = actions.get(key);
  const resolvedTarget = target.kind !== "other" ? target : (existing?.target ?? OTHER_TARGET);
  const resolvedAnswers =
    answers ?? (existing?.phase === "holding" ? existing.press.answers : undefined);
  const next = new Map(actions);
  next.set(key, {
    phase: "committing",
    key,
    target: resolvedTarget,
    ...(resolvedAnswers !== undefined && { answers: resolvedAnswers }),
    startedAt: now,
  });
  return pruneHeldActions(next, now);
}

export function settleAction(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
  now: number,
): ReadonlyMap<string, HeldAction> {
  const existing = actions.get(key);
  if (existing?.phase !== "committing") {
    return actions;
  }
  const next = new Map(actions);
  if (isListTarget(existing.target)) {
    next.delete(key);
  } else {
    next.set(key, {
      phase: "settled",
      key,
      target: existing.target,
      ...(existing.answers !== undefined && { answers: existing.answers }),
      settledAt: now,
    });
  }
  return pruneHeldActions(next, now);
}

export function failAction(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
): ReadonlyMap<string, HeldAction> {
  if (!actions.has(key)) {
    return actions;
  }
  const next = new Map(actions);
  next.delete(key);
  return next;
}

export function markActionSettled(
  actions: ReadonlyMap<string, HeldAction>,
  key: string,
  answers: PendingAnswer | undefined,
  now: number,
): ReadonlyMap<string, HeldAction> {
  const existing = actions.get(key);
  const target = existing?.target ?? OTHER_TARGET;
  const next = new Map(actions);
  next.set(key, {
    phase: "settled",
    key,
    target,
    ...(answers !== undefined && { answers }),
    settledAt: now,
  });
  return pruneHeldActions(next, now);
}
