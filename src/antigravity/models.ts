import type { Model, ThinkingLevelMap } from "@earendil-works/pi-ai";
import type { BridgeOption } from "./bridge-client";
import { apiPrices } from "./prices";
import { ANTIGRAVITY } from "./sign-in";

export type PlanModel = {
  id: string;
  name: string;
  contextWindow?: number;
  efforts?: Array<string>;
};

export type PlanModels = {
  models: Array<PlanModel>;
  efforts?: Array<string>;
  contextWindow?: number;
};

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
  { id, name, contextWindow, efforts: ownEfforts }: PlanModel,
  efforts: ReadonlyArray<string> | undefined,
  defaultWindow: number | undefined,
): Model<string> {
  return {
    id,
    name,
    api: "antigravity-cli",
    provider: ANTIGRAVITY,
    baseUrl: "",
    reasoning: true,
    thinkingLevelMap: levelsOf(ownEfforts ?? efforts),
    input: ["text", "image"],
    cost: apiPrices(id),
    contextWindow: contextWindow ?? defaultWindow ?? CONTEXT_TOKENS,
    maxTokens: 0,
  };
}

// `agy models` lists a model once for each effort, as `gemini-helium-low`; a session takes only `gemini-helium`.
function withoutEffort({ id, name }: PlanModel): PlanModel {
  const model = /^(.+)-(none|low|medium|high|xhigh|max)$/.exec(id);
  const named = /^(.+) \((none|low|medium|high|xhigh|max)\)$/i.exec(name);
  return model?.[1] !== undefined &&
    named?.[1] !== undefined &&
    model[2] === named[2]?.toLowerCase()
    ? { id: model[1], name: named[1] }
    : { id, name };
}

// How `agy models` prints its list isn't documented, so this takes the first column of each line that isn't a sentence.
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

export function offeredIn(
  options: ReadonlyArray<BridgeOption>,
  previous?: PlanModels,
): PlanModels | undefined {
  const optionOf = (id: string) => options.find((option) => option.id === id);
  const modelOption = optionOf("model");
  const thoughtOption = optionOf("thought_level");
  const prior = new Map((previous?.models ?? []).map((model) => [model.id, model]));
  const efforts = (thoughtOption?.values ?? []).map(({ value }) => value);
  const currentModel = modelOption?.current;
  const models = (modelOption?.values ?? []).map(({ value, name }): PlanModel => {
    const before = prior.get(value);
    const ownEfforts = currentModel === value && efforts.length > 0 ? efforts : before?.efforts;
    return {
      id: value,
      name,
      ...(before?.contextWindow !== undefined && { contextWindow: before.contextWindow }),
      ...(ownEfforts !== undefined && { efforts: ownEfforts }),
    };
  });
  if (models.length === 0) {
    return undefined;
  }
  const fallbackEfforts = efforts.length > 0 ? efforts : previous?.efforts;
  return {
    models,
    ...(fallbackEfforts !== undefined && { efforts: fallbackEfforts }),
    ...(previous?.contextWindow !== undefined && { contextWindow: previous.contextWindow }),
  };
}

export function withContextWindow(plan: PlanModels, modelId: string, size: number): PlanModels {
  if (!Number.isInteger(size) || size <= 0) {
    return plan;
  }
  if (modelId === DEFAULT_CHOICE) {
    return plan.contextWindow === size ? plan : { ...plan, contextWindow: size };
  }
  let found = false;
  const models = plan.models.map((model) => {
    if (model.id !== modelId) {
      return model;
    }
    found = true;
    return model.contextWindow === size ? model : { ...model, contextWindow: size };
  });
  const contextWindow = plan.contextWindow ?? size;
  if (!found && plan.contextWindow === contextWindow) {
    return plan;
  }
  return { ...plan, models, contextWindow };
}

/** The plan all agents share: its models are those the sign-in printed until a session has offered its own. */
export function sharedPlan(stored: PlanModels | undefined, printed: string): PlanModels {
  return stored !== undefined && stored.models.length > 0
    ? stored
    : { ...stored, models: printedModels(printed) };
}

export function planModels(
  { models, efforts, contextWindow }: PlanModels,
  chosen?: string,
): Array<Model<string>> {
  const known = [DEFAULT_MODEL, ...models.filter(({ id }) => id !== DEFAULT_CHOICE)];
  const isKnown = chosen === undefined || known.some(({ id }) => id === chosen);
  return [...known, ...(isKnown ? [] : [{ id: chosen, name: chosen }])].map((model) =>
    modelOf(model, efforts, contextWindow),
  );
}
