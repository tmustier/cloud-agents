/**
 * What the page does one way for one person, where another may want it otherwise. A deployment has those in
 * `web/habits/enabled.ts`, or in the file `CLOUD_AGENTS_HABITS` names when the page is built (`docs/habits.md`).
 */
export type Habits = {
  /** Whether the page, opened on Threads while something waits for its person, goes on to Focus by itself. */
  readonly opensOnFocus: boolean;
  /** How long the page is out of sight before coming back to it counts as opening it again. */
  readonly openedAgainMs: number;
  /** How long its person looks away before what came meanwhile is sorted in as new. */
  readonly lookedAwayMs: number;
  /** How long an answer, an archive or the end of a schedule can be taken back. */
  readonly undoMs: number;
  /** How long a yes to an approval can be taken back, which nothing undoes once it is sent. */
  readonly undoYesMs: number;
};
