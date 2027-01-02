import type { JsonObject } from "@earendil-works/pi-durable";
import type { JsonValue } from "./parse";
import { isJsonObject } from "./parse";

export type Draft = { message: Array<string | JsonObject>; at: number };

// agent-default (not a user rule): 2026-12-26 — far above any message, and little for an owner's storage.
const MOST_BYTES = 200_000;

export const isDraftKey = (key: string): boolean => /^[\w-]{1,100}$/.test(key);

export function parseDraft(body: JsonObject): Draft | undefined {
  const { at } = body;
  const message = partsOf(body);
  return message !== undefined && typeof at === "number" && Number.isFinite(at)
    ? { message, at }
    : undefined;
}

function partsOf({ message }: JsonObject) {
  if (!Array.isArray(message)) {
    return undefined;
  }
  const parts = message.filter((part) => typeof part === "string" || isJsonObject(part));
  return parts.length === message.length && JSON.stringify(parts).length <= MOST_BYTES
    ? parts
    : undefined;
}

export const isRevision = (value: JsonValue | undefined): value is string =>
  typeof value === "string" && (value === "" || /^[\da-f-]{36}$/.test(value));

// agent-default (not a user rule): 2027-01-01 — how many unanswered saves one edit replaces at most, as many as the page remembers.
const MOST_REPLACED = 200;

export function draftEdit(body: JsonObject) {
  const { base, revision, replaces = [] } = body;
  const message = partsOf(body);
  if (
    message === undefined ||
    !isRevision(base) ||
    !isRevision(revision) ||
    !revision ||
    base === revision ||
    !Array.isArray(replaces) ||
    replaces.length > MOST_REPLACED
  ) {
    return undefined;
  }
  const replaced = replaces.filter(isRevision).filter((one) => one !== "" && one !== revision);
  return replaced.length < replaces.length
    ? undefined
    : { base, revision, message: JSON.stringify(message), replaces: replaced };
}
