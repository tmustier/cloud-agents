import type { Api, Provider, ProviderResponse } from "@earendil-works/pi-ai";
import { isJsonObject } from "./parse.ts";

export type LimitWindow = {
  hours: number;
  models?: string;
  /** These models have a limit of their own, so the plan's other windows don't count them. */
  isApart?: true;
  used: number;
  resetsAt: number;
  dollars?: { used: number; of: number };
};

export type PlanLimits = {
  at: number;
  windows: Array<LimitWindow>;
  plan?: string;
};

export function planReading(reading: PlanLimits): PlanLimits | undefined {
  const windows = reading.windows.flatMap(({ hours, used, resetsAt, dollars, models, isApart }) => {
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
      ...(isApart === true && { isApart }),
    };
    if (dollars === undefined) {
      return [window];
    }
    const { of } = dollars;
    return [{ ...window, dollars: { of, used: Math.max(0, Math.min(of, dollars.used)) } }];
  });
  return windows.length === 0 ? undefined : { ...reading, windows };
}

export type Limits = PlanLimits & {
  plans: { [provider: string]: PlanLimits };
  unread?: ReadonlyArray<string>;
};

const CLAUDE_WINDOWS = [
  { name: "5h", hours: 5 },
  { name: "7d", hours: 7 * 24 },
];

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

export const mayHavePlan = (provider: string, type: "oauth" | "api_key"): boolean =>
  type === "oauth" || PLANS_BY_KEY.has(provider);

type Headers = { [name: string]: string };

const numberIn = (headers: Headers, name: string): number | undefined => {
  const text = headers[name]?.trim();
  const value = text === "" ? undefined : Number(text);
  return Number.isFinite(value) ? value : undefined;
};

// Anthropic's responses to a subscription's sign-in carry these undocumented headers, one set for each window of the
// subscription; an API key's carry none. Utilization is a share from 0 to 1, and a reset is in seconds since 1970.
function claudeWindows(headers: Headers): Array<LimitWindow> {
  return CLAUDE_WINDOWS.flatMap(({ name, hours }) => {
    const used = numberIn(headers, `anthropic-ratelimit-unified-${name}-utilization`);
    const reset = numberIn(headers, `anthropic-ratelimit-unified-${name}-reset`);
    return used === undefined || reset === undefined
      ? []
      : [{ hours, used, resetsAt: reset * 1000 }];
  });
}

// ChatGPT's responses to Codex carry the same for up to two windows, in percent and minutes; a plan may have only one.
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

export function limitsIn(provider: string, headers: Headers, now: number): PlanLimits | undefined {
  const windows =
    provider === "anthropic"
      ? claudeWindows(headers)
      : provider === "openai-codex"
        ? chatGptWindows(headers, now)
        : [];
  return planReading({ at: now, windows });
}

const AGY_WINDOWS = new Map<string, Pick<LimitWindow, "hours" | "models" | "isApart">>([
  ["gemini-5h", { hours: 5 }],
  ["gemini-weekly", { hours: 7 * 24 }],
  // "Claude and GPT models" in the CLI, which offers no GPT model (1.6.7).
  ["3p-5h", { hours: 5, models: "Claude", isApart: true }],
  ["3p-weekly", { hours: 7 * 24, models: "Claude", isApart: true }],
]);

// `agy usage --json` names no reset for a window of which nothing was used.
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
      const window = typeof id === "string" ? AGY_WINDOWS.get(id) : undefined;
      if (window === undefined || typeof left !== "number") {
        return [];
      }
      const reset = typeof time === "string" ? Date.parse(time) : Number.NaN;
      return [
        {
          ...window,
          used: 1 - left,
          resetsAt: Number.isNaN(reset) ? now + window.hours * 3_600_000 : reset,
        },
      ];
    })
    .toSorted((a, b) => Number(a.isApart ?? 0) - Number(b.isApart ?? 0) || a.hours - b.hours);
  return planReading({ at: now, windows });
}

export const ofSomeModels = ({ models }: LimitWindow): boolean => models !== undefined;
export const ofAllModels = ({ models }: LimitWindow): boolean => models === undefined;

export const withModelLimits = (heard: PlanLimits, asked: PlanLimits): PlanLimits => ({
  ...heard,
  windows: [...heard.windows.filter(ofAllModels), ...asked.windows.filter(ofSomeModels)],
});

export function countsModel({ models }: LimitWindow, model: string): boolean {
  const words = new Set(wordsOf(model));
  return models === undefined || wordsOf(models).every((word) => words.has(word));
}

export function windowsOf({ windows }: PlanLimits, model: string): Array<LimitWindow> {
  const counting = windows.filter((window) => countsModel(window, model));
  const own = counting.filter(({ isApart }) => isApart === true);
  return own.length > 0 ? own : counting;
}

const wordsOf = (name: string): Array<string> => name.toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function limitsLeft(limits: PlanLimits | undefined, now: number): PlanLimits | undefined {
  return limits === undefined
    ? undefined
    : planReading({ ...limits, windows: limits.windows.filter(({ resetsAt }) => resetsAt > now) });
}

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
