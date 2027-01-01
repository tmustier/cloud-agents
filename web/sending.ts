import { useMemo, useSyncExternalStore } from "react";
import type { TimelineFile } from "../src/timeline.ts";
import type { HearWaits } from "./connection.ts";
import { checkOwner, forOwner, onDeparture } from "./owner.ts";

/** A message on its way, with the files it brings, by chip id until the Worker has them. */
export type Sending = {
  key: string;
  text: string;
  brings?: ReadonlyArray<TimelineFile> | undefined;
  /** Why it is not on its way yet. */
  waits?: string;
};

export type SendPhase =
  | { readonly state: "queued"; readonly item: Sending }
  | { readonly state: "delivering"; readonly item: Sending }
  | { readonly state: "waiting"; readonly item: Sending; readonly why: string }
  | {
      readonly state: "delivered";
      readonly item: Sending;
      readonly timer: ReturnType<typeof setTimeout>;
    };

type SendEntry = {
  readonly key: string;
  phase: SendPhase;
};

type ChatQueue = {
  tail: Promise<void>;
  entries: Array<SendEntry>;
  snapshot: ReadonlyArray<Sending>;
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
const queues = new Map<string, ChatQueue>();
const changes = new EventTarget();

function itemOf(phase: SendPhase): Sending {
  return phase.state === "waiting" ? { ...phase.item, waits: phase.why } : phase.item;
}

function publishQueue(id: string, queue: ChatQueue): void {
  queue.snapshot = queue.entries.map((entry) => itemOf(entry.phase));
  if (queue.entries.length === 0 && queue.tail === resolved) {
    queues.delete(id);
  }
  changes.dispatchEvent(new Event("change"));
}

const resolved: Promise<void> = Promise.resolve();

function queueOf(id: string): ChatQueue {
  let queue = queues.get(id);
  if (queue === undefined) {
    queue = { tail: resolved, entries: [], snapshot: empty };
    queues.set(id, queue);
  }
  return queue;
}

onDeparture(() => {
  for (const queue of queues.values()) {
    for (const entry of queue.entries) {
      if (entry.phase.state === "delivered") {
        clearTimeout(entry.phase.timer);
      }
    }
  }
  queues.clear();
  changes.dispatchEvent(new Event("change"));
});

function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

/** The current per-item send phases for chat `id`. */
export const sendPhasesOf = (id: string): ReadonlyArray<SendPhase> =>
  queues.get(id)?.entries.map((entry) => entry.phase) ?? [];

export function afterSends(id: string): Promise<void> {
  return queues.get(id)?.tail ?? resolved;
}

function track<T>(id: string, work: Promise<T>): Promise<T> {
  const queue = queueOf(id);
  const settled = Promise.allSettled([queue.tail, work]).then(() => {
    const current = queues.get(id);
    if (current !== undefined && current.tail === settled) {
      current.tail = resolved;
      if (current.entries.length === 0) {
        queues.delete(id);
      }
    }
  });
  queue.tail = settled;
  return work;
}

/** Stops at once. If an earlier send arrives late, catches just that work, not a later turn. */
export async function stopNow<T>(
  id: string,
  stop: () => Promise<T>,
  catchUp: (keys: ReadonlyArray<string>) => Promise<void>,
): Promise<T> {
  checkOwner();
  const queue = queues.get(id);
  const waiting =
    queue === undefined
      ? []
      : queue.entries.filter((entry) => entry.phase.state !== "delivered").map(({ key }) => key);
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

type Deliver = (waits: HearWaits) => Promise<void>;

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
  const item: Sending = {
    key: one.key,
    text: one.text,
    ...(one.brings !== undefined && { brings: one.brings }),
  };
  const entry: SendEntry = {
    key: one.key,
    phase:
      one.waits === undefined
        ? { state: "queued", item }
        : { state: "waiting", item, why: one.waits },
  };
  const queue = queueOf(id);
  const replaced = queue.entries.filter((other) => other.key === one.key);
  for (const other of replaced) {
    if (other.phase.state === "delivered") {
      clearTimeout(other.phase.timer);
    }
  }
  queue.entries = [...queue.entries.filter((other) => other.key !== one.key), entry];
  publishQueue(id, queue);

  const isLive = () => queues.get(id) === queue && queue.entries.includes(entry);
  const wait = (why: string | undefined) => {
    if (signal.aborted || !isLive()) {
      return;
    }
    if (why === undefined) {
      if (entry.phase.state !== "delivering") {
        entry.phase = { state: "delivering", item };
        publishQueue(id, queue);
      }
      return;
    }
    if (entry.phase.state !== "waiting" || entry.phase.why !== why) {
      entry.phase = { state: "waiting", item, why };
      publishQueue(id, queue);
    }
  };
  const remove = () => {
    if (!isLive()) {
      return;
    }
    if (entry.phase.state === "delivered") {
      clearTimeout(entry.phase.timer);
    }
    queue.entries = queue.entries.filter((other) => other !== entry);
    publishQueue(id, queue);
  };

  try {
    const earlier = afterSends(id);
    await track(
      id,
      unlessAborted(async () => {
        await earlier;
        signal.throwIfAborted();
        if (isLive() && entry.phase.state === "queued") {
          entry.phase = { state: "delivering", item };
          publishQueue(id, queue);
        }
        await deliver(wait);
      }, signal),
    );
    signal.throwIfAborted();
    if (isLive()) {
      const timer = setTimeout(remove, DELIVERED_MS);
      entry.phase = { state: "delivered", item, timer };
      publishQueue(id, queue);
    }
  } catch (error) {
    remove();
    throw error;
  }
}

export function useSending(id: string) {
  const sending = useSyncExternalStore(listen, () => queues.get(id)?.snapshot ?? empty);
  const send = (one: Sending, deliver: Deliver, signal?: AbortSignal) =>
    sendInOrder(id, one, deliver, signal);
  return { sending: useMemo(() => withWaits(sending), [sending]), send };
}
