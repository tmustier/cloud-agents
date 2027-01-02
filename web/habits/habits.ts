/**
 * Behaviour of the page that suits one person and may not suit another. A deployment sets these in
 * `web/habits/enabled.ts`, or in the file `CLOUD_AGENTS_HABITS` names when the page is built (`docs/habits.md`).
 */
export type Habits = {
  /** Whether the page, opened on Threads while something needs the user, switches to Focus automatically. */
  readonly opensOnFocus: boolean;
  /** Whether a phone lists the newest thread at the foot of Threads and of Search, where a thumb is, and the rest above it. */
  readonly newestAtFoot: boolean;
  /** How long the page is hidden before returning to it counts as opening it again. */
  readonly openedAgainMs: number;
  /** How long the user is away before what arrived meanwhile is sorted in as new. */
  readonly lookedAwayMs: number;
  /** How long an answer, an archive or the end of a schedule can be undone. */
  readonly undoMs: number;
  /** How long an approval can be undone, which is impossible once it is sent. */
  readonly undoYesMs: number;
};
