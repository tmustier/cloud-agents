import type { ModelOption } from "../src/protocol.ts";
import type { Models } from "./api.ts";
import { fittingLevel, fittingSpeed } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";

const LAST = "last-choice";
/** The same for one provider, for coming back to it. */
const lastOf = (provider: string) => `${LAST}/${provider}`;

/** What `words` name among `models`, or what is nearest to it, and `usual` when they name none. */
function choiceIn(models: ReadonlyArray<ModelOption>, words: string | null, usual: Choice): Choice {
  const [model, thinking, speed] = (words ?? "").split(" ");
  const known =
    models.find((one) => one.id === model) ??
    models.find((one) => one.id === usual.model) ??
    models[0];
  return {
    model: known?.id ?? usual.model,
    speed: fittingSpeed(known, speed),
    thinking: fittingLevel(known, thinking === undefined ? usual.thinking : thinking),
  };
}

/** What was picked on this device last, for a new agent or in a chat, while it is still offered. */
export const lastChoice = ({ default: usual, models }: Models): Choice =>
  choiceIn(models, localStorage.getItem(LAST), { speed: "standard", ...usual });

/** What was picked last among the models of `provider`, or what is nearest to `usual`. */
export const choiceOf = ({ models }: Models, provider: string, usual: Choice): Choice =>
  choiceIn(
    models.filter((one) => one.provider === provider),
    localStorage.getItem(lastOf(provider)),
    usual,
  );

/** Has the next new agent start with `next`, but not with Persistent, which is for one conversation. */
export function rememberChoice(all: Models, next: Choice): void {
  const thinking = next.thinking === "persistent" ? lastChoice(all).thinking : next.thinking;
  const words = `${next.model} ${thinking} ${next.speed}`;
  localStorage.setItem(LAST, words);
  const provider = all.models.find((one) => one.id === next.model)?.provider;
  if (provider !== undefined) {
    localStorage.setItem(lastOf(provider), words);
  }
}
