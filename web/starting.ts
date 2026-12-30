import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { withoutMarks } from "../src/image-marks.ts";

/** `requestId` is what the list will have the agent under, once the page has made it. */
export type Start = {
  readonly row: AgentRow;
  readonly requestId?: string;
  /** Why it is not on its way yet, and by which key it can be taken back. */
  readonly waits?: { readonly why: string; readonly key: string };
};

/** The first ids of agents whose task was spoken to the cloud, which marks their rows from the start. */
const spoken = new Set<string>();

const PREFIX = "starting-";

let starts: ReadonlyArray<Start> = [];
/** By the id the Worker gave an agent, the one its row had before. */
const firstIds = new Map<string, string>();
const changes = new EventTarget();

function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

function show(next: ReadonlyArray<Start>): void {
  starts = next;
  changes.dispatchEvent(new Event("change"));
}

/** Whether `id` stands for an agent that the Worker has not confirmed yet. */
export const isStarting = (id: string): boolean => id.startsWith(PREFIX);

/** The same for an agent's row before and after the Worker named it. */
export const rowIdOf = (id: string): string => firstIds.get(id) ?? id;

/** Whether the cloud took this agent's task to the list. */
export const isSpoken = (id: string): boolean => spoken.has(rowIdOf(id));

const confirmed = new Map<string, string>();

function confirm(startingId: string, id: string): void {
  if (confirmed.has(startingId)) {
    return;
  }
  confirmed.set(startingId, id);
  if (firstIds.has(id)) {
    show(starts.filter((one) => one.row.id !== startingId));
    return;
  }
  firstIds.set(id, startingId);
  show(
    starts.map((one) =>
      one.row.id === startingId
        ? {
            row: { ...one.row, id },
            requestId: one.requestId,
          }
        : one,
    ),
  );
}

/** Shows an agent in the list before the Worker has answered. */
export function beginStart(
  { task, ...of }: Pick<AgentRow, "task" | "model" | "project" | "repo" | "target">,
  bySpeech = false,
) {
  const now = Date.now();
  const id = PREFIX + crypto.randomUUID();
  const row: AgentRow = {
    ...of,
    id,
    name: withoutMarks(task),
    task,
    status: "running",
    pendingApprovals: 0,
    usageCost: 0,
    createdAt: now,
    updatedAt: now,
  };
  if (bySpeech) {
    spoken.add(id);
  }
  show([{ row }, ...starts]);
  return {
    id,
    say: (words: string) =>
      show(
        starts.map((one) =>
          one.row.id === id ? { ...one, row: { ...one.row, name: words, task: words } } : one,
        ),
      ),
    asked: (requestId: string) =>
      show(starts.map((one) => (one.row.id === id ? { ...one, requestId } : one))),
    waits: (why: string, key: string) =>
      show(starts.map((one) => (one.row.id === id ? { ...one, waits: { why, key } } : one))),
    confirm: (agent: string) => confirm(id, agent),
    fail: () => show(starts.filter((one) => one.row.id !== id)),
    /** The agent, once the Worker's answer or the list has named it. */
    agent: () => confirmed.get(id),
  };
}

const listedAs = (
  { row, requestId }: Start,
  listed: ReadonlyArray<AgentRow>,
): AgentRow | undefined =>
  listed.find(
    (one) => one.id === row.id || (requestId !== undefined && one.requestId === requestId),
  );

const unnamed = (row: AgentRow) => row.name.trim() === "";

/** The rows to show, including agents still starting, with a label for any blank names. */
export function withStarting(
  listed: ReadonlyArray<AgentRow>,
  starting: ReadonlyArray<Start>,
): ReadonlyArray<AgentRow> {
  const missing = starting.filter((one) => listedAs(one, listed) === undefined);
  const rows = missing.length === 0 ? listed : [...missing.map(({ row }) => row), ...listed];
  return rows.some(unnamed)
    ? rows.map((row) => (unnamed(row) ? { ...row, name: "Unnamed agent" } : row))
    : rows;
}

export function useWithStarting(
  listed: ReadonlyArray<AgentRow> | undefined,
): ReadonlyArray<AgentRow> | undefined {
  const starting = useSyncExternalStore(listen, () => starts);
  useEffect(() => {
    const arrived = new Set<string>();
    for (const one of starting) {
      const agent = listedAs(one, listed ?? []);
      if (agent !== undefined) {
        arrived.add(agent.id);
        if (isStarting(one.row.id)) {
          confirm(one.row.id, agent.id);
        }
      }
    }
    if (arrived.size > 0) {
      show(starts.filter(({ row }) => !arrived.has(row.id)));
    }
  }, [listed, starting]);
  return useMemo(
    () => (listed === undefined ? undefined : withStarting(listed, starting)),
    [listed, starting],
  );
}

/** Why the agent under `id` waits to be started, if it does. */
export const useStartWaits = (id: string): Start["waits"] =>
  useSyncExternalStore(listen, () => starts.find(({ row }) => row.id === id)?.waits);

/** Where the address of a chat that was still starting leads by now; undefined while it starts, and for any other chat. */
export function useStartedPath(id: string | undefined): string | undefined {
  return useSyncExternalStore(listen, () => {
    if (id === undefined || !isStarting(id)) {
      return undefined;
    }
    const agent = confirmed.get(id);
    if (agent !== undefined) {
      return `/a/${agent}`;
    }
    return starts.some(({ row }) => row.id === id) ? undefined : "/";
  });
}
