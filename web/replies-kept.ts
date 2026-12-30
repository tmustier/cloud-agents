import { useSyncExternalStore } from "react";
import { ownerSignal } from "./owner.ts";
import { dropUnsent, putUnsent, unsentOf } from "./unsent.ts";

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

const known = () => (all ??= unsentOf<Replies>(KIND));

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
