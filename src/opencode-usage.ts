import { isJsonObject } from "./parse.ts";
import { planReading } from "./plan-limits.ts";
import type { PlanLimits } from "./plan-limits.ts";

// What OpenCode itself reads its limits from: packages/core/src/usage-limits.ts in github.com/anomalyco/opencode.
const USAGE = "https://opencode.ai/zen/go/v1/usage";
// agent-default (not a user rule): 2026-12-30 — how long OpenCode may take; a page waits less.
const TIMEOUT_MS = 15_000;

const WINDOWS = [
  { name: "rolling", hours: 5 },
  { name: "weekly", hours: 7 * 24 },
  { name: "monthly", hours: 30 * 24 },
];

/** What OpenCode says of the Go subscription that `key` belongs to. A key without one has no windows. */
export async function openCodeGoUsage(key: string, now: number): Promise<PlanLimits | undefined> {
  const response = await fetch(USAGE, {
    headers: { accept: "application/json", authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 403) {
    return { at: now, windows: [] };
  }
  if (!response.ok) {
    throw new Error(`OpenCode answered ${response.status} about its plan's usage`);
  }
  return goUsageIn(await response.json(), now);
}

export function goUsageIn(answer: unknown, now: number): PlanLimits | undefined {
  const usage = isJsonObject(answer) ? answer["usage"] : undefined;
  const windows = WINDOWS.flatMap(({ name, hours }) => {
    const meter = isJsonObject(usage) ? usage[name] : undefined;
    if (!isJsonObject(meter) || typeof meter["percent"] !== "number") {
      return [];
    }
    const reset = meter["resetsAt"];
    const resetsAt = typeof reset === "string" ? Date.parse(reset) : Number.NaN;
    return Number.isNaN(resetsAt) ? [] : [{ hours, used: meter["percent"] / 100, resetsAt }];
  });
  return planReading({ at: now, windows });
}
