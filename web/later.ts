const DAY_MS = 24 * 3_600_000;

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

/** A time to come, as short as it stays clear: "18:00", "Tue 08:00" or "27 Jan". */
export function dueWords(at: number, now: number): string {
  if (new Date(at).toDateString() === new Date(now).toDateString()) {
    return clock.format(at);
  }
  // A week from now has today's weekday.
  return at - now < 6 * DAY_MS ? `${weekday.format(at)} ${clock.format(at)}` : date.format(at);
}

/** The same for a day that has a name beside it: always with its hour. */
export const hourWords = (at: number, now: number): string =>
  new Date(at).toDateString() === new Date(now).toDateString()
    ? clock.format(at)
    : `${weekday.format(at)} ${clock.format(at)}`;

function onDay(now: number, days: number, hour: number): number {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour).getTime();
}

// agent-default (not a user rule): 2026-12-27 — the times on offer: a morning, an evening, and how close to one it is left out.
const MORNING = 8;
const EVENING = 18;
const TOO_SOON_MS = 3_600_000;
// agent-default (not a user rule): 2026-12-31 — how long "in a while" is, to the next quarter of an hour.
const WHILE_HOURS = 3;
const QUARTER_MS = 900_000;

export type Until = {
  readonly name: "while" | "morning" | "evening" | "tomorrow" | "week";
  readonly label: string;
  readonly at: number;
};

/** The times an agent can be put off to in one press, on this device's clock. */
export function untilChoices(now: number): Array<Until> {
  const daysToMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const named: ReadonlyArray<Until> = [
    { name: "morning", label: "This morning", at: onDay(now, 0, MORNING) },
    { name: "evening", label: "This evening", at: onDay(now, 0, EVENING) },
    { name: "tomorrow", label: "Tomorrow", at: onDay(now, 1, MORNING) },
    { name: "week", label: "Next week", at: onDay(now, daysToMonday, MORNING) },
  ];
  const later = named.filter(
    ({ at }, index) =>
      at - now > TOO_SOON_MS && !named.slice(0, index).some((other) => other.at === at),
  );
  const soon = Math.ceil((now + WHILE_HOURS * 3_600_000) / QUARTER_MS) * QUARTER_MS;
  const isInDay = soon > onDay(now, 0, MORNING) && soon < onDay(now, 1, 0);
  const isOwn = later.every(({ at }) => Math.abs(at - soon) >= TOO_SOON_MS);
  return isInDay && isOwn
    ? [...later, { name: "while" as const, label: `In ${WHILE_HOURS} hours`, at: soon }].toSorted(
        (a, b) => a.at - b.at,
      )
    : later;
}

/** The next morning, on this device's clock. */
export const nextMorning = (now: number): number => onDay(now, 1, MORNING);

/** A time as a field for one takes it, on this device's clock. */
export function fieldTime(at: number): string {
  const day = new Date(at);
  return new Date(at - day.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
