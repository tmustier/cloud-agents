import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyOf, treeOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { isPutOff } from "../clients/pi-roam/shared/later.ts";
import {
  clockOf,
  isMissed,
  isOwnCheck as isHelperCheck,
  runningScript,
} from "../clients/pi-roam/shared/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import { isWorkerWatch, watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { dueWords } from "./later.ts";

export type Job = { agent: AgentRow; row: ScheduleRow };
/** What starts by itself: a job at its time, a thread its owner put off, or an alarm that a failure sets off. */
export type Entry =
  | ({ kind: "job" } & Job)
  | { kind: "later"; agent: AgentRow; at: number | undefined }
  | { kind: "watch"; agent: AgentRow; url: string };
/** An entry with where it stands in time. */
export type Slot = {
  entry: Entry;
  /** When it ran, for one that is over, else when it starts. */
  at: number | undefined;
  /** Whether it ran today and does not start again before tomorrow. */
  isOver: boolean;
};
export type PartName = "today" | "tomorrow" | "ahead" | "often" | "fails" | "paused" | "checks";
export type Part = {
  name: PartName;
  heading: string;
  slots: ReadonlyArray<Slot>;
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
  { name, time, runs, nextAt, isPaused, isCommand }: ScheduleRow,
): boolean {
  if (isCommand === true) {
    return true;
  }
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

const PARTS: ReadonlyArray<{ name: PartName; heading: string }> = [
  { name: "often", heading: "Throughout the day" },
  { name: "today", heading: "Today" },
  { name: "tomorrow", heading: "Tomorrow" },
  { name: "ahead", heading: "Later" },
  { name: "fails", heading: "On failure" },
  { name: "paused", heading: "Paused" },
  { name: "checks", heading: "Agent checks" },
];

const isOwnCheck = ({ agent, row }: Job): boolean => isHelperCheck(agent, row);

const isOften = ({ time }: ScheduleRow): boolean =>
  "everyMinutes" in time && time.everyMinutes < DAY_MINUTES;

/** The start of a day on the reader's clock, so many days from now. */
function startOf(now: number, days: number): number {
  const today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime();
}

/** The time of day of `at`, on the day of `now`. */
function sameClock(at: number, now: number): number {
  const [clockAt, day] = [new Date(at), new Date(now)];
  day.setHours(clockAt.getHours(), clockAt.getMinutes(), 0, 0);
  return day.getTime();
}

/** The number in the menu, without formatting or ordering the entries. */
export function scheduledCount(agents: ReadonlyArray<AgentRow>, now: number): number {
  return entriesOf(agents, now).filter((entry) => entry.kind !== "job" || !isOwnCheck(entry))
    .length;
}

/** One that ran today stays where it was in the day, rather than move on to tomorrow. */
function slotOf(entry: Entry, now: number): Slot {
  if (entry.kind !== "job") {
    return { entry, at: entry.kind === "later" ? entry.at : undefined, isOver: false };
  }
  const { row } = entry;
  const { last, nextAt } = row;
  const isOver =
    !isOften(row) &&
    last !== undefined &&
    last.at >= startOf(now, 0) &&
    nextAt >= startOf(now, 1) &&
    row.isPaused !== true;
  return isOver
    ? { entry, at: Math.min(sameClock(nextAt, now), last.at), isOver }
    : { entry, at: nextAt, isOver };
}

function partOf({ entry, at = Number.POSITIVE_INFINITY }: Slot, now: number): PartName {
  if (entry.kind === "watch") {
    return "fails";
  }
  if (entry.kind === "job") {
    if (isOwnCheck(entry)) {
      return "checks";
    }
    if (entry.row.isPaused === true) {
      return "paused";
    }
    if (isOften(entry.row)) {
      return "often";
    }
  }
  return at < startOf(now, 1) ? "today" : at < startOf(now, 2) ? "tomorrow" : "ahead";
}

/** What puts entries in order: the time, but how often for those that keep changing places by that. */
const orderOf = ({ entry, at = Number.POSITIVE_INFINITY }: Slot): number =>
  entry.kind === "job" && "everyMinutes" in entry.row.time && isOften(entry.row)
    ? entry.row.time.everyMinutes
    : at;

/** All that starts by itself: the day as it goes, the days after it, then what has no one time. A thread at work on its own checks is in the list instead. */
export function timelineOf(agents: ReadonlyArray<AgentRow>, now: number): Array<Part> {
  const parts = Map.groupBy(
    entriesOf(agents, now).map((entry) => slotOf(entry, now)),
    (slot) => partOf(slot, now),
  );
  return PARTS.flatMap(({ name, heading }) => {
    const slots = parts
      .get(name)
      ?.toSorted(
        (a, b) =>
          Math.sign(orderOf(a) - orderOf(b)) ||
          titleOf(a.entry).title.localeCompare(titleOf(b.entry).title),
      );
    return slots === undefined ? [] : [{ name, heading, slots, isFolded: name === "checks" }];
  });
}

/** A place on the line after today: what starts there, the heading of a part, or days that pass with nothing in them. */
export type Stretch =
  | { kind: "slot"; slot: Slot }
  | { kind: "heading"; name: PartName; heading: string; at: number }
  | { kind: "gap"; days: number; at: number };

const dayOf = (at: number): number => {
  const date = new Date(at);
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
};

// agent-default (not a user rule): 2026-12-31 — the line breaks where at least one whole day between two places has nothing in it.
const GAP_DAYS = 2;

/** The line after today, and what is put off with no time. */
export type After = { line: Array<Stretch>; timeless: Array<Slot> };

/** Tomorrow and later along the line of today, from `from`, the last time on it; what has no time comes after the line. */
export function lineAfter(parts: ReadonlyArray<Part>, from: number, now: number): After {
  const line: Array<Stretch> = [];
  const timeless: Array<Slot> = [];
  let last = from;
  for (const { name, heading, slots } of parts) {
    if (name !== "tomorrow" && name !== "ahead") {
      continue;
    }
    const timed = slots.filter(({ at }) => at !== undefined);
    timeless.push(...slots.filter(({ at }) => at === undefined));
    if (timed.length === 0) {
      continue;
    }
    line.push({ kind: "heading", name, heading, at: startOf(now, name === "tomorrow" ? 1 : 2) });
    for (const slot of timed) {
      const at = slot.at ?? last;
      const days = dayOf(at) - dayOf(last);
      if (days >= GAP_DAYS) {
        line.push({ kind: "gap", days, at: startOf(at, 0) });
      }
      line.push({ kind: "slot", slot });
      last = at;
    }
  }
  return { line, timeless };
}

/** How far apart two places on the line are: "3 days", "2 weeks", "4 months". */
export function gapWords(days: number): string {
  const [count, unit] =
    days < 14
      ? [days, "day"]
      : days < 61
        ? [Math.round(days / 7), "week"]
        : [Math.round(days / 30.44), "month"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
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
        detail: entry.at === undefined ? "Saved for later, until there’s news" : "Saved for later",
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

/** When it is, as short as its place on the page allows: the time, or the day where that is a later one. */
export function whenOf({ entry, at }: Slot, now: number): string | undefined {
  if (at === undefined) {
    return undefined;
  }
  if (entry.kind === "job" && entry.row.isPaused === true) {
    return isOften(entry.row) || "once" in entry.row.time ? undefined : clock.format(at);
  }
  return at < startOf(now, 0) || isDaysAhead({ entry, at }, now)
    ? (Math.abs(at - now) < WEEK_MS ? shortDay : date).format(at)
    : clock.format(at);
}

// A week from now has today's weekday.
const WEEK_MS = 6 * DAY_MINUTES * 60_000;

const isDaysAhead = ({ entry, at }: Pick<Slot, "entry" | "at">, now: number): boolean =>
  at !== undefined && at >= startOf(now, 2) && !(entry.kind === "job" && isOften(entry.row));

/** What came of a run that is over. */
function outcomeOf({ last }: ScheduleRow): string {
  switch (last?.result) {
    case "quiet":
      return "Nothing new";
    case "skipped":
      return "Skipped, agent was busy";
    default:
      return "Done";
  }
}

/** The one line under an entry's name, and whether it says that something went wrong. */
export function lineOf(slot: Slot, now: number): { text: string; isAmiss: boolean } | undefined {
  const { entry, at, isOver } = slot;
  const { title, detail } = titleOf(entry);
  const isPaused = entry.kind === "job" && entry.row.isPaused === true;
  const amiss = entry.kind === "job" ? amissWords(entry.row, now) : undefined;
  if (amiss !== undefined) {
    return { text: amiss, isAmiss: true };
  }
  const [first, ...rest] = [
    ...(isDaysAhead(slot, now) && !isPaused ? [clock.format(at)] : []),
    ...(entry.kind === "job"
      ? [
          ...(isOver ? [outcomeOf(entry.row)] : []),
          ...(!isOver && !isPaused && entry.row.startedAt !== undefined
            ? ["Running now"]
            : !isOver && !isPaused && at !== undefined && at <= now
              ? ["Due now"]
              : []),
          oftenWords(entry.row),
        ]
      : []),
    ...(detail === title || isOver ? [] : [detail]),
  ].filter((part) => part !== undefined);
  return first === undefined
    ? undefined
    : {
        text: [
          first,
          ...rest.map((part) => part.replace(/^(?:Every|Weekdays|Saved)\b/, lower)),
        ].join(" · "),
        isAmiss: false,
      };
}

const lower = (words: string) => words.toLowerCase();

/** How long until `at`, for a countdown: "12 min", "1 h 14 min" or "5 h". */
export function countdown(at: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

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
  if (isMissed(row, now)) {
    return "Missed";
  }
  if (row.startedAt !== undefined) {
    return "Running";
  }
  if (nextAt <= now) {
    return "Due";
  }
  const minutes = Math.max(1, Math.round((nextAt - now) / 60_000));
  return minutes < 60 ? `in ${minutes} min` : dueWords(nextAt, now);
}

// agent-default (not a user rule): 2026-12-31 — a script that is done sooner is only a look, which a list would flash up.
const LONG_SCRIPT_MS = 60_000;

/** What an agent at rest does about work it is in the middle of: runs a script, or looks again at some time. */
export function lookWords(rows: ReadonlyArray<ScheduleRow>, now: number): string | undefined {
  const script = runningScript(rows);
  if (script !== undefined && now - script.startedAt >= LONG_SCRIPT_MS) {
    return `Running a script since ${clockOf(script.startedAt, now)}`;
  }
  const next = rows.toSorted((a, b) => a.nextAt - b.nextAt)[0];
  if (next === undefined) {
    return undefined;
  }
  return next.nextAt <= now ? "Checking again now" : `Checks again ${nextWords(next, now)}`;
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
