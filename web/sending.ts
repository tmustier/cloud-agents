import { useCallback, useRef, useState } from "react";
import type { Row } from "../clients/pi-roam/chat-model.ts";
import { withoutEnvelope } from "../clients/pi-roam/chat-model.ts";
import type { QueuedMessage } from "../src/timeline.ts";

/** A message on its way to the Worker, shown in the chat from the moment it is sent. */
export type Sending = {
  key: string;
  text: string;
  /** The chat's newest entry when it was sent. */
  since: number;
};

// agent-default (not a user rule): 2026-12-26 — how long a delivered message may stay beside the chat's own copy of it.
const DELIVERED_MS = 4000;

/** `text` without the sign the chat model leaves for each picture, which show themselves on the page. */
export const withoutPictureMarks = (text: string): string =>
  text
    .split("\n\n")
    .filter((part) => part !== "\u{1F5BC}")
    .join("\n\n");

/** Whether the chat shows `one` itself by now, as a message or among those queued. */
export function hasArrived(
  one: Sending,
  rows: ReadonlyArray<Row>,
  queued: ReadonlyArray<QueuedMessage>,
): boolean {
  return (
    queued.some((message) => withoutEnvelope(message.text).trim() === one.text) ||
    rows.some(
      (row) =>
        row.kind === "message" &&
        row.entry > one.since &&
        withoutPictureMarks(row.text) === one.text,
    )
  );
}

/**
 * Messages on their way, and `send` to add one for as long as `deliver` takes and the chat needs to show it. Each is
 * delivered after the one before it has ended, so that they arrive in the order they were sent.
 */
export function useSending(newest: number) {
  const [sending, setSending] = useState<ReadonlyArray<Sending>>([]);
  const last = useRef<Promise<void>>(Promise.resolve());
  const send = useCallback(
    async (key: string, text: string, deliver: () => Promise<void>) => {
      const without = (now: ReadonlyArray<Sending>) => now.filter((one) => one.key !== key);
      setSending((now) => [...without(now), { key, text, since: newest }]);
      const mine = last.current.then(deliver);
      last.current = mine.catch(() => {});
      try {
        await mine;
      } catch (error) {
        setSending(without);
        throw error;
      }
      setTimeout(() => setSending(without), DELIVERED_MS);
    },
    [newest],
  );
  return { sending, send };
}
