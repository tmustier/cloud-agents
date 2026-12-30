import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { api } from "./api.ts";
import { fileChipsOf, keepWhileSent, returnToDraft } from "./draft.ts";
import type { Message } from "./draft.ts";
import { untilVisible } from "./hooks.ts";

import { sendSaying } from "./just-sent.ts";
import { storedWorkspace } from "./kept.ts";
import { sendInOrder, unlessAborted } from "./sending.ts";
import { beginStart } from "./starting.ts";
import { dropUnsent, hasUnsent, putUnsent, unsentOf } from "./unsent.ts";

export type Posted = { key: string; written: Message } & (
  | { kind: "message"; agent: string; body: Parameters<typeof api.send>[1] }
  | {
      kind: "start";
      body: Parameters<typeof api.start>[0];
      row: Pick<AgentRow, "task" | "model" | "project" | "repo">;
    }
  | {
      kind: "say";
      body: Parameters<typeof api.say>[0];
      row: Pick<AgentRow, "task" | "model">;
    }
);
type Kept = Posted & { at: number; owner?: string };

// agent-default (not a user rule): 2026-12-29 — how long a message waits before it is tried again, twice as long each time up to the most.
const FIRST_WAIT_MS = 1000;
// agent-default (not a user rule): 2026-12-29 — a message on its way for longer than this is said to wait.
const SLOW_MS = 6000;
const MOST_WAIT_MS = 15_000;

const NO_CONNECTION = "Waiting for a connection";

const KIND = "message/";
const nameOf = (key: string) => KIND + key;
const going = new Map<string, AbortController>();

const named = (error: unknown, name: string): boolean =>
  error instanceof Error && error.name === name;

/** Whether a request may have arrived all the same, as when a phone puts the page to sleep before the answer. */
export const isLost = (error: unknown): boolean =>
  error instanceof TypeError || named(error, "TimeoutError");

/** Whether the person took the message back, which is no failure. */
export const wasTakenBack = (error: unknown): boolean => named(error, "TakenBack");

/** Forgets what `hold` has under `key`. */
export function letGo(key: string): void {
  dropUnsent(nameOf(key));
  going.delete(key);
}

/** Gives up on a message that waits; what sent it puts its text back in the box. */
export function takeBack(key: string): void {
  const reason = new Error("Taken back");
  reason.name = "TakenBack";
  const taken = going.get(key);
  letGo(key);
  taken?.abort(reason);
}

/** Until the connection may be back: it says so, the page shows again, or `ms` are over. */
async function nextChance(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    const over = new AbortController();
    const go = () => {
      clearTimeout(timer);
      over.abort();
      resolve();
    };
    const timer = setTimeout(go, ms);
    window.addEventListener("online", go, { signal: over.signal });
    document.addEventListener("visibilitychange", go, { signal: over.signal });
    signal.addEventListener("abort", go, { signal: over.signal });
  });
  if (!signal.aborted) {
    await untilVisible();
  }
}

/** One page at a time sends a message, as every open one finds it on the device. */
const alone = <T>(key: string, work: () => Promise<T>): Promise<T> =>
  "locks" in navigator ? navigator.locks.request(nameOf(key), work) : work();

function signalOf(key: string): AbortSignal {
  const taken = going.get(key) ?? new AbortController();
  going.set(key, taken);
  return taken.signal;
}

/** Keeps `posted` on the device until it is sent, and gives what tells that it was taken back. */
export function hold(posted: Posted): AbortSignal {
  const owner = storedWorkspace()?.me.owner;
  putUnsent(nameOf(posted.key), {
    ...posted,
    at: Date.now(),
    ...(owner !== undefined && { owner }),
  });
  return signalOf(posted.key);
}

/**
 * Sends what `hold` has under `key` until the Worker takes or refuses it, however long there is no connection. Tries
 * carry the same id, so one whose answer was lost is not sent twice. Undefined when another page sent it.
 */
