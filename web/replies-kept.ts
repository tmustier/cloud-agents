import { useSyncExternalStore } from "react";
import { ownerSignal, stillSignedInHere } from "./owner.ts";
import { dropUnsent, isStoredObject, putUnsent, unsentAt, unsentOf } from "./unsent.ts";

export type Reply = { text: string; own: boolean };

/** How far its owner got with the open questions of an agent, each part by the id of the question. */
export type Replies = {
  /** The question they are at, of those asked one after another. */
  at?: string;
  picked: Readonly<Record<string, Reply>>;
  /** Which of the options is looked at. */
  looks: Readonly<Record<string, number>>;
  /** What is written about that option. */
  words: Readonly<Record<string, string>>;
};

const KIND = "replies/";
const NONE: Replies = { picked: {}, looks: {}, words: {} };

let all: Map<string, Replies> | undefined;
const listeners = new Set<() => void>();
ownerSignal.addEventListener("abort", () => all?.clear());

const isReplies = (value: unknown): value is Replies =>
  isStoredObject(value) &&
  (value.at === undefined || typeof value.at === "string") &&
  isStoredObject(value.words) &&
  Object.values(value.words).every((one) => typeof one === "string") &&
  isStoredObject(value.looks) &&
  Object.values(value.looks).every((one) => typeof one === "number") &&
  isStoredObject(value.picked) &&
  Object.values(value.picked).every(
    (one) => isStoredObject(one) && typeof one.text === "string" && typeof one.own === "boolean",
  );

const known = () => (all ??= unsentOf(KIND, isReplies));

function listen(notify: () => void) {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}

export const repliesTo = (agent: string): Replies => known().get(agent) ?? NONE;

function onDevice(agent: string): Replies {
  const current = unsentAt(KIND + agent);
  return isReplies(current) ? current : NONE;
}

function store(agent: string, next: Replies): void {
  if (!stillSignedInHere()) {
    return;
  }
  const isEmpty =
    next.at === undefined &&
    [next.picked, next.looks, next.words].every((part) => Object.keys(part).length === 0);
  if (isEmpty) {
    known().delete(agent);
    dropUnsent(KIND + agent);
  } else {
    known().set(agent, next);
    putUnsent(KIND + agent, next);
  }
  for (const listener of listeners) {
    listener();
  }
}

type ByQuestion<T> = Readonly<Record<string, T>>;

function applyChanges<T>(
  current: ByQuestion<T>,
  before: ByQuestion<T>,
  next: ByQuestion<T>,
): ByQuestion<T> {
  if (next === before) {
    return current;
  }
  const merged = new Map(Object.entries(current));
  for (const id of Object.keys(before)) {
    if (!Object.hasOwn(next, id)) {
      merged.delete(id);
    }
  }
  for (const [id, value] of Object.entries(next)) {
    if (!Object.hasOwn(before, id) || before[id] !== value) {
      merged.set(id, value);
    }
  }
  return Object.fromEntries(merged);
}

/** Applies only this tab's changes, preserving independent answers written elsewhere. */
export function changeReplies(agent: string, change: (before: Replies) => Replies): void {
  const before = repliesTo(agent);
  const next = change(before);
  const current = onDevice(agent);
  const at = before.at === next.at ? current.at : next.at;
  store(agent, {
    ...(at !== undefined && { at }),
    picked: applyChanges(current.picked, before.picked, next.picked),
    looks: applyChanges(current.looks, before.looks, next.looks),
    words: applyChanges(current.words, before.words, next.words),
  });
}

const only = (
  { at, picked, looks, words }: Replies,
  isKept: (question: string) => boolean,
): Replies => {
  const some = <T>(part: Readonly<Record<string, T>>) =>
    Object.fromEntries(Object.entries(part).filter(([id]) => isKept(id)));
  return {
    ...(at !== undefined && isKept(at) && { at }),
    picked: some(picked),
    looks: some(looks),
    words: some(words),
  };
};

/** Forgets the replies to the questions `ids`, which were sent or are closed. */
export function forgetReplies(agent: string, ids: ReadonlyArray<string>): void {
  store(
    agent,
    only(onDevice(agent), (id) => !ids.includes(id)),
  );
}

/** The replies to `agent`, and what changes them, which keeps none to a question that is not among the `open` ones. */
export function useReplies(agent: string, open: ReadonlyArray<string>) {
  const replies = useSyncExternalStore(listen, () => repliesTo(agent));
  const change = (of: (before: Replies) => Replies) =>
    changeReplies(agent, (before) => only(of(before), (id) => open.includes(id)));
  return { replies, change };
}
