import type { Ask } from "./asks.ts";
import { shortened } from "./clip.ts";
import {
  alertReceipt,
  alreadyAlerted,
  MAX_JUDGED,
  questionOf,
  quietOutcome,
  retryTellAt,
  tellAt,
  withOpenQuestion,
} from "./outcome.ts";
import type {
  AlertReceipt,
  Asked,
  Ended,
  OpenQuestion,
  Outcome,
  Unjudged,
  Verdict,
} from "./outcome.ts";

export type AlertState =
  | { readonly kind: "none" }
  | { readonly kind: "scheduled"; readonly at: number; readonly tries: number }
  | { readonly kind: "sent" };

export type ActiveRun = {
  readonly text: string;
  readonly at: number;
  readonly owed: boolean;
  readonly byOwner: boolean;
  readonly source?: string;
  readonly alert?: AlertReceipt;
};

export type SettledOutcome = Ended & {
  readonly owed: boolean;
  readonly line?: string;
  readonly needsAnswer: boolean;
  readonly unsure?: boolean;
  readonly replies: ReadonlyArray<string>;
  /** What the owner may write next is still to be suggested, once the agents below this one are done. */
  readonly repliesHeld?: true;
  readonly quietSince?: number;
  /**
   * It only said how far work is that the agent goes on with by itself. What is unread stays as it was before, and this
   * becomes news if the work ends without another word.
   */
  readonly isMidway?: true;
};

export type CarriedOutcome = {
  readonly outcome: SettledOutcome;
  readonly alert: AlertState;
};

export type Carry = {
  readonly before?: CarriedOutcome;
  readonly unjudged?: Unjudged;
};

export type TurnPhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "running";
      readonly run: ActiveRun;
      readonly carry?: Carry;
      readonly selfArchive: boolean;
    }
  | {
      readonly kind: "judging";
      readonly run: ActiveRun;
      readonly ended: Ended;
      /** Its answer, when that is nothing to read. */
      readonly quiet?: string;
      /** Something will wake it by itself to go on with its work. */
      readonly goesOn?: true;
      readonly carry?: Carry;
      readonly selfArchive: boolean;
    }
  | {
      readonly kind: "settled";
      readonly outcome: SettledOutcome;
      readonly alert: AlertState;
      readonly selfArchivePending: boolean;
    }
  | {
      readonly kind: "failed";
      readonly outcome: SettledOutcome;
      readonly alert: AlertState;
      readonly retryRun: ActiveRun;
    };

export type TurnState = {
  readonly phase: TurnPhase;
  readonly openQuestion?: OpenQuestion;
};

export const INITIAL_TURN_STATE: TurnState = { phase: { kind: "idle" } };

export type TurnEffect =
  | { readonly kind: "startJudging"; readonly run: ActiveRun; readonly ended: Ended }
  | { readonly kind: "cancelJudging" };

export type TurnEvent =
  | {
      readonly kind: "runStarted";
      readonly text: string;
      readonly owed: boolean;
      readonly byOwner: boolean;
      readonly source?: string;
      readonly at: number;
    }
  | { readonly kind: "retryResumed"; readonly at: number }
  | {
      readonly kind: "directAlertSent";
      readonly runAt: number;
      readonly message: string;
      readonly openAsks: ReadonlyArray<Ask>;
    }
  | { readonly kind: "asksReplaced" }
  | { readonly kind: "asksSkipped"; readonly remainingAsks: ReadonlyArray<Ask> }
  | { readonly kind: "selfArchiveRequested" }
  | { readonly kind: "selfArchiveCancelled" }
  | { readonly kind: "selfArchiveCompleted" }
  | {
      readonly kind: "runEnded";
      readonly end: "answered" | "failed" | "aborted";
      readonly through: number;
      /** The answer, when that is nothing to read. */
      readonly quiet?: string;
      readonly goesOn?: boolean;
      readonly isChild: boolean;
      readonly now: number;
    }
  | {
      readonly kind: "verdictApplied";
      readonly runAt: number;
      readonly endedThrough: number;
      readonly verdict: Omit<Verdict, "title" | "isStillOpen" | "isMidway">;
      readonly isStillOpen?: boolean;
      readonly recoveredRun?: ActiveRun;
      readonly targetText: string;
      readonly priorAt: number;
      readonly quietSince?: number;
      readonly hadAsksAtEnd: boolean;
      readonly currentAsks: ReadonlyArray<Ask>;
      readonly isChild: boolean;
      readonly now: number;
    }
  | {
      readonly kind: "quietSettled";
      readonly runAt: number;
      readonly endedThrough: number;
      readonly answer: string;
      readonly refreshedLine?: string;
      /** It said how far its work is, and nothing else. */
      readonly isMidway?: boolean;
      readonly isStillOpen?: boolean;
      readonly currentAsks: ReadonlyArray<Ask>;
    }
  /** Nothing is left that would wake it to go on. */
  | { readonly kind: "waitEnded" }
  | {
      readonly kind: "alertDelivered";
      readonly through: number;
      readonly scheduledAt: number;
      readonly delivered: boolean;
      readonly now: number;
    }
  | { readonly kind: "repliesHeld"; readonly through: number }
  | {
      readonly kind: "repliesSuggested";
      readonly through: number;
      readonly replies: ReadonlyArray<string>;
      readonly hasAsks: boolean;
    };

