import type { ModelOption } from "../src/protocol.ts";
import type { Models } from "./api.ts";
import { fittingLevel, fittingSpeed } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";

/** What was picked on this device, one to a line, the last first. */
const LAST = "last-choice";
// agent-default (not a user rule): 2026-12-28 — how many models picked before stay one press away.
const KEPT = 5;

const wordsOf = ({ model, thinking, speed }: Choice) => `${model} ${thinking} ${speed}`;

/** What was picked on this device for a new agent or in a chat and is still offered, the last first. */
export function recentChoices(models: ReadonlyArray<ModelOption>): Array<Choice> {
  return (localStorage.getItem(LAST) ?? "").split("\n").flatMap((line) => {
    const [id, thinking, speed] = line.split(" ");
    const model = models.find((one) => one.id === id);
    return model === undefined || thinking === undefined
      ? []
      : {
          model: model.id,
          thinking: fittingLevel(model, thinking),
          speed: fittingSpeed(model, speed),
        };
  });
}

/** What a new agent starts with: what was picked last, or the usual while that is offered. */
export function lastChoice({ default: usual, models }: Models): Choice {
  const [last] = recentChoices(models);
  if (last !== undefined) {
    return last;
  }
  const known = models.find((one) => one.id === usual.model) ?? models[0];
  return {
    model: known?.id ?? usual.model,
    thinking: fittingLevel(known, usual.thinking),
    speed: "standard",
  };
}

/** Has the next new agent start with `next`, but not with Persistent, which is for one conversation. */
export function rememberChoice(all: Models, next: Choice): void {
  const thinking = next.thinking === "persistent" ? lastChoice(all).thinking : next.thinking;
  const others = recentChoices(all.models).filter(({ model }) => model !== next.model);
  localStorage.setItem(
    LAST,
    [{ ...next, thinking }, ...others].slice(0, KEPT).map(wordsOf).join("\n"),
  );
}
