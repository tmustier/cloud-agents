import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

/** What follows a jump: an agent that may fix it, one that only reports, or nothing. */
export type AfterJump = "fix" | "report" | "nothing";

/** When Cloudflare's costs of a day call for a look, in dollars a day at list price. */
export type CostAlerts = {
  then: AfterJump;
  /** A product jumps when its day costs this many times its usual one, */
  times: number;
  /** and at least this much. */
  least: number;
  /** The whole account's day, whatever is usual. */
  day: number;
};

/** When what one provider's cache missed in a day calls for a look, in dollars at its API's prices. */
export type CacheAlerts = { then: AfterJump; day: number };

/** After how many minutes a sandbox stops once nothing happens there. */
export type SandboxSleep = {
  /** Since its agent's last command. */
  quiet: number;
  /** The same, while a program it started still waits there. */
  programs: number;
  /** Since its owner used it or wrote to its agent. */
  used: number;
};

export type CostSettings = { alerts: CostAlerts; sleep: SandboxSleep; cache: CacheAlerts };

// agent-default (not a user rule): 2026-12-30 — new installations default to report-only cost alerts.
export const USUAL_ALERTS: CostAlerts = { then: "report", times: 3, least: 3, day: 10 };
// agent-default (not a user rule): 2027-01-01 — Thomas asked for an agent once misses "exceed a certain amount". In the last week of 2026 a provider's ordinary days missed $65 to $255, and the day GPT's pictures were left out $2,800.
export const USUAL_CACHE_ALERTS: CacheAlerts = { then: "report", day: 300 };
// agent-default (not a user rule): 2026-12-28 — Thomas chose these.
export const USUAL_SLEEP: SandboxSleep = { quiet: 1, programs: 5, used: 20 };

const isAfterJump = (value: unknown): value is AfterJump =>
  value === "fix" || value === "report" || value === "nothing";
const isAmount = (value: unknown, least: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= least;
/** Whole minutes, from which a time to stop can be reckoned: a date has an end, some 275,000 years from now. */
export const isMinutes = (value: unknown): value is number =>
  Number.isInteger(value) &&
  isAmount(value, 1) &&
  !Number.isNaN(new Date(Date.now() + value * 60_000).getTime());

function alertsOf({ then, times, least, day }: JsonObject): CostAlerts | undefined {
  return isAfterJump(then) && isAmount(times, 1) && isAmount(least, 0) && isAmount(day, 0)
    ? { then, times, least, day }
    : undefined;
}

function sleepOf({ quiet, programs, used }: JsonObject): SandboxSleep | undefined {
  return isMinutes(quiet) && isMinutes(programs) && isMinutes(used)
    ? { quiet, programs, used }
    : undefined;
}

function cacheOf({ then, day }: JsonObject): CacheAlerts | undefined {
  return isAfterJump(then) && isAmount(day, 0) ? { then, day } : undefined;
}

/** The parts of the settings that `body` sets, each whole; undefined when it holds none or a wrong one. */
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
  const isRight = [take("alerts", alertsOf), take("sleep", sleepOf), take("cache", cacheOf)].every(
    Boolean,
  );
  return isRight && Object.keys(next).length > 0 ? next : undefined;
}

/** How long all of `sleep` can last at most. */
export const longestSleep = ({ quiet, programs, used }: SandboxSleep): number =>
  Math.max(quiet, programs, used);

const minutesText = (minutes: number): string =>
  minutes === 1 ? "60 seconds" : `${minutes} minutes`;

/** When a sandbox stops, as its agent is told. */
export function sleepText({ quiet, programs }: SandboxSleep): string {
  const waits = "when a program you started, such as Chrome or a server, still runs but waits";
  return programs > quiet
    ? `${minutesText(quiet)} after your last command, or ${minutesText(programs)} ${waits}`
    : `${minutesText(quiet)} after your last command, also ${waits}`;
}
