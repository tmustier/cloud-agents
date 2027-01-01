const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** The time of day, with its date when that is not today. */
export function timeOf(at: number): string {
  const isToday = new Date(at).toDateString() === new Date().toDateString();
  return (isToday ? clock : dayAndClock).format(at);
}

const dayBoundsCache = new WeakMap<Date, { today: number; yesterday: number; week: number }>();

function dayBounds(now: Date) {
  const cached = dayBoundsCache.get(now);
  if (cached !== undefined) {
    return cached;
  }
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const bounds = {
    today: new Date(y, m, d).getTime(),
    yesterday: new Date(y, m, d - 1).getTime(),
    week: new Date(y, m, d - 7).getTime(),
  };
  dayBoundsCache.set(now, bounds);
  return bounds;
}

/** The heading that something from `at` goes under. */
export function dayOf(at: number, now: Date): string {
  const { today, yesterday, week } = dayBounds(now);
  return at >= today
    ? "Today"
    : at >= yesterday
      ? "Yesterday"
      : at >= week
        ? "Last 7 days"
        : month.format(at);
}
