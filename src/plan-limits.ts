import type { Api, Provider, ProviderResponse } from "@earendil-works/pi-ai";
import { isJsonObject } from "./parse.ts";

export type LimitWindow = {
  hours: number;
  /** The only models it counts, such as "Fable", when it isn't for all of the plan's. */
  models?: string;
  /** How much of it is used, 0 to 1. */
  used: number;
  resetsAt: number;
  /** The same in dollars, for a plan that counts in them. */
  dollars?: { used: number; of: number };
};

/** How much of a subscription was used when its provider last said. */
export type PlanLimits = {
  at: number;
  windows: Array<LimitWindow>;
  /** Which of its plans it is, such as "Pro". */
  plan?: string;
};

/** Known windows of a provider reading, with overages counting as a spent allowance. */
export function planReading(reading: PlanLimits): PlanLimits | undefined {
  const windows = reading.windows.flatMap(({ hours, used, resetsAt, dollars, models }) => {
    if (
      !(hours > 0) ||
      !Number.isFinite(hours) ||
      !Number.isFinite(used) ||
      Number.isNaN(new Date(resetsAt).getTime())
    ) {
      return [];
    }
    const window = {
      hours,
      used: Math.max(0, Math.min(1, used)),
      resetsAt,
      ...(models !== undefined && { models }),
    };
    if (dollars === undefined) {
      return [window];
    }
    const { of } = dollars;
    return [{ ...window, dollars: { of, used: Math.max(0, Math.min(of, dollars.used)) } }];
  });
  return windows.length === 0 ? undefined : { ...reading, windows };
}

/** `GET /limits`: every subscription's by its provider. Beside them the Claude subscription's, as pages from before `plans` read it. */
export type Limits = PlanLimits & {
  plans: { [provider: string]: PlanLimits };
  /** The providers that didn't say when last asked. A Worker from before 30 December 2026 leaves it out. */
  unread?: ReadonlyArray<string>;
};

const CLAUDE_WINDOWS = [
  { name: "5h", hours: 5 },
  { name: "7d", hours: 7 * 24 },
];

/** Providers whose key belongs to a subscription. */
const PLANS_BY_KEY = new Set([
  "opencode-go",
  "kimi-coding",
  "qwen-token-plan",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual",
  "qwen-token-plan-individual-cn",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "zai",
  "zai-coding-cn",
]);

/** Whether signing in to `provider` with a sign-in or key of `type` can be to a subscription, which has limits. */
export const mayHavePlan = (provider: string, type: "oauth" | "api_key"): boolean =>
  type === "oauth" || PLANS_BY_KEY.has(provider);

type Headers = { [name: string]: string };

const numberIn = (headers: Headers, name: string): number | undefined => {
  const text = headers[name]?.trim();
  const value = text === "" ? undefined : Number(text);
  return Number.isFinite(value) ? value : undefined;
};

/**
 * Anthropic's answers to a subscription's sign-in carry these headers, which it does not document: one set for each
 * window the subscription has. An API key's have none. Utilization is a share from 0 to 1, and a reset is in seconds since 1970.
 */
function claudeWindows(headers: Headers): Array<LimitWindow> {
  return CLAUDE_WINDOWS.flatMap(({ name, hours }) => {
    const used = numberIn(headers, `anthropic-ratelimit-unified-${name}-utilization`);
    const reset = numberIn(headers, `anthropic-ratelimit-unified-${name}-reset`);
    return used === undefined || reset === undefined
      ? []
      : [{ hours, used, resetsAt: reset * 1000 }];
  });
}

/** ChatGPT's answers to Codex say the same of up to two windows, in percent and minutes; a plan may have only one. */
function chatGptWindows(headers: Headers, now: number): Array<LimitWindow> {
  return ["primary", "secondary"].flatMap((name) => {
    const percent = numberIn(headers, `x-codex-${name}-used-percent`);
    const minutes = numberIn(headers, `x-codex-${name}-window-minutes`);
    const reset = numberIn(headers, `x-codex-${name}-reset-at`);
    const after = numberIn(headers, `x-codex-${name}-reset-after-seconds`);
    const resetsAt =
      reset === undefined ? (after === undefined ? undefined : now + after * 1000) : reset * 1000;
    return percent === undefined || !minutes || resetsAt === undefined
      ? []
      : [{ hours: minutes / 60, used: percent / 100, resetsAt }];
  });
}

