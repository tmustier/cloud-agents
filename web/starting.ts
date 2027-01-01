import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { withoutMarks } from "../src/image-marks.ts";
import { onDeparture } from "./owner.ts";

/** Why a start is not on its way, and by which key it can be taken back. One that `isRefused` goes again only when its owner says so. */
export type Waits = { readonly why: string; readonly key: string; readonly isRefused?: true };

/** `requestId` is what the list will have the agent under, once the page has made it. */
export type Start = {
  readonly row: AgentRow;
  readonly requestId?: string;
  readonly waits?: Waits;
};

export type StartPhase =
  | {
      readonly state: "pending";
      readonly id: string;
      readonly row: AgentRow;
      readonly spoken: boolean;
      readonly requestId?: string;
      readonly waits?: Waits;
    }
  | {
      readonly state: "confirmed";
      readonly id: string;
      readonly agentId: string;
      readonly row: AgentRow;
      readonly spoken: boolean;
      readonly requestId?: string;
      readonly listed: boolean;
    }
  | {
      readonly state: "failed";
      readonly id: string;
    };

const PREFIX = "starting-";

/** Provisional start records in newest-first order. */
let entries = new Map<string, StartPhase>();
/** By the id the Worker gave an agent, the one its row had before. */
const firstIds = new Map<string, string>();
let starts: ReadonlyArray<Start> = [];
const changes = new EventTarget();

function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

function visibleOf(all: ReadonlyMap<string, StartPhase>): ReadonlyArray<Start> {
  const rows: Array<Start> = [];
  for (const entry of all.values()) {
    if (entry.state === "pending") {
      rows.push({
        row: entry.row,
        ...(entry.requestId !== undefined && { requestId: entry.requestId }),
        ...(entry.waits !== undefined && { waits: entry.waits }),
      });
    } else if (entry.state === "confirmed" && !entry.listed) {
      rows.push({
        row: entry.row,
        ...(entry.requestId !== undefined && { requestId: entry.requestId }),
      });
    }
  }
  return rows;
}

function publish(): void {
  starts = visibleOf(entries);
  changes.dispatchEvent(new Event("change"));
}

onDeparture(() => {
  entries.clear();
  firstIds.clear();
  publish();
});

/** Whether `id` stands for an agent that the Worker has not confirmed yet. */
export const isStarting = (id: string): boolean => id.startsWith(PREFIX);

/** The same for an agent's row before and after the Worker named it. */
export const rowIdOf = (id: string): string => firstIds.get(id) ?? id;

/** Whether the cloud took this agent's task to the list. */
export const isSpoken = (id: string): boolean => {
  const entry = entries.get(rowIdOf(id));
  return entry !== undefined && entry.state !== "failed" && entry.spoken;
};

/** The current lifecycle phase of a provisional start. */
export const startPhaseOf = (id: string): StartPhase | undefined => entries.get(id);

function updatePending(
  id: string,
  change: (entry: Extract<StartPhase, { state: "pending" }>) => StartPhase,
): void {
  const current = entries.get(id);
  if (current?.state !== "pending") {
    return;
  }
  entries.set(id, change(current));
  publish();
}

let started: (key: string) => void = () => {};

/** Has `hear` told of what was refused and is in the list all the same, as when only the answer failed. */
export function hearStarted(hear: (key: string) => void): void {
  started = hear;
}

function confirm(startingId: string, id: string): void {
  const current = entries.get(startingId);
  if (current?.state !== "pending") {
    return;
  }
  if (current.waits?.isRefused === true) {
    started(current.waits.key);
  }
  const alreadyKnown = firstIds.has(id);
  if (!alreadyKnown) {
    firstIds.set(id, startingId);
  }
  entries.set(startingId, {
    state: "confirmed",
    id: startingId,
    agentId: id,
    row: { ...current.row, id },
    spoken: current.spoken,
    ...(current.requestId !== undefined && { requestId: current.requestId }),
    listed: alreadyKnown,
  });
  publish();
}

function fail(startingId: string): void {
  const current = entries.get(startingId);
  if (current?.state !== "pending") {
    return;
  }
  entries.set(startingId, { state: "failed", id: startingId });
  publish();
}

/** Shows an agent in the list before the Worker has answered. */
export function beginStart(
  { task, ...of }: Pick<AgentRow, "task" | "model" | "project" | "repo" | "target">,
  bySpeech = false,
  now = Date.now(),
) {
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
  const next = new Map<string, StartPhase>([[id, { state: "pending", id, row, spoken: bySpeech }]]);
  for (const [key, value] of entries) {
    next.set(key, value);
  }
  entries = next;
  publish();
  return {
    id,
    say: (words: string) =>
      updatePending(id, (one) => ({ ...one, row: { ...one.row, name: words, task: words } })),
    asked: (requestId: string) => updatePending(id, (one) => ({ ...one, requestId })),
    waits: (why: string | undefined, key: string) =>
      updatePending(id, ({ waits: _, ...one }) =>
        why === undefined ? one : { ...one, waits: { why, key } },
      ),
    /** It needs its owner from now on, as an agent does that failed. */
    refused: (why: string, key: string) =>
      updatePending(id, (one) => ({
        ...one,
        waits: { why, key, isRefused: true },
        row: {
          ...one.row,
          status: "failed",
          needsYou: "failure",
          needsAt: Date.now(),
          activity: why,
        },
      })),
    again: () =>
      updatePending(id, ({ waits: _, ...one }) => {
        const { needsYou: _needs, needsAt: _at, activity: _why, ...sent } = one.row;
        return { ...one, row: { ...sent, status: "running" } };
      }),
    confirm: (agent: string) => confirm(id, agent),
    fail: () => fail(id),
    /** The agent, once the Worker's answer or the list has named it. */
    agent: (): string | undefined => {
      const current = entries.get(id);
      return current?.state === "confirmed" ? current.agentId : undefined;
    },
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

/** The starts that the list shows by now. */
export const visibleStarts = (): ReadonlyArray<Start> => starts;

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
      let changed = false;
      for (const [key, entry] of entries) {
        if (entry.state === "confirmed" && !entry.listed && arrived.has(entry.agentId)) {
          entries.set(key, { ...entry, listed: true });
          changed = true;
        }
      }
      if (changed) {
        publish();
      }
    }
  }, [listed, starting]);
  return useMemo(
    () => (listed === undefined ? undefined : withStarting(listed, starting)),
    [listed, starting],
  );
}

/** Why the agent under `id` waits to be started, if it does. */
export const useStartWaits = (id: string): Start["waits"] =>
  useSyncExternalStore(listen, () => {
    const entry = entries.get(id);
    return entry?.state === "pending" ? entry.waits : undefined;
  });

/** Where the address of a chat that was still starting leads by now; undefined while it starts, and for any other chat. */
export function useStartedPath(id: string | undefined): string | undefined {
  return useSyncExternalStore(listen, () => {
    if (id === undefined || !isStarting(id)) {
      return undefined;
    }
    const entry = entries.get(id);
    if (entry?.state === "confirmed") {
      return `/a/${entry.agentId}`;
    }
    return entry?.state === "pending" ? undefined : "/";
  });
}
