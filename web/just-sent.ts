import { useMemo, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { SentPart } from "../src/say.ts";
import { api } from "./api.ts";
import { letGo, setAside } from "./outbox.ts";
import { onDeparture } from "./owner.ts";
import type { beginStart } from "./starting.ts";

export type Saying = {
  key: string;
  /** The row that stands for all of it until it is sorted. */
  rowId: string;
  parts: ReadonlyArray<SentPart>;
};

export type SayDispatchPhase =
  | {
      readonly state: "sending";
      readonly generation: number;
      readonly key: string;
      readonly rowId: string;
    }
  | {
      readonly state: "sorted";
      readonly generation: number;
      readonly key: string;
      readonly rowId: string;
      readonly parts: ReadonlyArray<SentPart>;
    }
  | {
      readonly state: "failed";
      readonly generation: number;
      readonly key: string;
      readonly rowId: string;
    };

// agent-default (not a user rule): 2026-12-29 — for how long what was sent stands at the top of the list.
const SHOWN_MS = 10 * 60_000;

let nextGeneration = 0;
const dispatches = new Map<number, SayDispatchPhase>();
/** The latest active thing said without choosing where it goes. */
let last: Saying | undefined;
let shownGeneration: number | undefined;
const changes = new EventTarget();
let ends: ReturnType<typeof setTimeout> | undefined;

function latestActive(): Extract<SayDispatchPhase, { state: "sending" | "sorted" }> | undefined {
  let latest: Extract<SayDispatchPhase, { state: "sending" | "sorted" }> | undefined;
  for (const entry of dispatches.values()) {
    if (entry.state === "sending" || entry.state === "sorted") {
      if (latest === undefined || entry.generation > latest.generation) {
        latest = entry;
      }
    }
  }
  return latest;
}

function expireShown(generation: number): void {
  const current = dispatches.get(generation);
  if (current !== undefined) {
    dispatches.delete(generation);
    publish();
  }
}

function publish(): void {
  const active = latestActive();
  const next: Saying | undefined =
    active === undefined
      ? undefined
      : {
          key: active.key,
          rowId: active.rowId,
          parts: active.state === "sorted" ? active.parts : [],
        };
  last = next;
  shownGeneration = active?.generation;
  clearTimeout(ends);
  ends = active === undefined ? undefined : setTimeout(expireShown, SHOWN_MS, active.generation);
  changes.dispatchEvent(new Event("change"));
}

onDeparture(() => {
  dispatches.clear();
  publish();
});

function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

/** What was sent and is still to be seen in the list. */
export const useJustSent = (): Saying | undefined => useSyncExternalStore(listen, () => last);

/** The current tracked phase of a `say` dispatch by its provisional row id. */
export function sayDispatchOf(rowId: string): SayDispatchPhase | undefined {
  for (const entry of dispatches.values()) {
    if (entry.rowId === rowId) {
      return entry;
    }
  }
  return undefined;
}

/** The agents that `saying` went to, each with the words it got; none for the row that waits to be sorted. */
export function useWordsSent(
  saying: Saying | undefined,
): ReadonlyMap<string, SentPart | undefined> {
  return useMemo(() => {
    const words = new Map<string, SentPart | undefined>();
    if (saying !== undefined) {
      words.set(saying.rowId, undefined);
      for (const part of saying.parts) {
        if (part.state === "created" || part.state === "existing") {
          words.set(part.agent.id, part);
        }
      }
    }
    return words;
  }, [saying]);
}

type Shown = ReturnType<typeof beginStart>;

/**
 * Has `ask` send what is under `key`, which the list shows as `shown` until the threads it went to are there.
 * `refresh` reads the list anew.
 */
export async function sendSaying(
  key: string,
  shown: Shown,
  ask: () => Promise<ReadonlyArray<SentPart> | undefined>,
  refresh: () => Promise<void>,
): Promise<ReadonlyArray<SentPart> | undefined> {
  const generation = ++nextGeneration;
  shown.asked(`${key}:0`);
  dispatches.set(generation, { state: "sending", generation, key, rowId: shown.id });
  publish();
  let parts: ReadonlyArray<SentPart> | undefined;
  try {
    parts = await ask();
  } catch (error) {
    const isAside = setAside(key, error, shown);
    if (!isAside) {
      letGo(key, error);
    }
    if (dispatches.has(generation)) {
      dispatches.set(generation, { state: "failed", generation, key, rowId: shown.id });
      publish();
    }
    if (isAside) {
      return undefined;
    }
    shown.fail();
    throw error;
  }
  if (parts === undefined) {
    dispatches.delete(generation);
    publish();
    shown.fail();
    return undefined;
  }
  if (dispatches.has(generation)) {
    dispatches.set(generation, { state: "sorted", generation, key, rowId: shown.id, parts });
    publish();
  }
  const [only, ...others] = parts;
  const confirmedSingle = only?.state === "created" && others.length === 0;
  if (confirmedSingle) {
    shown.confirm(only.agent.id);
  }
  try {
    await refresh();
    if (!confirmedSingle) {
      shown.fail();
    }
  } catch {
    // Keep the provisional row and sorted parts if refreshing the list fails.
  }
  return parts;
}

/** Sends the part at `at` to the thread `to`, to a new one, or nowhere. */
export async function sendPartElsewhere(
  { key }: Saying,
  at: number,
  from: AgentRow["id"] | undefined,
  to: string,
): Promise<void> {
  const parts = await api.sendElsewhere(key, at, { to, from });
  for (const [generation, entry] of dispatches) {
    if (entry.key === key && entry.state === "sorted") {
      dispatches.set(generation, { ...entry, parts });
      if (shownGeneration === generation) {
        publish();
      }
    }
  }
}

/** Puts an answer away. */
export function closeAnswer(at: number): void {
  if (shownGeneration === undefined) {
    return;
  }
  const current = dispatches.get(shownGeneration);
  if (current?.state === "sorted") {
    dispatches.set(shownGeneration, {
      ...current,
      parts: current.parts.filter((_, index) => index !== at),
    });
    publish();
  }
}
