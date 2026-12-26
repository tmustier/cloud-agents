import type { Model, ThinkingLevelMap } from "@earendil-works/pi-ai";
import type { BridgeOption } from "./bridge-client";
import { ANTIGRAVITY } from "./sign-in";

export type PlanModel = { id: string; name: string };

/** What a plan offers. `efforts` are the CLI's thinking levels, once a session of it told them. */
export type PlanModels = { models: Array<PlanModel>; efforts?: Array<string> };

/** Leaves the model to the CLI, which works before it is known what a plan has. */
export const DEFAULT_CHOICE = "default";

const DEFAULT_MODEL: PlanModel = { id: DEFAULT_CHOICE, name: "Antigravity's own choice" };

// agent-default (not a user rule): 2026-12-26 — how much of the conversation Pi keeps before it shortens its copy.
const CONTEXT_TOKENS = 1_000_000;

// `agy --help`: "Reasoning effort for the current CLI session (none|low|medium|high|xhigh|max)".
const EFFORTS = {
  off: "none",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
} as const;

function levelsOf(efforts: ReadonlyArray<string> | undefined): ThinkingLevelMap {
  const known = efforts?.map((effort) => effort.toLowerCase());
  return {
    minimal: null,
    ...Object.fromEntries(
      Object.entries(EFFORTS).map(([level, effort]) => [
        level,
        known === undefined || known.includes(effort) ? effort : null,
      ]),
    ),
  };
}

function modelOf(
  { id, name }: PlanModel,
  efforts: ReadonlyArray<string> | undefined,
): Model<string> {
  return {
    id,
    name,
    api: "antigravity-cli",
    provider: ANTIGRAVITY,
    baseUrl: "",
    reasoning: true,
    thinkingLevelMap: levelsOf(efforts),
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: CONTEXT_TOKENS,
    maxTokens: 0,
  };
}

/** `agy models` lists a model once for each effort, as `gemini-helium-low`; a session takes only `gemini-helium`. */
function withoutEffort({ id, name }: PlanModel): PlanModel {
  const model = /^(.+)-(none|low|medium|high|xhigh|max)$/.exec(id);
  const named = /^(.+) \((none|low|medium|high|xhigh|max)\)$/i.exec(name);
  return model?.[1] !== undefined &&
    named?.[1] !== undefined &&
    model[2] === named[2]?.toLowerCase()
    ? { id: model[1], name: named[1] }
    : { id, name };
}

/**
 * The models in what `agy models` printed. How it prints them is not documented, so this takes the first column of each
 * line that is not a sentence; `offeredIn` replaces it once a session told them.
 */
export function printedModels(printed: string): Array<PlanModel> {
  const models = printed.split("\n").flatMap((line) => {
    const [id = "", name = ""] = line
      .replace(/^[\s*•>✓-]+/, "")
      .trim()
      .split(/\t|\s{2,}/);
    const bare = id.replace(/\s*\((?:current|default|selected)\)$/i, "");
    return bare === "" || /[.:…]$/.test(bare) || /^(?:models?|name|id)$/i.test(bare)
      ? []
      : [withoutEffort({ id: bare, name: name || bare })];
  });
  return [...new Map(models.map((model) => [model.id, model])).values()];
}

/** What a session of the CLI offers. */
export function offeredIn(options: ReadonlyArray<BridgeOption>): PlanModels | undefined {
  const valuesOf = (id: string) => options.find((option) => option.id === id)?.values ?? [];
  const models = valuesOf("model").map(({ value, name }) => ({ id: value, name }));
  const efforts = valuesOf("thought_level").map(({ value }) => value);
  return models.length === 0 ? undefined : { models, ...(efforts.length > 0 && { efforts }) };
}

/** The models to choose from: the CLI's own choice, those of `plan`, and `chosen` even when it is not known to be one. */
export function planModels({ models, efforts }: PlanModels, chosen?: string): Array<Model<string>> {
  const known = [DEFAULT_MODEL, ...models.filter(({ id }) => id !== DEFAULT_CHOICE)];
  const isKnown = chosen === undefined || known.some(({ id }) => id === chosen);
  return [...known, ...(isKnown ? [] : [{ id: chosen, name: chosen }])].map((model) =>
    modelOf(model, efforts),
  );
}
