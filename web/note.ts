import type { JsonObject } from "@earendil-works/pi-durable";

type Hear = (kind: string, details?: JsonObject) => void;

let hear: Hear | undefined;

/** Tells the recorder (`recorder.ts`) of something, while it is on. It must not say what anyone wrote. */
export const note: Hear = (kind, details) => hear?.(kind, details);

export function hearNotes(by: Hear | undefined): void {
  hear = by;
}
