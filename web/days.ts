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

/** The heading that something from `at` goes under. */
export function dayOf(at: number, now: Date): string {
  const startOf = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
  return at >= startOf(0)
    ? "Today"
    : at >= startOf(-1)
      ? "Yesterday"
      : at >= startOf(-7)
        ? "Last 7 days"
        : month.format(at);
}