export type TurnTransition = {
  readonly state: TurnState;
  readonly effects: ReadonlyArray<TurnEffect>;
};

const NO_EFFECTS: ReadonlyArray<TurnEffect> = [];
const CANCEL_JUDGING: ReadonlyArray<TurnEffect> = [{ kind: "cancelJudging" }];

function withQuestion(phase: TurnPhase, openQuestion: OpenQuestion | undefined): TurnState {
  return openQuestion === undefined ? { phase } : { phase, openQuestion };
}

function asksOwnerOf(outcome: SettledOutcome, asks: ReadonlyArray<Ask>): boolean {
  return (outcome.needsAnswer && (outcome.unsure !== true || outcome.owed)) || asks.length > 0;
}

function overlayOpenQuestion(
  outcome: SettledOutcome,
  open: OpenQuestion | undefined,
): SettledOutcome {
  const merged = withOpenQuestion({ ...outcome, replies: [...outcome.replies] }, open);
  return {
    at: merged.at,
    through: merged.through,
    owed: merged.owed,
    needsAnswer: merged.needsAnswer,
    replies: merged.replies,
    ...(merged.line !== undefined && { line: merged.line }),
    ...(merged.unsure !== undefined && { unsure: merged.unsure }),
    ...(merged.quietSince !== undefined && { quietSince: merged.quietSince }),
  };
}

function outcomeOfQuiet(
  ended: Ended,
  before: SettledOutcome | undefined,
  answer: string,
): SettledOutcome {
  const quiet = quietOutcome(
    ended,
    before === undefined ? undefined : { ...before, replies: [...before.replies] },
    answer,
  );
  return {
    at: quiet.at,
    through: quiet.through,
    owed: before?.owed === true,
    needsAnswer: quiet.needsAnswer,
    replies: quiet.replies,
    ...(before?.repliesHeld === true && { repliesHeld: true }),
    ...(before?.isMidway === true && { isMidway: true }),
    ...(quiet.unsure !== undefined && { unsure: quiet.unsure }),
    ...(quiet.quietSince !== undefined && { quietSince: quiet.quietSince }),
    ...(quiet.line !== undefined && { line: quiet.line }),
  };
}

/** What was said midway, now that nothing more follows by itself: news, whether or not it was read on the way. */
function nowDue(outcome: SettledOutcome): SettledOutcome {
  const { isMidway: _midway, quietSince: _quietSince, unsure, ...rest } = outcome;
  return {
    ...rest,
    needsAnswer: rest.needsAnswer && unsure !== true,
    owed: true,
    ...(rest.replies.length === 0 && { repliesHeld: true }),
  };
}

function carryFor(phase: TurnPhase, byOwner: boolean): Carry | undefined {
  if (byOwner) {
    return undefined;
  }
  switch (phase.kind) {
    case "idle":
      return undefined;
    case "running":
      return phase.carry;
    case "judging": {
      if (phase.quiet !== undefined) {
        return phase.carry ?? {};
      }
      const unjudged: Unjudged = {
        asked: phase.run.text,
        ...(phase.run.source !== undefined && { source: phase.run.source }),
        at: phase.run.at,
        owed: phase.run.owed,
        byOwner: phase.run.byOwner,
        ended: phase.ended,
        ...(phase.run.alert !== undefined && { alert: phase.run.alert }),
      };
      return {
        ...(phase.carry?.before !== undefined && { before: phase.carry.before }),
        unjudged,
      };
    }
    case "settled":
    case "failed":
      return { before: { outcome: phase.outcome, alert: phase.alert } };
  }
}

