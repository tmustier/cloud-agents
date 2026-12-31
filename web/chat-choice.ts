import type { Choice } from "./model-order.ts";
import type { Problem } from "./problem.ts";

export type ChoiceFailure = {
  readonly choice: Choice;
  readonly problem: Problem;
};

/**
 * Explicit choice-sync state machine:
 * - `synced`: matches live stream (or awaiting earlier echoes to settle)
 * - `queued`: user picked a new choice; waiting in the serial save queue
 * - `sending`: actively saving `sending` (while `saving` may already hold a newer queued pick)
 * - `failed`: the latest save failed and has not been superseded by a matching live echo
 */
export type ChatChoice =
  | {
      readonly phase: "synced";
      readonly live: Choice;
      readonly awaitingEcho: ReadonlyArray<Choice>;
    }
  | {
      readonly phase: "queued";
      readonly live: Choice;
      readonly awaitingEcho: ReadonlyArray<Choice>;
      readonly saving: Choice;
    }
  | {
      readonly phase: "sending";
      readonly live: Choice;
      readonly awaitingEcho: ReadonlyArray<Choice>;
      readonly saving: Choice;
      readonly sending: Choice;
    }
  | {
      readonly phase: "failed";
      readonly live: Choice;
      readonly awaitingEcho: ReadonlyArray<Choice>;
      readonly failed: ChoiceFailure;
    };

const sameChoice = (a: Choice, b: Choice) =>
  a.model === b.model && a.thinking === b.thinking && a.speed === b.speed;

export function initialChoice(live: Choice): ChatChoice {
  return { phase: "synced", live, awaitingEcho: [] };
}

export function showingChoice(state: ChatChoice): Choice {
  switch (state.phase) {
    case "queued":
    case "sending":
      return state.saving;
    case "synced":
    case "failed":
      return state.awaitingEcho.at(-1) ?? state.live;
  }
}

export const isSavingChoice = (state: ChatChoice): boolean =>
  state.phase === "queued" || state.phase === "sending";

export const failedChoice = (state: ChatChoice): ChoiceFailure | undefined =>
  state.phase === "failed" ? state.failed : undefined;

export function queueChoice(state: ChatChoice, next: Choice): ChatChoice {
  if (state.phase === "sending") {
    return { ...state, saving: next };
  }
  return {
    phase: "queued",
    live: state.live,
    awaitingEcho: state.awaitingEcho,
    saving: next,
  };
}

export function observedChoice(state: ChatChoice, live: Choice): ChatChoice {
  if (sameChoice(state.live, live)) {
    return state;
  }
  const sending = state.phase === "sending" ? state.sending : undefined;
  const echo = state.awaitingEcho.findIndex((choice) => sameChoice(choice, live));
  const awaitingEcho =
    echo >= 0
      ? state.awaitingEcho.slice(echo + 1)
      : state.awaitingEcho.filter((one) => one === sending);
  if (state.phase === "failed" && sameChoice(state.failed.choice, live)) {
    return { phase: "synced", live, awaitingEcho };
  }
  return { ...state, live, awaitingEcho };
}

export function sendingChoice(state: ChatChoice, sending: Choice): ChatChoice {
  const saving = state.phase === "queued" || state.phase === "sending" ? state.saving : sending;
  const alreadyExpected = sameChoice(state.awaitingEcho.at(-1) ?? state.live, sending);
  return {
    phase: "sending",
    live: state.live,
    awaitingEcho: alreadyExpected ? state.awaitingEcho : [...state.awaitingEcho, sending],
    saving,
    sending,
  };
}

export function answeredChoice(state: ChatChoice, choice: Choice, problem?: Problem): ChatChoice {
  const currentSaving =
    state.phase === "queued" || state.phase === "sending" ? state.saving : undefined;
  const last = currentSaving === choice;
  const awaitingEcho =
    problem === undefined ? state.awaitingEcho : state.awaitingEcho.filter((one) => one !== choice);
  if (!last && currentSaving !== undefined) {
    return {
      phase: "queued",
      live: state.live,
      awaitingEcho,
      saving: currentSaving,
    };
  }
  if (last && problem !== undefined && !sameChoice(awaitingEcho.at(-1) ?? state.live, choice)) {
    return {
      phase: "failed",
      live: state.live,
      awaitingEcho,
      failed: { choice, problem },
    };
  }
  return {
    phase: "synced",
    live: state.live,
    awaitingEcho,
  };
}
