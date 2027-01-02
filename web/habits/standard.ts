import type { Habits } from "./habits.ts";

export const STANDARD: Habits = {
  // Its owner's pick on being asked where the page opens: "Focus if needed".
  opensOnFocus: true,
  // Its owner's pick on being asked where the newest thread belongs, in Threads and in Search: "Bottom in both".
  newestAtFoot: true,
  // agent-default (not a user rule): 2026-12-29
  openedAgainMs: 10 * 60_000,
  // agent-default (not a user rule): 2026-12-30 — he agreed to two minutes: 56 of 74 absences that day were shorter.
  lookedAwayMs: 2 * 60_000,
  // agent-default (not a user rule): 2026-12-27
  undoMs: 5000,
  // agent-default (not a user rule): 2026-12-27
  undoYesMs: 10_000,
};