/** What the headers of an answer say of the subscription that `provider` signs in to. */
export function limitsIn(provider: string, headers: Headers, now: number): PlanLimits | undefined {
  const windows =
    provider === "anthropic"
      ? claudeWindows(headers)
      : provider === "openai-codex"
        ? chatGptWindows(headers, now)
        : [];
  return planReading({ at: now, windows });
}

const AGY_WINDOWS = new Map([
  ["gemini-5h", 5],
  ["gemini-weekly", 7 * 24],
]);

/** What `agy usage --json` printed of the Gemini models. It names no reset for a window nothing was used of. */
export function agyLimits(printed: string, now: number): PlanLimits | undefined {
  let value: unknown;
  try {
    value = JSON.parse(printed);
  } catch {
    return undefined;
  }
  const command = isJsonObject(value) ? value["command"] : undefined;
  const data = isJsonObject(command) ? command["data"] : undefined;
  const groups = isJsonObject(data) && Array.isArray(data["groups"]) ? data["groups"] : [];
  const windows = groups
    .flatMap((group) =>
      isJsonObject(group) && Array.isArray(group["buckets"]) ? group["buckets"] : [],
    )
    .flatMap((bucket) => {
      if (!isJsonObject(bucket)) {
        return [];
      }
      const { id, remaining_fraction: left, reset_time: time } = bucket;
      const hours = typeof id === "string" ? AGY_WINDOWS.get(id) : undefined;
      if (hours === undefined || typeof left !== "number") {
        return [];
      }
      const reset = typeof time === "string" ? Date.parse(time) : Number.NaN;
      return [
        { hours, used: 1 - left, resetsAt: Number.isNaN(reset) ? now + hours * 3_600_000 : reset },
      ];
    })
    .toSorted((a, b) => a.hours - b.hours);
  return planReading({ at: now, windows });
}

export const ofSomeModels = ({ models }: LimitWindow): boolean => models !== undefined;
export const ofAllModels = ({ models }: LimitWindow): boolean => models === undefined;

/** `heard`, with the limits of single models as `asked` has them: a provider says those only when asked, not with its answers to agents. */
export const withModelLimits = (heard: PlanLimits, asked: PlanLimits): PlanLimits => ({
  ...heard,
  windows: [...heard.windows.filter(ofAllModels), ...asked.windows.filter(ofSomeModels)],
});

/** Whether `window` counts what `model` uses, such as `anthropic/claude-fable-5-2`. */
export function countsModel({ models }: LimitWindow, model: string): boolean {
  const words = new Set(wordsOf(model));
  return models === undefined || wordsOf(models).every((word) => words.has(word));
}

const wordsOf = (name: string): Array<string> => name.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** `limits` without the windows that have ended since, of which only the next answer can tell. */
export function limitsLeft(limits: PlanLimits | undefined, now: number): PlanLimits | undefined {
  return limits === undefined
    ? undefined
    : planReading({ ...limits, windows: limits.windows.filter(({ resetsAt }) => resetsAt > now) });
}

/** What is left of each subscription, in a line for an agent. */
export function plansLine(plans: Limits["plans"]): string {
  const said = Object.entries(plans).map(([provider, { at, windows }]) => {
    const parts = windows.map(
      ({ hours, used, resetsAt, dollars, models }) =>
        `${dollars === undefined ? "" : `$${(dollars.of - dollars.used).toFixed(2)} of $${dollars.of}, `}${Math.round((1 - used) * 100)}% of ${hours} h${models === undefined ? "" : ` for ${models}`} until ${new Date(resetsAt).toISOString().slice(0, 16)}Z`,
    );
    return `${provider} ${parts.join(", ")} (as of ${new Date(at).toISOString().slice(0, 16)}Z)`;
  });
  return said.length === 0 ? "" : `Left of your owner's subscriptions: ${said.join("; ")}`;
}

/** `provider`, telling what the headers of its answers say, refusals among them. */
export function providerWithHeaders<TApi extends Api>(
  provider: Provider<TApi>,
  tell: (response: ProviderResponse) => void,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        onResponse: async (response, of) => {
          tell(response);
          await options?.onResponse?.(response, of);
        },
      }),
  };
}
