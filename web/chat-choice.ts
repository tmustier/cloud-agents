import type { Choice } from "./model-order.ts";
import type { Problem } from "./problem.ts";

export type ChatChoice = {
  live: Choice;
  awaitingEcho: ReadonlyArray<Choice>;
  saving?: Choice | undefined;
  sending?: Choice | undefined;
  failed?: { choice: Choice; problem: Problem } | undefined;
};

const sameChoice = (a: Choice, b: Choice) =>
  a.model === b.model && a.thinking === b.thinking && a.speed === b.speed;

export const showingChoice = (state: ChatChoice) =>
  state.saving ?? state.awaitingEcho.at(-1) ?? state.live;

export function observedChoice(state: ChatChoice, live: Choice): ChatChoice {
  if (sameChoice(state.live, live)) {
    return state;
  }
  const echo = state.awaitingEcho.findIndex((choice) => sameChoice(choice, live));
  const awaitingEcho =
    echo >= 0
      ? state.awaitingEcho.slice(echo + 1)
      : state.awaitingEcho.filter((one) => one === state.sending);
  const failed = state.failed;
  return {
    ...state,
    live,
    awaitingEcho,
    failed: failed !== undefined && sameChoice(failed.choice, live) ? undefined : failed,
  };
}

export function sendingChoice(state: ChatChoice, sending: Choice): ChatChoice {
  if (sameChoice(state.awaitingEcho.at(-1) ?? state.live, sending)) {
    return state;
  }
  return { ...state, sending, awaitingEcho: [...state.awaitingEcho, sending] };
}

export function answeredChoice(state: ChatChoice, choice: Choice, problem?: Problem): ChatChoice {
  const last = state.saving === choice;
  const awaitingEcho =
    problem === undefined ? state.awaitingEcho : state.awaitingEcho.filter((one) => one !== choice);
  return {
    ...state,
    sending: undefined,
    saving: last ? undefined : state.saving,
    awaitingEcho,
    failed:
      last && problem !== undefined && !sameChoice(awaitingEcho.at(-1) ?? state.live, choice)
        ? { choice, problem }
        : undefined,
  };
}
