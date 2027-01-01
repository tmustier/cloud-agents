import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

/** Something that happened in the page: when, what, at which address, and what was measured. */
export type AppEvent = [at: number, kind: string, path: string, details?: JsonObject];

/**
 * What a page sends at once, the `n`th of its visit, which a page that heard no answer sends again. A visit is one
 * opening of the page; a device keeps its name between them. `build` is the page's own script.
 */
export type AppBatch = {
  visit: string;
  n: number;
  device: string;
  build: string;
  events: Array<AppEvent>;
};

// agent-default (not a user rule): 2026-12-30 — what one batch may hold; a page sends about 50,000 characters at most.
const MAX_BATCH_CHARS = 400_000;
const MAX_WORD_CHARS = 100;
const MAX_PATH_CHARS = 300;

const areWords = (values: Array<string>, most = MAX_WORD_CHARS) =>
  values.every(({ length }) => length <= most);

function eventOf(value: unknown): AppEvent | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts: ReadonlyArray<unknown> = value;
  const [at, kind, path, details] = parts;
  if (
    typeof at !== "number" ||
    typeof kind !== "string" ||
    typeof path !== "string" ||
    !areWords([kind]) ||
    !areWords([path], MAX_PATH_CHARS)
  ) {
    return undefined;
  }
  return isJsonObject(details) ? [at, kind, path, details] : [at, kind, path];
}

const eventsIn = (values: ReadonlyArray<unknown>): Array<AppEvent> =>
  values.flatMap((value) => {
    const event = eventOf(value);
    return event === undefined ? [] : [event];
  });

/** The batch in `text`, or undefined when it is too large or not one. An event that is none is left out. */
export function parseAppBatch(text: string): AppBatch | undefined {
  if (text.length > MAX_BATCH_CHARS) {
    return undefined;
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isJsonObject(body)) {
    return undefined;
  }
  const { visit, n, device, build, events } = body;
  if (
    typeof visit !== "string" ||
    typeof n !== "number" ||
    typeof device !== "string" ||
    typeof build !== "string" ||
    !areWords([visit, device, build]) ||
    !Array.isArray(events)
  ) {
    return undefined;
  }
  return {
    visit,
    n,
    device,
    build,
    events: eventsIn(events),
  };
}

/** The events of a batch as it was kept. */
export function readAppEvents(text: string): Array<AppEvent> {
  const events: unknown = JSON.parse(text);
  return Array.isArray(events) ? eventsIn(events) : [];
}
