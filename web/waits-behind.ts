const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What waits behind a decision, counted by kind: agents' results, schedules' wakes, and messages. */
export function kindsOf(rows: ReadonlyArray<{ kind: string; from?: unknown }>): string {
  const results = rows.filter(({ kind }) => kind === "report").length;
  const schedules = rows.filter(({ kind, from }) => kind === "event" && from === "Schedule").length;
  const messages = rows.length - results - schedules;
  return [
    ...(results > 0 ? [counted(results, "result")] : []),
    ...(schedules > 0 ? [counted(schedules, "schedule")] : []),
    ...(messages > 0 ? [counted(messages, "message")] : []),
  ].join(", ");
}
