import type { Looked } from "./focus.ts";

export type FocusPlace = { looked: Looked | undefined; passed: ReadonlyArray<string> };

const KEPT = "focus-place";

export function placeIn(text: string | null): FocusPlace | undefined {
  if (text === null) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || !("looked" in value)) {
      return undefined;
    }
    const { looked } = value;
    const passed = "passed" in value && Array.isArray(value.passed) ? value.passed : [];
    return typeof looked === "object" &&
      looked !== null &&
      "key" in looked &&
      "agentId" in looked &&
      typeof looked.key === "string" &&
      typeof looked.agentId === "string"
      ? {
          looked: { key: looked.key, agentId: looked.agentId },
          passed: passed.filter((one): one is string => typeof one === "string"),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

let now: FocusPlace | undefined;
let kept = placeIn(sessionStorage.getItem(KEPT));
sessionStorage.removeItem(KEPT);

export const keptPlace = (): FocusPlace | undefined => kept;

export function focusIsAt(place: FocusPlace | undefined): void {
  now = place;
  kept = undefined;
}

export function keepPlace(): void {
  if (now?.looked !== undefined) {
    sessionStorage.setItem(KEPT, JSON.stringify(now));
  }
}
