import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { isMissed } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isWorkerWatch } from "../clients/pi-roam/watch-label.ts";
import { dueWords } from "./later.ts";

export type Job = { agent: AgentRow; row: ScheduleRow };
export type Jobs = {
  repeating: Array<Job>;
  once: Array<Job>;
  watching: Array<{ agent: AgentRow; url: string }>;
  /** What an agent has going for a while to look in on its own work, such as a test that runs. */
  checks: Array<Job>;
};

const DAY_MINUTES = 24 * 60;
// agent-default (not a user rule): 2026-12-28 — an unnamed job that runs this often, and for less than a day so far, is an agent's own check.
const OFTEN_MINUTES = 60;

function isCheck({ name, time, runs }: ScheduleRow): boolean {
  return (
    name === undefined &&
    "everyMinutes" in time &&
    time.everyMinutes < OFTEN_MINUTES &&
    (runs?.all ?? 0) * time.everyMinutes < DAY_MINUTES
  );
}

/** All that the owner's agents do by the clock or on an alarm, what is due next first. */
export function jobsOf(agents: ReadonlyArray<AgentRow>): Jobs {
  const own = agents.filter(
    ({ archivedAt, access }) => archivedAt === undefined && access === undefined,
  );
  const all = own
    .flatMap((agent) => (agent.schedules ?? []).map((row) => ({ agent, row })))
    .toSorted((a, b) => a.row.nextAt - b.row.nextAt);
  const checks = all.filter(({ row }) => isCheck(row));
  const others = all.filter((job) => !checks.includes(job));
  return {
    repeating: others.filter(({ row }) => !("once" in row.time)),
    once: others.filter(({ row }) => "once" in row.time),
    watching: own.flatMap((agent) =>
      (agent.watches ?? []).filter(isWorkerWatch).map((url) => ({ agent, url })),
    ),
    checks,
  };
}

/** How many there are that an owner would know of, and whether a run did not happen, which only they can see to. */
export function jobsSummary(jobs: Jobs, now: number) {
  const { repeating, once, watching, checks } = jobs;
  return {
    count: repeating.length + once.length + watching.length,
    isMissing: [...repeating, ...once, ...checks].some(({ row }) => isMissed(row, now)),
  };
}

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
// A Sunday.
const SUNDAY = Date.UTC(2026, 0, 4);
const WEEKDAYS = "1,2,3,4,5";

/** How often a job runs again; the time itself stands beside it, on the reader's clock. */
export function oftenWords({ time }: Pick<ScheduleRow, "time">): string | undefined {
  if ("once" in time) {
    return undefined;
  }
  if ("at" in time) {
    const { days } = time;
    return days === undefined || days.length === 7
      ? "Every day"
      : days.join() === WEEKDAYS
        ? "Weekdays"
        : days.map((day) => weekday.format(SUNDAY + day * DAY_MINUTES * 60_000)).join(", ");
  }
  const { everyMinutes: minutes } = time;
  const [count, unit] =
    minutes % DAY_MINUTES === 0
      ? [minutes / DAY_MINUTES, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "min"];
  return count === 1
    ? `Every ${unit === "min" ? "minute" : unit}`
    : `Every ${count} ${unit === "min" ? "min" : `${unit}s`}`;
}

/** When a job runs next, on the reader's clock. */
export function nextWords(row: ScheduleRow, now: number): string {
  const { nextAt, isPaused } = row;
  if (isPaused === true) {
    return "Paused";
  }
  if (nextAt <= now) {
    return isMissed(row, now) ? "Missed" : "Due";
  }
  const minutes = Math.max(1, Math.round((nextAt - now) / 60_000));
  return minutes < 60 ? `in ${minutes} min` : dueWords(nextAt, now);
}

function dayWords(at: number, now: number): string {
  const day = new Date(at).toDateString();
  const today = new Date(now);
  if (day === today.toDateString()) {
    return "today";
  }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return day === yesterday.toDateString()
    ? "yesterday"
    : `on ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(at)}`;
}

/** What a job's last run came to; `isAmiss` when it did not happen or went wrong. */
export function lastWords(
  row: ScheduleRow,
  now: number,
): { text: string; isAmiss: boolean } | undefined {
  const { last, script } = row;
  if (isMissed(row, now)) {
    return { text: `did not run ${dayWords(row.nextAt, now)}`, isAmiss: true };
  }
  if (last === undefined) {
    return undefined;
  }
  const day = dayWords(last.at, now);
  if (last.result === "failed") {
    return { text: `failed ${day}, its agent was told`, isAmiss: true };
  }
  const text =
    last.result === "quiet"
      ? "nothing new"
      : last.result === "skipped"
        ? `skipped ${day}, its agent was busy`
        : script === undefined
          ? `ran ${day}`
          : `found something ${day}`;
  return { text, isAmiss: false };
}
