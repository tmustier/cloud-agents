import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

/**
 * A message its owner has not sent yet, as the page's message box holds it: text, and between it the chips for
 * files, quotes and comments. The Worker keeps it so that no device has to.
 */
export type Draft = { message: Array<string | JsonObject>; at: number };

// agent-default (not a user rule): 2026-12-26 — far above any message, and little for an owner's storage.
const MOST_BYTES = 200_000;

/** The agent a draft is for, or `new` for the one that would start an agent. */
export const isDraftKey = (key: string): boolean => /^[\w-]{1,100}$/.test(key);

/** What the page sent to keep; undefined when it is not a draft or too long to be one. */
export function parseDraft(body: JsonObject): Draft | undefined {
  const { message, at } = body;
  if (!Array.isArray(message) || typeof at !== "number" || !Number.isFinite(at)) {
    return undefined;
  }
  const parts = message.filter((part) => typeof part === "string" || isJsonObject(part));
  return parts.length === message.length && JSON.stringify(parts).length <= MOST_BYTES
    ? { message: parts, at }
    : undefined;
}
