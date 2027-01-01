import type { Found } from "../src/said.ts";

/** What the page asks of `said-worker.ts`. */
export type SaidAsk =
  /** The last message on the device. */
  | { kind: "through" }
  /** Has all of it in memory, so that a search finds it there. */
  | { kind: "load" }
  /** Keeps a `SaidPage` of what came after message `after`. */
  | { kind: "add"; after: number | undefined; page: string }
  | { kind: "search"; query: string };

/** The last message it has now, and whether the server has more. */
export type SaidThrough = { through: number | undefined; more: boolean };
/** One answer to each, in the order they were asked. */
export type SaidAnswer =
  | { kind: "done"; value: SaidThrough | Array<Found> | undefined }
  | { kind: "failed"; why: string };
