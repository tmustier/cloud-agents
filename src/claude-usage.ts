import { isJsonObject } from "./parse.ts";
import { planReading } from "./plan-limits.ts";
import type { LimitWindow, PlanLimits } from "./plan-limits.ts";

// What Claude Code itself reads its limits from. Anthropic doesn't document it, and the headers of its answers leave out the limits of single models.
const USAGE = "https://api.anthropic.com/api/oauth/usage";
// agent-default (not a user rule): 2026-12-30 — how long Anthropic may take; a page waits less.
const TIMEOUT_MS = 15_000;

const WINDOWS = [
  { name: "five_hour", hours: 5 },
  { name: "seven_day", hours: 7 * 24 },
];

/** What Anthropic says of the subscription that `access` signs in to, with the weekly limits of single models. */
export async function claudeUsage(access: string, now: number): Promise<PlanLimits | undefined> {
  const response = await fetch(USAGE, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${access}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Anthropic answered ${response.status} about its plan's usage`);
  }
  return claudeUsageIn(await response.json(), now);
}

export function claudeUsageIn(answer: unknown, now: number): PlanLimits | undefined {
  if (!isJsonObject(answer)) {
    return undefined;
  }
  const windows = WINDOWS.flatMap(({ name, hours }) => {
    const window = answer[name];
    return isJsonObject(window) ? windowIn(hours, window["utilization"], window["resets_at"]) : [];
  });
  const limits = Array.isArray(answer["limits"]) ? answer["limits"].filter(isJsonObject) : [];
  const ofModels = limits.flatMap((limit) => {
    const { kind, scope } = limit;
    const model = isJsonObject(scope) && !scope["surface"] ? scope["model"] : undefined;
    const models = isJsonObject(model) ? model["display_name"] : undefined;
    return kind === "weekly_scoped" && typeof models === "string" && models !== ""
      ? windowIn(7 * 24, limit["percent_precise"] ?? limit["percent"], limit["resets_at"]).map(
          (window) => ({ ...window, models }),
        )
      : [];
  });
  return planReading({ at: now, windows: [...windows, ...ofModels] });
}

function windowIn(hours: number, percent: unknown, reset: unknown): Array<LimitWindow> {
  const resetsAt = typeof reset === "string" ? Date.parse(reset) : Number.NaN;
  return typeof percent === "number" && !Number.isNaN(resetsAt)
    ? [{ hours, used: percent / 100, resetsAt }]
    : [];
}