export function transitionTurn(state: TurnState, event: TurnEvent): TurnTransition {
  const { phase } = state;
  switch (event.kind) {
    case "runStarted": {
      const inheritedOwed =
        (phase.kind === "running" || phase.kind === "judging") && phase.run.owed;
      const inheritedByOwner = phase.kind === "running" && phase.run.byOwner;
      const run: ActiveRun = {
        text: shortened(event.text, MAX_JUDGED),
        at: event.at,
        owed: event.owed || inheritedOwed,
        byOwner: event.byOwner || inheritedByOwner,
        ...(event.source !== undefined && { source: event.source }),
      };
      const carry = carryFor(phase, event.byOwner);
      const nextPhase: TurnPhase = {
        kind: "running",
        run,
        ...(carry !== undefined && { carry }),
        selfArchive: false,
      };
      const openQuestion = event.byOwner ? undefined : state.openQuestion;
      return {
        state: withQuestion(nextPhase, openQuestion),
        effects: phase.kind === "judging" ? CANCEL_JUDGING : NO_EFFECTS,
      };
    }

    case "retryResumed": {
      if (phase.kind === "idle" || phase.kind === "settled") {
        return { state, effects: NO_EFFECTS };
      }
      const sourceRun = phase.kind === "failed" ? phase.retryRun : phase.run;
      const carry = phase.kind === "failed" ? undefined : phase.carry;
      const nextPhase: TurnPhase = {
        kind: "running",
        run: { ...sourceRun, at: event.at },
        ...(carry !== undefined && { carry }),
        selfArchive: false,
      };
      return {
        state: withQuestion(nextPhase, state.openQuestion),
        effects: phase.kind === "judging" ? CANCEL_JUDGING : NO_EFFECTS,
      };
    }

    case "directAlertSent": {
      if ((phase.kind !== "running" && phase.kind !== "judging") || phase.run.at !== event.runAt) {
        return { state, effects: NO_EFFECTS };
      }
      const alert = alertReceipt(event.message, event.openAsks, phase.run.alert);
      const nextPhase: TurnPhase = { ...phase, run: { ...phase.run, alert } };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }

    case "asksReplaced":
      return { state: { phase }, effects: NO_EFFECTS };

    case "asksSkipped": {
      if (phase.kind !== "settled" || !phase.outcome.needsAnswer) {
        return { state, effects: NO_EFFECTS };
      }
      if (event.remainingAsks.length === 0) {
        const nextPhase: TurnPhase = {
          kind: "settled",
          outcome: { ...phase.outcome, needsAnswer: false, replies: [] },
          alert: phase.alert.kind === "scheduled" ? { kind: "none" } : phase.alert,
          selfArchivePending: phase.selfArchivePending,
        };
        return { state: { phase: nextPhase }, effects: NO_EFFECTS };
      }
      const nextPhase: TurnPhase = {
        ...phase,
        outcome: { ...phase.outcome, ...questionOf(event.remainingAsks) },
      };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }

    case "selfArchiveRequested": {
      if (phase.kind !== "running" && phase.kind !== "judging") {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: withQuestion({ ...phase, selfArchive: true }, state.openQuestion),
        effects: NO_EFFECTS,
      };
    }

    case "selfArchiveCancelled": {
      if (phase.kind === "running" || phase.kind === "judging") {
        return {
          state: withQuestion({ ...phase, selfArchive: false }, state.openQuestion),
          effects: NO_EFFECTS,
        };
      }
      if (phase.kind === "settled" && phase.selfArchivePending) {
        return {
          state: withQuestion({ ...phase, selfArchivePending: false }, state.openQuestion),
          effects: NO_EFFECTS,
        };
      }
      return { state, effects: NO_EFFECTS };
    }

    case "selfArchiveCompleted": {
      if (phase.kind !== "settled" || !phase.selfArchivePending) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: withQuestion({ ...phase, selfArchivePending: false }, state.openQuestion),
        effects: NO_EFFECTS,
      };
    }

    case "runEnded": {
      if (phase.kind !== "running" && phase.kind !== "judging") {
        return { state, effects: NO_EFFECTS };
      }
      const ended: Ended =
        phase.kind === "judging" && phase.ended.through === event.through
          ? phase.ended
          : { at: event.now, through: event.through };
      if (event.end === "answered") {
        const nextPhase: TurnPhase = {
          kind: "judging",
          run: phase.run,
          ended,
          ...(event.quiet !== undefined && { quiet: event.quiet }),
          ...(event.goesOn === true && { goesOn: true }),
          ...(phase.carry !== undefined && { carry: phase.carry }),
          selfArchive: phase.selfArchive,
        };
        return {
          state: withQuestion(nextPhase, state.openQuestion),
          effects: [{ kind: "startJudging", run: phase.run, ended }],
        };
      }
      if (event.end === "aborted") {
        return {
          state: INITIAL_TURN_STATE,
          effects: phase.kind === "judging" ? CANCEL_JUDGING : NO_EFFECTS,
        };
      }
      const outcome: SettledOutcome = {
        ...ended,
        owed: phase.run.owed,
        needsAnswer: false,
        replies: [],
      };
      const due = tellAt(
        {
          ...outcome,
          failed: true,
          isChild: event.isChild,
          byOwner: phase.run.byOwner,
        },
        event.now,
      );
      const alert: AlertState =
        due === undefined ? { kind: "none" } : { kind: "scheduled", at: due, tries: 0 };
      const nextPhase: TurnPhase = {
        kind: "failed",
        outcome,
        alert,
        retryRun: phase.run,
      };
      return {
        state: withQuestion(nextPhase, state.openQuestion),
        effects: phase.kind === "judging" ? CANCEL_JUDGING : NO_EFFECTS,
      };
    }

    case "verdictApplied": {
      if (
        phase.kind !== "judging" ||
        phase.run.at !== event.runAt ||
        phase.ended.through !== event.endedThrough
      ) {
        return { state, effects: NO_EFFECTS };
      }
      const asks = event.currentAsks;
      const final: Omit<Verdict, "title" | "isStillOpen" | "isMidway"> =
        asks.length > 0
          ? {
              ...event.verdict,
              ...questionOf(asks),
              needsAnswer: asks.some(({ at }) => at >= event.priorAt) || event.verdict.needsAnswer,
            }
          : event.hadAsksAtEnd
            ? { needsAnswer: false, replies: [] }
            : event.verdict;
      const isAsking = final.needsAnswer && final.unsure !== true;
      const nextOpenQuestion: OpenQuestion | undefined =
        event.hadAsksAtEnd || asks.length > 0
          ? undefined
          : isAsking
            ? { ...(final.line !== undefined && { line: final.line }), replies: [...final.replies] }
            : event.isStillOpen === false
              ? undefined
              : state.openQuestion;

      const targetRun = event.recoveredRun ?? phase.run;
      const baseOutcome: SettledOutcome = {
        ...phase.ended,
        owed: targetRun.owed,
        needsAnswer: final.needsAnswer,
        replies: [...final.replies],
        ...(final.line !== undefined && { line: final.line }),
        ...(final.unsure !== undefined && { unsure: final.unsure }),
        ...(event.quietSince !== undefined && { quietSince: event.quietSince }),
      };

      const told = alreadyAlerted(targetRun.alert, event.targetText, asks);
      const due = told
        ? undefined
        : tellAt(
            {
              ...baseOutcome,
              failed: false,
              isChild: event.isChild,
              byOwner: targetRun.byOwner,
            },
            event.now,
          );
      const alert: AlertState = told
        ? { kind: "sent" }
        : due === undefined
          ? { kind: "none" }
          : { kind: "scheduled", at: due, tries: 0 };

      const priorOpen = event.hadAsksAtEnd ? undefined : state.openQuestion;
      const overlay =
        asks.length > 0 ? questionOf(asks) : event.isStillOpen === false ? undefined : priorOpen;
      const overlaid = overlayOpenQuestion(baseOutcome, overlay);
      const outcome: SettledOutcome = overlaid.owed ? overlaid : { ...overlaid, replies: [] };
      const nextPhase: TurnPhase = {
        kind: "settled",
        outcome,
        alert,
        selfArchivePending: phase.selfArchive && !asksOwnerOf(outcome, asks),
      };
      return { state: withQuestion(nextPhase, nextOpenQuestion), effects: NO_EFFECTS };
    }

    case "quietSettled": {
      if (
        phase.kind !== "judging" ||
        phase.run.at !== event.runAt ||
        phase.ended.through !== event.endedThrough
      ) {
        return { state, effects: NO_EFFECTS };
      }
      const before = phase.carry?.before;
      const isClosed = event.isStillOpen === false && event.currentAsks.length === 0;
      const settled: SettledOutcome = {
        ...outcomeOfQuiet(phase.ended, before?.outcome, event.answer),
        ...(event.refreshedLine !== undefined && { line: event.refreshedLine }),
        ...(isClosed && { needsAnswer: false, replies: [] }),
        ...(event.isMidway === true && { isMidway: true }),
      };
      const outcome =
        settled.isMidway === true && phase.goesOn !== true
          ? { ...nowDue(settled), at: phase.ended.at }
          : settled;
      const alert: AlertState = isClosed ? { kind: "none" } : (before?.alert ?? { kind: "none" });
      const nextPhase: TurnPhase = {
        kind: "settled",
        outcome,
        alert,
        selfArchivePending:
          phase.selfArchive &&
          alert.kind !== "scheduled" &&
          !asksOwnerOf(outcome, event.currentAsks),
      };
      return {
        state: withQuestion(nextPhase, isClosed ? undefined : state.openQuestion),
        effects: NO_EFFECTS,
      };
    }

    case "waitEnded": {
      if (phase.kind !== "settled" || phase.outcome.isMidway !== true) {
        return { state, effects: NO_EFFECTS };
      }
      const nextPhase: TurnPhase = { ...phase, outcome: nowDue(phase.outcome) };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }

    case "alertDelivered": {
      if (
        (phase.kind !== "settled" && phase.kind !== "failed") ||
        phase.outcome.through !== event.through ||
        phase.alert.kind !== "scheduled" ||
        phase.alert.at !== event.scheduledAt
      ) {
        return { state, effects: NO_EFFECTS };
      }
      const alert: AlertState = event.delivered
        ? { kind: "sent" }
        : {
            kind: "scheduled",
            at: retryTellAt(phase.alert.tries, event.now),
            tries: phase.alert.tries + 1,
          };
      const nextPhase: TurnPhase = { ...phase, alert };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }

    case "repliesHeld": {
      if (
        phase.kind !== "settled" ||
        phase.outcome.through !== event.through ||
        !phase.outcome.owed ||
        phase.outcome.replies.length > 0 ||
        phase.outcome.repliesHeld === true
      ) {
        return { state, effects: NO_EFFECTS };
      }
      const nextPhase: TurnPhase = { ...phase, outcome: { ...phase.outcome, repliesHeld: true } };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }

    case "repliesSuggested": {
      if (
        phase.kind !== "settled" ||
        phase.outcome.through !== event.through ||
        !phase.outcome.owed ||
        phase.outcome.replies.length > 0 ||
        event.hasAsks ||
        (event.replies.length === 0 && phase.outcome.repliesHeld !== true)
      ) {
        return { state, effects: NO_EFFECTS };
      }
      const { repliesHeld: _, ...outcome } = phase.outcome;
      const nextPhase: TurnPhase = {
        ...phase,
        outcome: { ...outcome, replies: [...event.replies] },
      };
      return { state: withQuestion(nextPhase, state.openQuestion), effects: NO_EFFECTS };
    }
  }
}

