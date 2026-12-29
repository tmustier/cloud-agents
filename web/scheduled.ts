import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, treeOf } from "../clients/pi-roam/agent-tree.ts";
import { isPutOff } from "../clients/pi-roam/later.ts";
import { isMissed } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isWorkerWatch } from "../clients/pi-roam/watch-label.ts";
import { dueWords } from "./later.ts";

export type Job = { agent: AgentRow; row: ScheduleRow };
/** What starts by itself: a job at its time, a thread its owner put off, or an alarm that a failure sets off. */
export type Entry =
  | ({ kind: "job" } & Job)
  | { kind: "later"; agent: AgentRow; at: number | undefined }
  | { kind: "watch"; agent: AgentRow; url: string };
export type Part = { heading: string; entries: ReadonlyArray<Entry> };

const DAY_MINUTES = 24 * 60;
// agent-default (not a user rule): 2026-12-28 — an unnamed job that runs this often, and for less than a day so far, is an agent's own check.
const OFTEN_MINUTES = 60;
// agent-default (not a user rule): 2026-12-29 — how soon a thread that looks again by itself is still at work, not scheduled; its owner agreed to an hour.
const SOON_MS = 3_600_000;

/** Whether a job is an agent looking in on work it is in the middle of, so that its thread is still at work. */
export function isOwnWork(
  { updatedAt }: Pick<AgentRow, "updatedAt">,
  { name, time, runs, nextAt, isPaused }: ScheduleRow,
): boolean {
  if ("once" in time) {
    return nextAt - updatedAt <= SOON_MS;
  }
  return (
    name === undefined &&
    isPaused !== true &&
    "everyMinutes" in time &&
    time.everyMinutes < OFTEN_MINUTES &&
    (runs?.all ?? 0) * time.everyMinutes < DAY_MINUTES
  );
}

const live = (agents: ReadonlyArray<AgentRow>) =>
  agents.filter(({ archivedAt, access }) => archivedAt === undefined && access === undefined);

function entriesOf(agents: ReadonlyArray<AgentRow>, now: number): Array<Entry> {
  const own = live(agents);
  return [
    ...own.flatMap((agent) =>
      (agent.schedules ?? []).flatMap((row): Array<Entry> =>
        isOwnWork(agent, row) ? [] : [{ kind: "job", agent, row }],
      ),
    ),
    ...treeOf(own).flatMap((node): Array<Entry> =>
      isPutOff(node.agent, familyOf(node), now)
        ? [{ kind: "later", agent: node.agent, at: node.agent.later?.until }]
        : [],
    ),
    ...own.flatMap((agent) =>
      (agent.watches ?? [])
        .filter(isWorkerWatch)
        .map((url): Entry => ({ kind: "watch", agent, url })),
    ),
  ];
}

const PARTS = ["Today", "Tomorrow", "Later", "Paused", "Always on"] as const;

const atOf = (entry: Entry): number =>
  entry.kind === "job"
    ? entry.row.nextAt
    : ((entry.kind === "later" ? entry.at : undefined) ?? Number.POSITIVE_INFINITY);

function partOf(entry: Entry, now: number): (typeof PARTS)[number] {
  if (entry.kind === "watch") {
    return "Always on";
  }
  if (entry.kind === "job" && entry.row.isPaused === true) {
    return "Paused";
  }
  const today = new Date(now);
  const startOf = (days: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime();
  const at = atOf(entry);
  return at < startOf(1) ? "Today" : at < startOf(2) ? "Tomorrow" : "Later";
}

/** All that starts by itself, by the day it is due. A thread at work on its own checks is in the list instead. */
export function timelineOf(agents: ReadonlyArray<AgentRow>, now: number): Array<Part> {
  const entries = entriesOf(agents, now).toSorted((a, b) => (atOf(a) < atOf(b) ? -1 : 1));
  return PARTS.flatMap((heading) => {
    const found = entries.filter((entry) => partOf(entry, now) === heading);
    return found.length === 0 ? [] : [{ heading, entries: found }];
  });
}

/** When the next job is due by itself, if one is. */
export function nextDue(agents: ReadonlyArray<AgentRow>, now: number): number | undefined {
  const due = live(agents).flatMap(({ schedules = [] }) =>
    schedules.flatMap(({ nextAt, isPaused }) =>
      isPaused !== true && nextAt > now ? [nextAt] : [],
    ),
  );
  return due.length === 0 ? undefined : Math.min(...due);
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
