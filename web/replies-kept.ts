import { useSyncExternalStore } from "react";
import { ownerSignal } from "./owner.ts";
import { dropUnsent, isStoredObject, putUnsent, unsentOf } from "./unsent.ts";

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

/** Keeps what `change` makes of the replies to `agent`, for the chat, for Focus and for after a reload. */
export function changeReplies(agent: string, change: (before: Replies) => Replies): void {
  const next = change(repliesTo(agent));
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
  changeReplies(agent, (before) => only(before, (id) => !ids.includes(id)));
}

/** The replies to `agent`, and what changes them, which keeps none to a question that is not among the `open` ones. */
export function useReplies(agent: string, open: ReadonlyArray<string>) {
  const replies = useSyncExternalStore(listen, () => repliesTo(agent));
  const change = (of: (before: Replies) => Replies) =>
    changeReplies(agent, (before) => only(of(before), (id) => open.includes(id)));
  return { replies, change };
}
