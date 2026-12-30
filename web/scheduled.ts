import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, treeOf } from "../clients/pi-roam/agent-tree.ts";
import { isPutOff } from "../clients/pi-roam/later.ts";
import { isMissed, missedAt } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isWorkerWatch, watchLabel } from "../clients/pi-roam/watch-label.ts";
import { dueWords } from "./later.ts";

export type Job = { agent: AgentRow; row: ScheduleRow };
/** What starts by itself: a job at its time, a thread its owner put off, or an alarm that a failure sets off. */
export type Entry =
  | ({ kind: "job" } & Job)
  | { kind: "later"; agent: AgentRow; at: number | undefined }
  | { kind: "watch"; agent: AgentRow; url: string };
export type Part = {
  heading: string;
  entries: ReadonlyArray<Entry>;
  /** Shown only when asked for: agents' checks on work of their own. */
  isFolded: boolean;
};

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

function entriesOf(agents: ReadonlyArray<AgentRow>, now: number): Array<Entry> {
  const entries: Array<Entry> = [];
  let later = false;
  for (const agent of agents) {
    if (agent.archivedAt !== undefined || agent.access !== undefined) {
      continue;
    }
    later ||= agent.later !== undefined;
    for (const row of agent.schedules ?? []) {
      if (!isOwnWork(agent, row)) {
        entries.push({ kind: "job", agent, row });
      }
    }
    for (const url of agent.watches ?? []) {
      if (isWorkerWatch(url)) {
        entries.push({ kind: "watch", agent, url });
      }
    }
  }
  if (later) {
    const own = agents.filter(
      ({ archivedAt, access }) => archivedAt === undefined && access === undefined,
    );
    for (const node of treeOf(own)) {
      if (node.agent.later !== undefined && isPutOff(node.agent, familyOf(node), now)) {
        entries.push({ kind: "later", agent: node.agent, at: node.agent.later.until });
      }
    }
  }
  return entries;
}

/** The next instant something can change on Scheduled without hearing from the Worker. */
export function nextChange(parts: ReadonlyArray<Part>, now: number): number {
  const today = new Date(now);
  let next = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  for (const { entries } of parts) {
    for (const entry of entries) {
      const at =
        entry.kind === "job" ? missedAt(entry.row) : entry.kind === "later" ? entry.at : undefined;
      if (at !== undefined && at > now) {
        next = Math.min(next, at);
      }
    }
  }
  return next;
}

const PARTS = [
  "Through the day",
  "Every day",
  "Some days",
  "Coming up",
  "When something fails",
  "Agents’ own checks",
] as const;

/** Whether a helper set a job for work of its own: it gave it no name, and it runs once or many times a day. */
const isOwnCheck = ({ agent, row: { name, time } }: Job): boolean =>
  name === undefined &&
  agent.parentId !== undefined &&
  ("once" in time || ("everyMinutes" in time && time.everyMinutes < DAY_MINUTES));

function partOf(entry: Entry): (typeof PARTS)[number] {
  if (entry.kind !== "job") {
    return entry.kind === "watch" ? "When something fails" : "Coming up";
  }
  const { time } = entry.row;
  if (isOwnCheck(entry)) {
    return "Agents’ own checks";
  }
  if ("once" in time) {
    return "Coming up";
  }
  if ("everyMinutes" in time) {
    return time.everyMinutes < DAY_MINUTES
      ? "Through the day"
      : time.everyMinutes === DAY_MINUTES
        ? "Every day"
        : "Some days";
  }
  return time.days === undefined || time.days.length === 7 ? "Every day" : "Some days";
}

/** What puts entries in order: jobs that repeat keep their place whichever of them is next. */
function orderOf(entry: Entry): number {
  if (entry.kind !== "job") {
    return (entry.kind === "later" ? entry.at : undefined) ?? Number.POSITIVE_INFINITY;
  }
  const { time, nextAt } = entry.row;
  if ("once" in time) {
    return nextAt;
  }
  if ("everyMinutes" in time && time.everyMinutes < DAY_MINUTES) {
    return time.everyMinutes;
  }
  const next = new Date(nextAt);
  return next.getHours() * 60 + next.getMinutes();
}

/** The number in the menu, without formatting or ordering the entries. */
export function scheduledCount(agents: ReadonlyArray<AgentRow>, now: number): number {
  return entriesOf(agents, now).filter((entry) => entry.kind !== "job" || !isOwnCheck(entry))
    .length;
}

