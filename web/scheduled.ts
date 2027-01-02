import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyOf, treeOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { isPutOff } from "../clients/pi-roam/shared/later.ts";
import {
  clockOf,
  isMissed,
  isOwnCheck as isHelperCheck,
  isOwnWork,
  runningScript,
} from "../clients/pi-roam/shared/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import { isWorkerWatch, watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { dueWords } from "./later.ts";

export type Job = { agent: AgentRow; row: ScheduleRow };
export type Entry =
  | ({ kind: "job" } & Job)
  | { kind: "later"; agent: AgentRow; at: number | undefined }
  | { kind: "watch"; agent: AgentRow; url: string };
export type Slot = {
  entry: Entry;
  at: number | undefined;
  isOver: boolean;
};
export type PartName = "today" | "tomorrow" | "ahead" | "often" | "fails" | "paused" | "checks";
export type Part = {
  name: PartName;
  heading: string;
  slots: ReadonlyArray<Slot>;
  isFolded: boolean;
};

const DAY_MINUTES = 24 * 60;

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

function startOf(now: number, days: number): number {
  const today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime();
}

function sameClock(at: number, now: number): number {
  const [clockAt, day] = [new Date(at), new Date(now)];
  day.setHours(clockAt.getHours(), clockAt.getMinutes(), 0, 0);
  return day.getTime();
}

export function scheduledCount(agents: ReadonlyArray<AgentRow>, now: number): number {
  return entriesOf(agents, now).filter((entry) => entry.kind !== "job" || !isOwnCheck(entry))
    .length;
}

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

const orderOf = ({ entry, at = Number.POSITIVE_INFINITY }: Slot): number =>
  entry.kind === "job" && "everyMinutes" in entry.row.time && isOften(entry.row)
    ? entry.row.time.everyMinutes
    : at;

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

export type After = { line: Array<Stretch>; timeless: Array<Slot> };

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

export function gistOf(message: string): string {
  const first = /^.*?(?=[.;:](?:\s|$)| \(|\n|$)/.exec(message.trim())?.[0] ?? message;
  const comma = first.indexOf(", ", COMMA_FROM);
  return comma === -1 ? first : first.slice(0, comma);
}

type Called = { title: string; detail: string | undefined };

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

export function whenOf({ entry, at }: Slot, now: number): string | undefined {
  if (at === undefined) {
    return undefined;
  }
  if (entry.kind === "job" && entry.row.isPaused === true) {
    return isOften(entry.row) || "once" in entry.row.time ? undefined : clock.format(at);
  }
  return at < startOf(now, 0) || isDaysAhead({ entry, at }, now)
    ? (Math.abs(at - now) < WEEKDAY_IS_UNAMBIGUOUS_MS ? shortDay : date).format(at)
    : clock.format(at);
}

const WEEKDAY_IS_UNAMBIGUOUS_MS = 6 * DAY_MINUTES * 60_000;

const isDaysAhead = ({ entry, at }: Pick<Slot, "entry" | "at">, now: number): boolean =>
  at !== undefined && at >= startOf(now, 2) && !(entry.kind === "job" && isOften(entry.row));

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

export function countdown(at: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const A_SUNDAY = Date.UTC(2026, 0, 4);
const WEEKDAYS = "1,2,3,4,5";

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
        : days.map((day) => weekday.format(A_SUNDAY + day * DAY_MINUTES * 60_000)).join(", ");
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

export function amissWords(row: ScheduleRow, now: number): string | undefined {
  if (isMissed(row, now)) {
    return `Did not run ${dayWords(row.nextAt, now)}`;
  }
  return row.isPaused !== true && row.last?.result === "failed"
    ? `Failed ${dayWords(row.last.at, now)}`
    : undefined;
}