export async function sendHeld<T>(
  key: string,
  ask: () => Promise<T>,
  waits: (why: string) => void,
): Promise<T | undefined> {
  const signal = signalOf(key);
  try {
    return await alone(key, async () => {
      for (
        let wait = FIRST_WAIT_MS;
        hasUnsent(nameOf(key));
        wait = Math.min(wait * 2, MOST_WAIT_MS)
      ) {
        const slow = setTimeout(() => waits(NO_CONNECTION), SLOW_MS);
        try {
          const answer = await unlessAborted(ask(), signal);
          dropUnsent(nameOf(key));
          return answer;
        } catch (error) {
          const isSignedOut = named(error, "SignedOut");
          if (signal.aborted || (!isLost(error) && !isSignedOut)) {
            dropUnsent(nameOf(key));
            throw error;
          }
          waits(isSignedOut ? "Waiting until you sign in" : NO_CONNECTION);
          clearTimeout(slow);
          await nextChance(wait, signal);
          signal.throwIfAborted();
        } finally {
          clearTimeout(slow);
        }
      }
      return undefined;
    });
  } finally {
    going.delete(key);
  }
}

/** Whether who is signed in now wrote it. What another member of the workspace left here is forgotten. */
async function isOwn(kept: Kept): Promise<boolean> {
  const { key, owner } = kept;
  if (owner !== undefined && (await api.whoami()).owner !== owner) {
    dropUnsent(nameOf(key));
    return false;
  }
  putUnsent(nameOf(key), kept);
  return true;
}

const filesOf = ({ written }: Kept) =>
  fileChipsOf(written).flatMap(({ file }) => (file === undefined ? [] : [file]));

async function sendAgain(kept: Kept): Promise<void> {
  const { key, written } = kept;
  if (kept.kind === "message") {
    const { agent, body } = kept;
    const settle = keepWhileSent(agent, written, key);
    const ask = async () => ((await isOwn(kept)) ? api.send(agent, body) : undefined);
    try {
      await sendInOrder(
        agent,
        { key, text: body.text, brings: filesOf(kept) },
        async (waits) => {
          await sendHeld(key, ask, waits);
        },
        signalOf(key),
      );
      settle();
    } catch (error) {
      settle();
      returnToDraft(agent, written);
      throw error;
    }
    return;
  }
  const { row } = kept;
  const settle = keepWhileSent("new", written, key);
  const shown = beginStart(row);
  if (kept.kind === "say") {
    const { body } = kept;
    try {
      await sendSaying(
        key,
        shown,
        () =>
          sendHeld(
            key,
            async () => ((await isOwn(kept)) ? api.say(body) : undefined),
            (why) => shown.waits(why, key),
          ),
        async () => {},
      );
      settle();
    } catch (error) {
      settle();
      returnToDraft("new", written);
      throw error;
    }
    return;
  }
  const { body } = kept;
  shown.asked(body.requestId);
  try {
    const started = await sendHeld(
      key,
      async () => ((await isOwn(kept)) ? api.start(body) : undefined),
      (why) => shown.waits(why, key),
    );
    settle();
    if (started === undefined) {
      shown.fail();
    } else {
      shown.confirm(started.id);
    }
  } catch (error) {
    settle();
    shown.fail();
    returnToDraft("new", written);
    throw error;
  }
}

let refused: (problem: Problem) => void = () => {};

/** Has `report` say what the Worker refused of `sendWhatWaits`. */
export function hearRefusals(report: (problem: Problem) => void): void {
  refused = report;
}

/** Goes on with what the last page here could not send. Call it before any message box shows. */
export function sendWhatWaits(): void {
  const waiting = [...unsentOf<Kept>(KIND).values()].toSorted((a, b) => a.at - b.at);
  for (const kept of waiting) {
    // A file goes with the page it was picked in.
    if (filesOf(kept).length < fileChipsOf(kept.written).length) {
      letGo(kept.key);
      returnToDraft(kept.kind === "message" ? kept.agent : "new", kept.written);
      continue;
    }
    sendAgain(kept).catch((error: unknown) => {
      if (!wasTakenBack(error)) {
        const { text, signedOut } = problemOf(error);
        const where = kept.kind === "message" ? "its chat" : "New agent";
        refused({ text: `A message wasn’t sent: ${text} It is back in ${where}.`, signedOut });
      }
    });
  }
}
