const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });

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
