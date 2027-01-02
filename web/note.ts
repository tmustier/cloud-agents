import type { JsonObject } from "@earendil-works/pi-durable";

type Hear = (kind: string, details?: JsonObject) => void;

let hear: Hear | undefined;

// Recorded details hold no text, labels or names: docs/product-description/global/settings.md.
export const note: Hear = (kind, details) => hear?.(kind, details);

export function hearNotes(by: Hear | undefined): void {
  hear = by;
}
