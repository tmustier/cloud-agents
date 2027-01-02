import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { TimelineEntry, TimelineLive } from "../src/timeline.ts";

export function settledEntry(
  known: { readonly entries: ReadonlyArray<Pick<TimelineEntry, "id">> } | undefined,
  live: Pick<TimelineLive, "busy" | "queued"> | undefined,
  isCutOff: boolean,
): number | undefined {
  return isCutOff || live === undefined || live.busy || live.queued.length > 0
    ? undefined
    : known?.entries.at(-1)?.id;
}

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

export function isInList(
  agent: Pick<AgentRow, "saidThrough"> | undefined,
  entries: ReadonlyArray<Pick<TimelineEntry, "id" | "role">> | undefined,
): boolean {
  const answer = entries?.findLast((entry) => entry.role === "assistant")?.id ?? 0;
  return agent?.saidThrough !== undefined && agent.saidThrough >= answer;
}
