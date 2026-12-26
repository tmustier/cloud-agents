import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { TimelineEntry, TimelineLive } from "../src/timeline.ts";

/** The newest entry of a chat that is at rest and up to date; undefined while more may come or be missing. */
export function settledEntry(
  known: { readonly entries: ReadonlyArray<Pick<TimelineEntry, "id">> } | undefined,
  live: Pick<TimelineLive, "busy" | "queued"> | undefined,
  isCutOff: boolean,
): number | undefined {
  return isCutOff || live === undefined || live.busy || live.queued.length > 0
    ? undefined
    : known?.entries.at(-1)?.id;
}

/** The replies to what the chat shows last. The list is older or newer than the chat at times. */
export function repliesAt(
  newest: number | undefined,
  agent: Pick<AgentRow, "replies" | "saidThrough"> | undefined,
): ReadonlyArray<string> {
  return newest !== undefined && agent?.saidThrough === newest ? (agent.replies ?? []) : [];
}