export function activeRunOf(state: TurnState): ActiveRun | undefined {
  return state.phase.kind === "running" || state.phase.kind === "judging"
    ? state.phase.run
    : undefined;
}

export function settledOutcomeOf(state: TurnState): SettledOutcome | undefined {
  return state.phase.kind === "settled" || state.phase.kind === "failed"
    ? state.phase.outcome
    : undefined;
}

export function scheduledAlertOf(
  state: TurnState,
): { readonly outcome: SettledOutcome; readonly at: number; readonly tries: number } | undefined {
  if (
    (state.phase.kind === "settled" || state.phase.kind === "failed") &&
    state.phase.alert.kind === "scheduled"
  ) {
    return {
      outcome: state.phase.outcome,
      at: state.phase.alert.at,
      tries: state.phase.alert.tries,
    };
  }
  return undefined;
}

export type ReportProjection = {
  readonly ended?: Ended;
  readonly owed?: boolean;
  readonly outcome?: SettledOutcome;
};

export function reportProjectionOf(state: TurnState): ReportProjection {
  switch (state.phase.kind) {
    case "idle":
    case "running":
      return {};
    case "judging": {
      const { ended, run, quiet, carry, goesOn } = state.phase;
      const isUnjudged = quiet === undefined || carry?.unjudged !== undefined;
      const isOver = goesOn !== true && carry?.before?.outcome.isMidway === true;
      if (isOver || (goesOn === true && isUnjudged)) {
        return {};
      }
      if (quiet === undefined) {
        return { ended, owed: run.owed };
      }
      const unjudged = carry?.unjudged;
      const outcome: SettledOutcome =
        unjudged === undefined
          ? outcomeOfQuiet(ended, carry?.before?.outcome, quiet)
          : {
              ...ended,
              owed: unjudged.owed,
              needsAnswer: false,
              replies: [],
              quietSince: unjudged.ended.through,
            };
      return { ended, owed: outcome.owed, outcome };
    }
    case "settled":
    case "failed":
      return {
        ended: state.phase.outcome,
        owed: state.phase.outcome.owed,
        outcome: state.phase.outcome,
      };
  }
}

