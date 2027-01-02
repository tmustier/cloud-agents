import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

export type AfterJump = "fix" | "report" | "nothing";

export type CostAlerts = {
  then: AfterJump;
  times: number;
  least: number;
  day: number;
  month: number;
  perHour: number;
  idle: number;
};

export type CacheAlerts = {
  then: AfterJump;
  below: number;
  least: number;
};

export type SandboxSleep = {
  quiet: number;
  programs: number;
  used: number;
};

export type CacheWarmth = { isOn: boolean };

export type CostSettings = {
  alerts: CostAlerts;
  sleep: SandboxSleep;
  cache: CacheAlerts;
  warm: CacheWarmth;
};

// agent-default (not a user rule): 2026-12-30 — new installations default to report-only cost alerts.
// agent-default (not a user rule): 2027-01-02 — a $50 day and a $400 month: on 1 January 2027 a normal day cost $12.82
// at list price and the month was on course for about $310 billed. Twice the usual cost of an hour of agents' work,
// and $2 a day of sandboxes kept up with nothing running, about 12% of 1 January's $6 of sandboxes.
export const USUAL_ALERTS: CostAlerts = {
  then: "report",
  times: 3,
  least: 3,
  day: 50,
  month: 400,
  perHour: 2,
  idle: 2,
};
// What every saved alert setting had before the month, the hour and idle sandboxes could be set.
const OLD_ALERTS = { times: 3, least: 3, day: 10 };

// Settings saved before 2 January 2027 have no month, hour or idle line, and their day line of $10 was the default of
// then rather than a choice, as the page saved every part of the settings whenever one changed.
export function alertsWithDefaults(kept: Partial<CostAlerts> | undefined): CostAlerts {
  if (kept === undefined) {
    return USUAL_ALERTS;
  }
  const isOld = kept.month === undefined;
  const isOldDefault =
    isOld &&
    kept.times === OLD_ALERTS.times &&
    kept.least === OLD_ALERTS.least &&
    kept.day === OLD_ALERTS.day;
  return {
    ...USUAL_ALERTS,
    ...kept,
    ...(isOldDefault && { day: USUAL_ALERTS.day }),
  };
}
// user-rule: 2027-01-01 — "it should be cache hit % being below a certain point", and "make it 95%"
// agent-default (not a user rule): 2027-01-01 — from how many tokens on. Before 100 million the first requests of new chats, which no cache can have, weigh too much.
export const USUAL_CACHE_ALERTS: CacheAlerts = { then: "report", below: 95, least: 100 };
// agent-default (not a user rule): 2027-01-01 — Thomas wanted it to go by "actual usage", "per project or other variables".
export const USUAL_WARMTH: CacheWarmth = { isOn: true };
// agent-default (not a user rule): 2026-12-28 — Thomas chose these.
export const USUAL_SLEEP: SandboxSleep = { quiet: 1, programs: 5, used: 20 };

const isAfterJump = (value: unknown): value is AfterJump =>
  value === "fix" || value === "report" || value === "nothing";
const isAmount = (value: unknown, least: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= least;
// Whole minutes, as JavaScript's Date ends some 275,000 years from now.
export const isMinutes = (value: unknown): value is number =>
  Number.isInteger(value) &&
  isAmount(value, 1) &&
  !Number.isNaN(new Date(Date.now() + value * 60_000).getTime());

function alertsOf({
  then,
  times,
  least,
  day,
  month = USUAL_ALERTS.month,
  perHour = USUAL_ALERTS.perHour,
  idle = USUAL_ALERTS.idle,
}: JsonObject): CostAlerts | undefined {
  return isAfterJump(then) &&
    isAmount(times, 1) &&
    isAmount(least, 0) &&
    isAmount(day, 0) &&
    isAmount(month, 0) &&
    isAmount(perHour, 1) &&
    isAmount(idle, 0)
    ? { then, times, least, day, month, perHour, idle }
    : undefined;
}

function sleepOf({ quiet, programs, used }: JsonObject): SandboxSleep | undefined {
  return isMinutes(quiet) && isMinutes(programs) && isMinutes(used)
    ? { quiet, programs, used }
    : undefined;
}

function cacheOf({ then, below, least }: JsonObject): CacheAlerts | undefined {
  return isAfterJump(then) && isAmount(below, 0) && below <= 100 && isAmount(least, 0)
    ? { then, below, least }
    : undefined;
}

export function parseCostSettings(body: JsonObject): Partial<CostSettings> | undefined {
  const next: Partial<CostSettings> = {};
  const take = <Part extends keyof CostSettings>(
    part: Part,
    parse: (value: JsonObject) => CostSettings[Part] | undefined,
  ): boolean => {
    const value = body[part];
    if (value === undefined) {
      return true;
    }
    const parsed = isJsonObject(value) ? parse(value) : undefined;
    if (parsed !== undefined) {
      next[part] = parsed;
    }
    return parsed !== undefined;
  };
  const isRight = [
    take("alerts", alertsOf),
    take("sleep", sleepOf),
    take("cache", cacheOf),
    take("warm", ({ isOn }) => (typeof isOn === "boolean" ? { isOn } : undefined)),
  ].every(Boolean);
  return isRight && Object.keys(next).length > 0 ? next : undefined;
}

export const longestSleep = ({ quiet, programs, used }: SandboxSleep): number =>
  Math.max(quiet, programs, used);

const minutesText = (minutes: number): string =>
  minutes === 1 ? "60 seconds" : `${minutes} minutes`;

export function sleepText({ quiet, programs }: SandboxSleep): string {
  const waits = "when a program you started, such as Chrome or a server, still runs but waits";
  return programs > quiet
    ? `${minutesText(quiet)} after your last command, or ${minutesText(programs)} ${waits}`
    : `${minutesText(quiet)} after your last command, also ${waits}`;
}
