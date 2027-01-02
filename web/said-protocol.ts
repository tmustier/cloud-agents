import type { SaidSegment } from "./said-texts.ts";

/** What the page asks of `said-worker.ts`. */
export type SaidAsk =
  /** Loads all stored binary segments from IndexedDB and transfers them to the page. */
  | { kind: "boot" }
  /** Returns the latest stored message id without loading segments. */
  | { kind: "through" }
  /** Indexes a `SaidPage` of what came after message `after`, persists it, and transfers the new segment. */
  | { kind: "add"; after: number | undefined; page: string };

/** One answer to each request, in the order they were asked. */
export type SaidAnswer =
  | { kind: "snapshot"; segments: Array<SaidSegment>; through: number | undefined }
  | { kind: "through"; through: number | undefined }
  | {
      kind: "delta";
      segment: SaidSegment | undefined;
      compacted?: SaidSegment | undefined;
      through: number | undefined;
      more: boolean;
    }
  | { kind: "failed"; why: string };