export function needsSelfArchive(state: TurnState): boolean {
  return state.phase.kind === "settled" && state.phase.selfArchivePending;
}

const TURN_KEY = "turn";
const LEGACY_KEYS = ["asked", "failedAsked", "outcome", "question", "archiveOnceDone"] as const;

type TurnKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

function splitLegacyOutcome(legacy: Outcome): CarriedOutcome {
  const { tellAt: scheduledAt, tellTries = 0, ...outcome } = legacy;
  return {
    outcome,
    alert:
      scheduledAt === undefined
        ? { kind: "none" }
        : { kind: "scheduled", at: scheduledAt, tries: tellTries },
  };
}

function legacyRun(asked: Asked): ActiveRun {
  return {
    text: asked.text,
    at: asked.at,
    owed: asked.owed,
    byOwner: asked.byOwner === true,
    ...(asked.source !== undefined && { source: asked.source }),
    ...(asked.alert !== undefined && { alert: asked.alert }),
  };
}

function legacyCarry(asked: Asked): Carry | undefined {
  const before = asked.before === undefined ? undefined : splitLegacyOutcome(asked.before);
  if (before === undefined && asked.unjudged === undefined) {
    return undefined;
  }
  return {
    ...(before !== undefined && { before }),
    ...(asked.unjudged !== undefined && { unjudged: asked.unjudged }),
  };
}

