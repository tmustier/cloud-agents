import type { Jump, Pace, StorageGrowth } from "./cloudflare-costs";
import type { CostAlerts } from "./cost-settings";
import type { CostActivity, IdleAgent } from "./sessions";

/** What a day of Cloudflare came to, against how much agents worked. */
export type CostKpis = {
  day: string;
  total: number;
  pace: Pace & { budget: number };
  agentHours: number;
  perHour?: number;
  usualPerHour?: number;
  idleUsd: number;
  idle: Array<IdleAgent>;
  storage: StorageGrowth;
};

export type CostReason = "jump" | "pace" | "perHour" | "idle";

export type CostAlert = {
  kpis: CostKpis;
  reasons: Array<CostReason>;
  /** Whether an agent is to find out why: what the numbers name by themselves needs none. */
  needsAgent: boolean;
  text: string;
  /** The numbers, in a line each, for the agent that looks into it. */
  measures: string;
};

// agent-default (not a user rule): 2027-01-02 — days before whose median cost of an agent-hour is its usual cost.
const USUAL_DAYS = 7;
// agent-default (not a user rule): 2027-01-02 — agents named for idle sandboxes.
const IDLE_NAMED = 5;

const money = (value: number) => `$${value.toFixed(2)}`;
const whole = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;

function median(values: ReadonlyArray<number>): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) {
    return undefined;
  }
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

const totalOf = (products: ReadonlyMap<string, number> | undefined): number =>
  [...(products?.values() ?? [])].reduce((sum, cost) => sum + cost, 0);

export function costKpis(of: {
  day: string;
  costs: ReadonlyMap<string, ReadonlyMap<string, number>>;
  activity: CostActivity;
  pace: Pace;
  storage: StorageGrowth;
  alerts: CostAlerts;
}): CostKpis {
  const hoursOn = new Map(of.activity.map(({ day, agentHours }) => [day, agentHours]));
  const perHourOn = (day: string): number | undefined => {
    const hours = hoursOn.get(day) ?? 0;
    return hours > 0 ? totalOf(of.costs.get(day)) / hours : undefined;
  };
  const earlier = [...of.costs.keys()]
    .filter((day) => day < of.day)
    .toSorted()
    .slice(-USUAL_DAYS)
    .flatMap((day) => perHourOn(day) ?? []);
  const idle = (of.activity.find(({ day }) => day === of.day)?.idle ?? []).toSorted(
    (a, b) => b.usd - a.usd,
  );
  const perHour = perHourOn(of.day);
  const usualPerHour = median(earlier);
  return {
    day: of.day,
    total: totalOf(of.costs.get(of.day)),
    pace: { ...of.pace, budget: of.alerts.month },
    agentHours: hoursOn.get(of.day) ?? 0,
    ...(perHour !== undefined && { perHour }),
    ...(usualPerHour !== undefined && { usualPerHour }),
    idleUsd: idle.reduce((sum, { usd }) => sum + usd, 0),
    idle: idle.slice(0, IDLE_NAMED),
    storage: of.storage,
  };
}

const idleWhy = (why: IdleAgent["why"]) =>
  why === "busy" ? "background programs using the CPU" : "programs left running";

export function costAlertOf(of: {
  kpis: CostKpis;
  jump: Jump | undefined;
  alerts: CostAlerts;
  /** The month whose pace over budget was already told. */
  paceTold: string | undefined;
  nameOf: (agentId: string) => string;
}): CostAlert | undefined {
  const { kpis, jump, alerts } = of;
  const reasons: Array<CostReason> = [];
  const parts: Array<string> = [];
  if (jump !== undefined) {
    reasons.push("jump");
  }
  const isOverBudget = kpis.pace.projected >= alerts.month && of.paceTold !== kpis.pace.month;
  if (isOverBudget) {
    reasons.push("pace");
    parts.push(
      `This month is on course for ${whole(kpis.pace.projected)} billed, over your budget of ${whole(alerts.month)} (${money(kpis.pace.spent)} so far).`,
    );
  }
  const { perHour, usualPerHour, agentHours } = kpis;
  if (
    perHour !== undefined &&
    usualPerHour !== undefined &&
    usualPerHour > 0 &&
    perHour >= alerts.perHour * usualPerHour &&
    (perHour - usualPerHour) * agentHours >= alerts.least
  ) {
    reasons.push("perHour");
    parts.push(
      `An hour of agents' work cost ${money(perHour)}, against ${money(usualPerHour)} usually, over ${agentHours} agent-hours.`,
    );
  }
  if (kpis.idleUsd > 0 && kpis.idleUsd >= alerts.idle) {
    reasons.push("idle");
    parts.push(
      `Idle sandboxes, up with no command or turn running, cost ${money(kpis.idleUsd)}: ${kpis.idle
        .map(
          ({ agentId, usd, why }) =>
            `${of.nameOf(agentId)} ${money(usd)}, kept up by ${idleWhy(why)}`,
        )
        .join("; ")}.`,
    );
  }
  if (reasons.length === 0) {
    return undefined;
  }
  const headline =
    jump?.text ?? `Cloudflare cost ${money(kpis.total)} on ${kpis.day} at list price.`;
  return {
    kpis,
    reasons,
    needsAgent: alerts.then === "fix" || reasons.some((reason) => reason !== "idle"),
    text: [headline, ...parts].join(" "),
    measures: measuresText(kpis, of.nameOf),
  };
}

export function measuresText(kpis: CostKpis, nameOf: (agentId: string) => string): string {
  const { pace, storage } = kpis;
  const lines = [
    `- This month: ${money(pace.spent)} billed so far, on course for ${whole(pace.projected)} at the last week's pace (budget ${whole(pace.budget)}).`,
    kpis.perHour === undefined
      ? "- No agent worked that day."
      : `- An hour of agents' work: ${money(kpis.perHour)} over ${kpis.agentHours} agent-hours${kpis.usualPerHour === undefined ? "" : `, against ${money(kpis.usualPerHour)} usually`}.`,
    kpis.idle.length === 0
      ? "- No sandbox was idle."
      : `- Idle sandboxes: ${money(kpis.idleUsd)}, most of it ${kpis.idle.map(({ agentId, usd, why }) => `${nameOf(agentId)} ${money(usd)} (${idleWhy(why)})`).join(", ")}.`,
    `- Storage: ${storage.gb >= 0 ? "+" : ""}${storage.gb.toFixed(1)} GB over ${storage.days} days, ${storage.monthly >= 0 ? "adding" : "saving"} ${money(Math.abs(storage.monthly))} a month at list price.`,
  ];
  return lines.join("\n");
}
