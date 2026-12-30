import { useMemo, useSyncExternalStore } from "react";
import type { TimelineFile } from "../src/timeline.ts";
import { checkOwner, forOwner, ownerSignal } from "./owner.ts";

/** A message on its way, with the files it brings, by chip id until the Worker has them. */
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
const pending = new Map<string, Map<string, Sending>>();
const delivered = new Set<ReturnType<typeof setTimeout>>();
ownerSignal.addEventListener(
  "abort",
  () => {
    for (const timer of delivered) {
      clearTimeout(timer);
    }
    delivered.clear();
    inFlight.clear();
    last.clear();
    pending.clear();
  },
  { once: true },
);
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
  checkOwner();
  const waiting = [...(pending.get(id)?.keys() ?? [])];
  const earlier = afterSends(id);
  return track(
    id,
    stop().then(async (result) => {
      if (waiting.length > 0) {
        await earlier;
        checkOwner();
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
export async function unlessAborted<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const settled = new AbortController();
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { signal: settled.signal });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    settled.abort();
  }
}

/** Delivers after what was sent to `id` before. `signal` takes it back, also while it is not its turn yet. */
export async function sendInOrder(id: string, one: Sending, deliver: Deliver, undo?: AbortSignal) {
  const signal = forOwner(undo);
  signal.throwIfAborted();
  const initial = { ...one };
  let shown = initial;
  const keys = pending.get(id) ?? new Map<string, Sending>();
  pending.set(id, keys);
  keys.set(one.key, initial);
  function show(items: ReadonlyArray<Sending>) {
    if (items.length === 0) {
      inFlight.delete(id);
    } else {
      inFlight.set(id, items);
    }
    changes.dispatchEvent(new Event("change"));
  }
  function wait(waits: string | undefined) {
    const now = inFlight.get(id);
    if (signal.aborted || !now?.includes(shown) || shown.waits === waits) {
      return;
    }
    const before = shown;
    shown = { ...one, ...(waits !== undefined && { waits }) };
    show(now.map((item) => (item === before ? shown : item)));
  }
  function remove() {
    const now = inFlight.get(id);
    if (now?.includes(shown)) {
      show(now.filter((item) => item !== shown));
    }
  }
  show([...(inFlight.get(id) ?? empty).filter((item) => item.key !== one.key), shown]);
  try {
    const earlier = afterSends(id);
    await track(
      id,
      unlessAborted(async () => {
        await earlier;
        signal.throwIfAborted();
        await deliver(wait);
      }, signal),
    );
    signal.throwIfAborted();
    wait(undefined);
    const timer = setTimeout(() => {
      delivered.delete(timer);
      remove();
    }, DELIVERED_MS);
    delivered.add(timer);
  } catch (error) {
    remove();
    throw error;
  } finally {
    if (keys.get(one.key) === initial) {
      keys.delete(one.key);
      if (keys.size === 0) {
        pending.delete(id);
      }
    }
  }
}

export function useSending(id: string) {
  const sending = useSyncExternalStore(listen, () => inFlight.get(id) ?? empty);
  const send = (one: Sending, deliver: Deliver, signal?: AbortSignal) =>
    sendInOrder(id, one, deliver, signal);
  return { sending: useMemo(() => withWaits(sending), [sending]), send };
}
