import { useMemo, useSyncExternalStore } from "react";
import type { TimelineFile } from "../src/timeline.ts";

/** A message on its way, with the files it brings, by ids that `localUrl` knows. */
export type Sending = {
  key: string;
  text: string;
  brings?: ReadonlyArray<TimelineFile> | undefined;
  /** Why it is not on its way yet. */
  waits?: string;
};

// agent-default (not a user rule): 2026-12-26 — how long a delivered message may stay beside the chat's own copy of it.
const DELIVERED_MS = 4000;

/** `text` without the sign the chat model leaves for each picture, which show themselves on the page. */
export const withoutPictureMarks = (text: string): string =>
  text
    .split("\n\n")
    .filter((part) => part !== "\u{1F5BC}")
    .join("\n\n");

const empty: ReadonlyArray<Sending> = [];
const inFlight = new Map<string, ReadonlyArray<Sending>>();
const last = new Map<string, Promise<void>>();
const pending = new Map<string, Set<string>>();
const changes = new EventTarget();
function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

export function afterSends(id: string): Promise<void> {
  return last.get(id) ?? Promise.resolve();
}

function track<T>(id: string, work: Promise<T>): Promise<T> {
  const settled = Promise.allSettled([afterSends(id), work]).then(() => {
    if (last.get(id) === settled) {
      last.delete(id);
    }
  });
  last.set(id, settled);
  return work;
}

/** Stops at once. If an earlier send arrives late, catches just that work, not a later turn. */
export async function stopNow<T>(
  id: string,
  stop: () => Promise<T>,
  catchUp: (keys: ReadonlyArray<string>) => Promise<void>,
): Promise<T> {
  const waiting = [...(pending.get(id) ?? [])];
  const earlier = afterSends(id);
  return track(
    id,
    stop().then(async (result) => {
      if (waiting.length > 0) {
        await earlier;
        await catchUp(waiting);
      }
      return result;
    }),
  );
}

type Deliver = (waits: (why: string) => void) => Promise<void>;

/** Those behind one that waits wait for the same. */
function withWaits(sending: ReadonlyArray<Sending>): ReadonlyArray<Sending> {
  let why: string | undefined;
  return sending.map((one) => {
    why = one.waits ?? why;
    return one.waits === why || why === undefined ? one : { ...one, waits: why };
  });
}

/** What `work` gives, or why `signal` was aborted before. */
export async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const settled = new AbortController();
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { signal: settled.signal });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    settled.abort();
  }
}

/** Delivers after what was sent to `id` before. `signal` takes it back, also while it is not its turn yet. */
export async function sendInOrder(
  id: string,
  one: Sending,
  deliver: Deliver,
  signal = new AbortController().signal,
) {
  function wait(waits: string | undefined) {
    const now = inFlight.get(id) ?? empty;
    inFlight.set(
      id,
      now.map((item) =>
        item.key === one.key ? { ...one, ...(waits !== undefined && { waits }) } : item,
      ),
    );
    changes.dispatchEvent(new Event("change"));
  }
  function update(add: boolean) {
    const rest = (inFlight.get(id) ?? empty).filter((item) => item.key !== one.key);
    if (add) {
      rest.push(one);
    }
    if (rest.length === 0) {
      inFlight.delete(id);
    } else {
      inFlight.set(id, rest);
    }
    changes.dispatchEvent(new Event("change"));
  }
  const keys = pending.get(id) ?? new Set<string>();
  pending.set(id, keys);
  keys.add(one.key);
  update(true);
  try {
    await track(
      id,
      unlessAborted(
        afterSends(id).then(() => (signal.aborted ? undefined : deliver(wait))),
        signal,
      ),
    );
    wait(undefined);
    setTimeout(() => update(false), DELIVERED_MS);
  } catch (error) {
    update(false);
    throw error;
  } finally {
    keys.delete(one.key);
    if (keys.size === 0) {
      pending.delete(id);
    }
  }
}

export function useSending(id: string) {
  const sending = useSyncExternalStore(listen, () => inFlight.get(id) ?? empty);
  const send = (one: Sending, deliver: Deliver, signal?: AbortSignal) =>
    sendInOrder(id, one, deliver, signal);
  return { sending: useMemo(() => withWaits(sending), [sending]), send };
}
