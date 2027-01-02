import type { SaidSegment } from "./said-texts.ts";

export type SaidAsk =
  | { kind: "boot" }
  | { kind: "through" }
  | { kind: "add"; after: number | undefined; page: string };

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