/** Reads the single `turn` KV entry, lazily migrating any legacy 5-key Durable Object state. */
export function readTurnState(kv: Pick<SyncKvStorage, "get">): TurnState {
  const stored = kv.get<TurnState>(TURN_KEY);
  if (stored !== undefined) {
    return stored;
  }
  const asked = kv.get<Asked>("asked");
  const outcome = kv.get<Outcome>("outcome");
  const failedAsked = kv.get<Asked>("failedAsked");
  const openQuestion = kv.get<OpenQuestion>("question");
  const selfArchive = kv.get<boolean>("archiveOnceDone") === true;

  if (asked !== undefined) {
    const run = legacyRun(asked);
    const carry = legacyCarry(asked);
    const phase: TurnPhase =
      asked.ended !== undefined
        ? {
            kind: "judging",
            run,
            ended: asked.ended,
            ...(carry !== undefined && { carry }),
            selfArchive,
          }
        : {
            kind: "running",
            run,
            ...(carry !== undefined && { carry }),
            selfArchive,
          };
    return withQuestion(phase, openQuestion);
  }
  if (outcome !== undefined) {
    const carried = splitLegacyOutcome(outcome);
    if (
      !selfArchive &&
      failedAsked !== undefined &&
      outcome.line === undefined &&
      !outcome.needsAnswer &&
      outcome.replies.length === 0
    ) {
      return withQuestion(
        {
          kind: "failed",
          outcome: carried.outcome,
          alert: carried.alert,
          retryRun: legacyRun(failedAsked),
        },
        openQuestion,
      );
    }
    return withQuestion(
      {
        kind: "settled",
        outcome: carried.outcome,
        alert: carried.alert,
        selfArchivePending: selfArchive,
      },
      openQuestion,
    );
  }
  return withQuestion({ kind: "idle" }, openQuestion);
}

/** Persists `turn` and removes any legacy keys. Call inside `transactionSync` when paired with other writes. */
export function writeTurnState(kv: TurnKv, state: TurnState): void {
  kv.put(TURN_KEY, state);
  for (const key of LEGACY_KEYS) {
    if (kv.get(key) !== undefined) {
      kv.delete(key);
    }
  }
}
