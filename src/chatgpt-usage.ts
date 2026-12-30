import { decodeJwt } from "jose";
import { isJsonObject } from "./parse.ts";
import { planReading } from "./plan-limits.ts";
import type { PlanLimits } from "./plan-limits.ts";

// What OpenAI's own Codex reads its limits from: codex-rs/backend-client in github.com/openai/codex.
const USAGE = "https://chatgpt.com/backend-api/wham/usage";
// agent-default (not a user rule): 2026-12-28 — a page waits for this answer.
const TIMEOUT_MS = 4000;

/** What ChatGPT says of the plan that `access` signs in to. A plan may have one window. */
export async function chatGptUsage(access: string, now: number): Promise<PlanLimits | undefined> {
  const auth = decodeJwt(access)["https://api.openai.com/auth"];
  const account = isJsonObject(auth) ? auth["chatgpt_account_id"] : undefined;
  if (typeof account !== "string") {
    return undefined;
  }
  const response = await fetch(USAGE, {
    headers: {
      authorization: `Bearer ${access}`,
      "chatgpt-account-id": account,
      originator: "pi",
      "user-agent": "pi",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`ChatGPT answered ${response.status} about its plan's usage`);
  }
  return usageIn(await response.json(), now);
}

export function usageIn(answer: unknown, now: number): PlanLimits | undefined {
  const limit = isJsonObject(answer) ? answer["rate_limit"] : undefined;
  if (limit === null) {
    return { at: now, windows: [] };
  }
  const windows = [
    isJsonObject(limit) ? limit["primary_window"] : undefined,
    isJsonObject(limit) ? limit["secondary_window"] : undefined,
  ].flatMap((window) => {
    if (!isJsonObject(window)) {
      return [];
    }
    const { used_percent: percent, limit_window_seconds: seconds, reset_at: reset } = window;
    return typeof percent === "number" && typeof seconds === "number" && typeof reset === "number"
      ? [{ hours: seconds / 3600, used: percent / 100, resetsAt: reset * 1000 }]
      : [];
  });
  return planReading({ at: now, windows });
}
