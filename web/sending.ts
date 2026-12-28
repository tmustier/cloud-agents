import { useSyncExternalStore } from "react";

export type Sending = { key: string; text: string };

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
const changes = new EventTarget();
function listen(notify: () => void) {
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

export function afterSends(id: string): Promise<void> {
  return last.get(id) ?? Promise.resolve();
}

export async function sendInOrder(id: string, one: Sending, deliver: () => Promise<void>) {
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
  update(true);
  const mine = afterSends(id).then(deliver);
  const settled = mine.catch(() => {});
  last.set(id, settled);
  try {
    await mine;
    setTimeout(() => update(false), DELIVERED_MS);
  } catch (error) {
    update(false);
    throw error;
  } finally {
    if (last.get(id) === settled) {
      last.delete(id);
    }
  }
}

export function useSending(id: string) {
  const sending = useSyncExternalStore(listen, () => inFlight.get(id) ?? empty);
  const send = (key: string, text: string, deliver: () => Promise<void>) =>
    sendInOrder(id, { key, text }, deliver);
  return { sending, send };
}
