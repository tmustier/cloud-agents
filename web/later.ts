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

function onDay(now: number, days: number, hour: number): number {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour).getTime();
}

// agent-default (not a user rule): 2026-12-27 — the times on offer: a morning, an evening, and how close to one it is left out.
const MORNING = 8;
const EVENING = 18;
const TOO_SOON_MS = 3_600_000;

export type Until = { readonly label: string; readonly at: number };

/** The times an agent can be put off to in one press, on this device's clock. */
export function untilChoices(now: number): Array<Until> {
  const daysToMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const choices = [
    { label: "This morning", at: onDay(now, 0, MORNING) },
    { label: "This evening", at: onDay(now, 0, EVENING) },
    { label: "Tomorrow", at: onDay(now, 1, MORNING) },
    { label: "Next week", at: onDay(now, daysToMonday, MORNING) },
  ];
  return choices.filter(
    ({ at }, index) =>
      at - now > TOO_SOON_MS && !choices.slice(0, index).some((other) => other.at === at),
  );
}

/** The next morning, on this device's clock. */
export const nextMorning = (now: number): number => onDay(now, 1, MORNING);

/** A time as a field for one takes it, on this device's clock. */
export function fieldTime(at: number): string {
  const day = new Date(at);
  return new Date(at - day.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
