import type { TimelineEntry } from "./timeline.ts";

/** Context from before a loaded timeline window: the opening message and any cut-off turn's prompt. */
export type EarlierContext = {
  opening?: TimelineEntry;
  prompt?: TimelineEntry;
  beforePrompt?: number;
};

/** Whether `entry` is a message from a person (or from the parent agent for a helper). */
export const isPersonEntry = (entry: TimelineEntry, isHelper: boolean): boolean =>
  entry.role === "user" &&
  (entry.source === undefined || entry.source === "user" || (isHelper && entry.source === "agent"));

/** Whether `entry` begins a standalone turn, so nothing before it prompted the work that follows. */
export const startsCleanTurn = (entry: TimelineEntry, isHelper: boolean): boolean =>
  isPersonEntry(entry, isHelper) ||
  (entry.role === "user" &&
    (entry.source === "schedule" || entry.source === "webhook" || entry.source === "agent"));

/**
 * Finds the chat's opening message and (when `firstLoaded` sits mid-turn) the message that prompted that turn,
 * reading only as far from either end as needed.
 */
export async function earlierContext(
  firstLoaded: TimelineEntry | undefined,
  earlier: number,
  isHelper: boolean,
  fromStart: AsyncIterable<TimelineEntry>,
  fromEarlierBack: AsyncIterable<TimelineEntry>,
): Promise<EarlierContext> {
  let prompt: TimelineEntry | undefined;
  let beforePrompt: number | undefined;
  if (firstLoaded === undefined || !startsCleanTurn(firstLoaded, isHelper)) {
    for await (const entry of fromEarlierBack) {
      if (prompt !== undefined) {
        beforePrompt = entry.id;
        break;
      }
      if (isPersonEntry(entry, isHelper)) {
        prompt = entry;
      } else if (startsCleanTurn(entry, isHelper)) {
        break;
      }
    }
  }
  let opening: TimelineEntry | undefined;
  if (prompt === undefined || beforePrompt !== undefined) {
    for await (const entry of fromStart) {
      if (entry.id > earlier) {
        break;
      }
      if (isPersonEntry(entry, isHelper)) {
        opening = entry.id === prompt?.id ? undefined : entry;
        break;
      }
    }
  }
  return {
    ...(opening !== undefined && { opening }),
    ...(prompt !== undefined && { prompt }),
    ...(beforePrompt !== undefined && { beforePrompt }),
  };
}

/** Synchronous `earlierContext` for in-memory older entries (oldest first, all `id <= earlier`). */
export function earlierContextOf(
  older: ReadonlyArray<TimelineEntry>,
  firstLoaded: TimelineEntry | undefined,
  isHelper: boolean,
): EarlierContext {
  let prompt: TimelineEntry | undefined;
  let beforePrompt: number | undefined;
  if (firstLoaded === undefined || !startsCleanTurn(firstLoaded, isHelper)) {
    for (let index = older.length - 1; index >= 0; index -= 1) {
      const entry = older[index];
      if (entry === undefined) {
        continue;
      }
      if (prompt !== undefined) {
        beforePrompt = entry.id;
        break;
      }
      if (isPersonEntry(entry, isHelper)) {
        prompt = entry;
      } else if (startsCleanTurn(entry, isHelper)) {
        break;
      }
    }
  }
  const firstPerson =
    prompt !== undefined && beforePrompt === undefined
      ? undefined
      : older.find((entry) => isPersonEntry(entry, isHelper));
  const opening = firstPerson?.id === prompt?.id ? undefined : firstPerson;
  return {
    ...(opening !== undefined && { opening }),
    ...(prompt !== undefined && { prompt }),
    ...(beforePrompt !== undefined && { beforePrompt }),
  };
}
