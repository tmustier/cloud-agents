import { useMemo, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { SentPart } from "../src/say.ts";
import { api } from "./api.ts";
import type { beginStart } from "./starting.ts";

export type Saying = {
  key: string;
  /** The row that stands for all of it until it is sorted. */
  rowId: string;
  at: number;
  parts: ReadonlyArray<SentPart>;
};

// agent-default (not a user rule): 2026-12-29 — for how long what was sent stands at the top of the list.
const SHOWN_MS = 10 * 60_000;

/** The last thing said without choosing where it goes. */
let last: Saying | undefined;
const changes = new EventTarget();

function show(next: Saying | undefined): void {
  last = next;
  changes.dispatchEvent(new Event("change"));
}

function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

/** What was sent and is still to be seen in the list at `now`. */
export function useJustSent(now: number): Saying | undefined {
  const saying = useSyncExternalStore(listen, () => last);
  return saying === undefined || now - saying.at > SHOWN_MS ? undefined : saying;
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
        if (part.agent !== undefined) {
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
  shown.asked(`${key}:0`);
  show({ key, rowId: shown.id, at: Date.now(), parts: [] });
  try {
    const parts = await ask();
    if (parts !== undefined && last?.key === key) {
      show({ ...last, at: Date.now(), parts });
    }
    await refresh();
    return parts;
  } catch (error) {
    if (last?.key === key) {
      show(undefined);
    }
    throw error;
  } finally {
    shown.fail();
  }
}

/** Sends the part at `at` to the thread `to`, to a new one, or nowhere. */
export async function sendPartElsewhere(
  { key }: Saying,
  at: number,
  from: AgentRow["id"] | undefined,
  to: string,
): Promise<void> {
  const parts = await api.sendElsewhere(key, at, { to, from });
  if (last?.key === key) {
    show({ ...last, at: Date.now(), parts });
  }
}

/** Puts an answer away. */
export function closeAnswer(at: number): void {
  if (last !== undefined) {
    show({ ...last, parts: last.parts.filter((_, index) => index !== at) });
  }
}
