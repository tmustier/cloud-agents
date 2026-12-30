import { isPersonEntry, startsCleanTurn } from "./timeline.ts";
import type { TimelineEntry } from "./timeline.ts";

/** Context from before a loaded timeline window: the opening message and any cut-off turn's prompt. */
export type EarlierContext = {
  opening?: TimelineEntry;
  prompt?: TimelineEntry;
  beforePrompt?: number;
};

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
  if (firstLoaded === undefined || !startsCleanTurn(firstLoaded)) {
    for await (const entry of fromEarlierBack) {
      if (prompt !== undefined) {
        beforePrompt = entry.id;
        break;
      }
      if (isPersonEntry(entry, isHelper)) {
        prompt = entry;
      } else if (startsCleanTurn(entry)) {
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
  if (firstLoaded === undefined || !startsCleanTurn(firstLoaded)) {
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
      } else if (startsCleanTurn(entry)) {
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
