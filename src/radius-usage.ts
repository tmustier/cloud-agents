import { isJsonObject, parseJsonObject } from "./parse.ts";
import { planReading } from "./plan-limits.ts";
import type { PlanLimits } from "./plan-limits.ts";

// Described in https://radius.pi.dev/v1/openapi.json as context.read and billing.membership.read.
const RADIUS = "https://radius.pi.dev/v1";
// agent-default (not a user rule): 2026-12-29 — Radius took over 4 s for both answers.
const TIMEOUT_MS = 30_000;

/** What Radius says of the membership that `access` signs in to. One without a plan has no windows. */
export async function radiusUsage(access: string, now: number): Promise<PlanLimits | undefined> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const read = async (path: string) => {
    const response = await fetch(`${RADIUS}${path}`, {
      headers: { accept: "application/json", authorization: `Bearer ${access}` },
      signal,
    });
    if (!response.ok) {
      throw new Error(`Radius answered ${response.status} on ${path.split("/").at(-1)}`);
    }
    return parseJsonObject(await response.text());
  };
  const context = await read("/context");
  const { organization, actor } = context;
  const id = isJsonObject(organization) ? organization["id"] : undefined;
  const principal = isJsonObject(actor) ? actor["principal_id"] : undefined;
  if (typeof id !== "string" || typeof principal !== "string") {
    return undefined;
  }
  const answer = await read(`/organizations/${encodeURIComponent(id)}/billing/membership`);
  return membershipIn(answer, principal, now);
}

/** What is used of the seat `principal` has in a membership, in dollars of its monthly allowance. */
export function membershipIn(
  answer: unknown,
  principal: string,
  now: number,
): PlanLimits | undefined {
  if (!isJsonObject(answer) || !Array.isArray(answer["seats"])) {
    return undefined;
  }
  const { seats, membership } = answer;
  const seat = seats.filter(isJsonObject).find((one) => one["principal_id"] === principal);
  if (seat === undefined || !isJsonObject(membership)) {
    return { at: now, windows: [] };
  }
  const { allowance: of, used } = seat;
  const { current_period_start: start, current_period_end: end } = membership;
  if (typeof start !== "string" || typeof end !== "string") {
    return undefined;
  }
  const startsAt = Date.parse(start);
  const resetsAt = Date.parse(end);
  if (typeof of !== "number" || of <= 0 || typeof used !== "number" || !(resetsAt > startsAt)) {
    return undefined;
  }
  const hours = (resetsAt - startsAt) / 3_600_000;
  const tiers = Array.isArray(answer["tiers"]) ? answer["tiers"].filter(isJsonObject) : [];
  const plan = tiers.find((tier) => tier["id"] === seat["tier"])?.["label"];
  return planReading({
    at: now,
    windows: [{ hours, used: used / of, resetsAt, dollars: { used, of } }],
    ...(typeof plan === "string" && { plan }),
  });
}
