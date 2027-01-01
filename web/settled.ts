import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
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
  entries?: ReadonlyArray<Pick<TimelineEntry, "id" | "role">>,
): ReadonlyArray<string> {
  if (newest === undefined || agent?.saidThrough === undefined) {
    return [];
  }
  const last = entries?.at(-1);
  const through =
    last?.role === "summary" && last.id === newest
      ? entries?.findLast((entry) => entry.role !== "summary")?.id
      : newest;
  return agent.saidThrough === through || agent.saidThrough === newest ? (agent.replies ?? []) : [];
}

/** Whether the list has heard of the chat's last answer, and so of what it asks. */
export function isInList(
  agent: Pick<AgentRow, "saidThrough"> | undefined,
  entries: ReadonlyArray<Pick<TimelineEntry, "id" | "role">> | undefined,
): boolean {
  const answer = entries?.findLast((entry) => entry.role === "assistant")?.id ?? 0;
  return agent?.saidThrough !== undefined && agent.saidThrough >= answer;
}
