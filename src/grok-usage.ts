import { isJsonObject } from "./parse.ts";
import { planReading } from "./plan-limits.ts";
import type { PlanLimits } from "./plan-limits.ts";

// What xAI's own Grok CLI reads its limits from: xai-grok-shell/src/extensions/billing.rs in github.com/xai-org/grok-build.
const USAGE = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
// agent-default (not a user rule): 2026-12-30 — how long xAI may take; a page waits less.
const TIMEOUT_MS = 15_000;

/** What xAI says of the SuperGrok or X subscription that `access` signs in to, which Grok's own apps draw on too. */
export async function grokUsage(access: string, now: number): Promise<PlanLimits | undefined> {
  const response = await fetch(USAGE, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${access}`,
      "x-xai-token-auth": "xai-grok-cli",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`xAI answered ${response.status} about its plan's usage`);
  }
  return creditsIn(await response.json(), now);
}

const centsIn = (amount: unknown): number =>
  isJsonObject(amount) && typeof amount["val"] === "number" ? amount["val"] : 0;

export function creditsIn(answer: unknown, now: number): PlanLimits | undefined {
  const config = isJsonObject(answer) ? answer["config"] : undefined;
  if (!isJsonObject(config)) {
    return undefined;
  }
  const {
    creditUsagePercent: percent,
    currentPeriod: period,
    monthlyLimit,
    used,
    billingPeriodStart,
    billingPeriodEnd,
  } = config;
  const { start, end } = isJsonObject(period)
    ? period
    : { start: billingPeriodStart, end: billingPeriodEnd };
  if (typeof start !== "string" || typeof end !== "string") {
    return undefined;
  }
  const startsAt = Date.parse(start);
  const resetsAt = Date.parse(end);
  if (!(resetsAt > startsAt)) {
    return undefined;
  }
  const limit = centsIn(monthlyLimit);
  // xAI leaves a zero out of its answers; its CLI takes a missing percentage for one too.
  const share = typeof percent === "number" ? percent / 100 : limit > 0 ? centsIn(used) / limit : 0;
  const hours = Math.round((resetsAt - startsAt) / 3_600_000);
  return planReading({ at: now, windows: [{ hours, used: share, resetsAt }] });
}