/** All that starts by itself: first what repeats, then what comes once. A thread at work on its own checks is in the list instead. */
export function timelineOf(agents: ReadonlyArray<AgentRow>, now: number): Array<Part> {
  const parts = Map.groupBy(entriesOf(agents, now), partOf);
  return PARTS.flatMap((heading) => {
    const entries = parts
      .get(heading)
      ?.toSorted(
        (a, b) =>
          Math.sign(orderOf(a) - orderOf(b)) || titleOf(a).title.localeCompare(titleOf(b).title),
      );
    return entries === undefined
      ? []
      : [{ heading, entries, isFolded: heading === "Agents’ own checks" }];
  });
}

// agent-default (not a user rule): 2026-12-29 — a comma sooner than this is part of what comes first, as in "Now, look".
const COMMA_FROM = 20;

/** What instructions begin with, up to the first pause. */
export function gistOf(message: string): string {
  const first = /^.*?(?=[.;:](?:\s|$)| \(|\n|$)/.exec(message.trim())?.[0] ?? message;
  const comma = first.indexOf(", ", COMMA_FROM);
  return comma === -1 ? first : first.slice(0, comma);
}

type Called = { title: string; detail: string | undefined };

/** What an entry is called. A thread that repeats is about what it repeats; what a thread does once is not what it is about. */
export function titleOf(entry: Entry): Called {
  const { agent } = entry;
  switch (entry.kind) {
    case "later":
      return {
        title: agent.name,
        detail:
          entry.at === undefined ? "You put it off until it has news" : "You put it off until then",
      };
    case "watch":
      return { title: watchLabel(entry.url), detail: `Wakes ${agent.name}` };
    case "job": {
      const { name, message, time } = entry.row;
      if ("once" in time) {
        return { title: name ?? gistOf(message), detail: agent.name };
      }
      return name === undefined
        ? { title: agent.name, detail: gistOf(message) }
        : { title: name, detail: undefined };
    }
  }
}

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** When an entry starts, on the reader's clock, and the days that is true of where its heading doesn't say. */
export function whenOf(entry: Entry, now: number): { time: string; days?: string } | undefined {
  if (entry.kind === "watch") {
    return undefined;
  }
  if (entry.kind === "later") {
    return entry.at === undefined
      ? { time: "Later" }
      : { time: clock.format(entry.at), days: dayName(entry.at, now) };
  }
  const { row } = entry;
  if ("once" in row.time) {
    return { time: clock.format(row.nextAt), days: dayName(row.nextAt, now) };
  }
  if ("everyMinutes" in row.time && row.time.everyMinutes < DAY_MINUTES) {
    return { time: spanOf(row.time.everyMinutes).join(" ") };
  }
  const often = oftenWords(row);
  return {
    time: clock.format(row.nextAt),
    ...(often !== undefined && often !== "Every day" && { days: often }),
  };
}

const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function dayName(at: number, now: number): string {
  const today = new Date(now);
  const startOf = (days: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime();
  return at < startOf(1)
    ? "Today"
    : at < startOf(2)
      ? "Tomorrow"
      : at < startOf(7)
        ? shortDay.format(at)
        : date.format(at);
}

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
// A Sunday.
const SUNDAY = Date.UTC(2026, 0, 4);
const WEEKDAYS = "1,2,3,4,5";

/** How often a job runs again. */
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
  const [count, unit] = spanOf(time.everyMinutes);
  return count === 1 ? `Every ${unit === "min" ? "minute" : unit}` : `Every ${count} ${unit}`;
}

function spanOf(minutes: number): [count: number, unit: string] {
  const [count, unit] =
    minutes % DAY_MINUTES === 0
      ? [minutes / DAY_MINUTES, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "min"];
  return [count, count === 1 || unit === "min" ? unit : `${unit}s`];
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
  return day === yesterday.toDateString() ? "yesterday" : `on ${date.format(at)}`;
}

/** What went wrong with a job's last run, if anything did. */
export function amissWords(row: ScheduleRow, now: number): string | undefined {
  if (isMissed(row, now)) {
    return `Did not run ${dayWords(row.nextAt, now)}`;
  }
  return row.isPaused !== true && row.last?.result === "failed"
    ? `Failed ${dayWords(row.last.at, now)}`
    : undefined;
}
