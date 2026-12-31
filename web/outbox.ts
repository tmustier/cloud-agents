import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { isDraftKey } from "../src/drafts.ts";
import { asSentence, problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { api } from "./api.ts";
import {
  fileChipsOf,
  isMessage,
  keepWhileSent,
  offerRetry,
  pendingMessage,
  uploadedIn,
} from "./draft.ts";
import type { Message } from "./draft.ts";
import { sendSaying } from "./just-sent.ts";
import { storedWorkspace } from "./kept.ts";
import { checkOwner, ownerSignal, session, stillSignedInHere } from "./owner.ts";
import { sendInOrder, unlessAborted } from "./sending.ts";
import { beginStart } from "./starting.ts";
import { dropUnsent, isStoredObject, putUnsent, unsentAt, unsentOf } from "./unsent.ts";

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
type Stamp = { at: number; generation?: string };
type Kept = Posted & Stamp & { owner?: string };

function isPosted(value: unknown, key: string): value is Kept {
  if (
    !isStoredObject(value) ||
    value.key !== key ||
    !isMessage(value.written) ||
    typeof value.at !== "number" ||
    !Number.isFinite(value.at) ||
    (value.generation !== undefined && typeof value.generation !== "string") ||
    (value.owner !== undefined && typeof value.owner !== "string")
  ) {
    return false;
  }
  const { body, row } = value;
  if (
    !isStoredObject(body) ||
    !Array.isArray(body.files) ||
    !body.files.every((file: unknown) => typeof file === "string")
  ) {
    return false;
  }
  if (value.kind === "message") {
    return (
      typeof value.agent === "string" &&
      isDraftKey(value.agent) &&
      body.id === key &&
      typeof body.text === "string" &&
      typeof body.steer === "boolean"
    );
  }
  if (
    !isStoredObject(row) ||
    typeof row.task !== "string" ||
    typeof row.model !== "string" ||
    typeof body.sendsDraft !== "boolean" ||
    typeof body.model !== "string" ||
    typeof body.thinking !== "string" ||
    (body.speed !== "standard" && body.speed !== "fast" && body.speed !== "ultrafast")
  ) {
    return false;
  }
  if (value.kind === "say") {
    return body.key === key && typeof body.text === "string";
  }
  const prefix = `new:${key}:`;
  return (
    value.kind === "start" &&
    typeof body.task === "string" &&
    typeof body.requestId === "string" &&
    (body.requestId === key ||
      (body.requestId.startsWith(prefix) && body.requestId.length > prefix.length))
  );
}

// agent-default (not a user rule): 2026-12-29 — how long a message waits before it is tried again, twice as long each time up to the most.
const FIRST_WAIT_MS = 1000;
// agent-default (not a user rule): 2026-12-29 — a message on its way for longer than this is said to wait.
const SLOW_MS = 6000;
const MOST_WAIT_MS = 15_000;

const NO_CONNECTION = "Waiting for a connection";

export type OutboxPhase =
  | { readonly state: "uploading" }
  | { readonly state: "held" }
  | { readonly state: "sending" }
  | { readonly state: "waiting"; readonly why: string }
  | { readonly state: "sent" }
  | { readonly state: "retracted" }
  | { readonly state: "refused" };

const KIND = "message/";
const nameOf = (key: string) => KIND + key;
let lastAt = 0;
type Attempt = Stamp & {
  undo: AbortController;
  signal: AbortSignal;
  phase: OutboxPhase;
  releaseUpload?: () => void;
};
const going = new Map<string, Attempt>();
ownerSignal.addEventListener("abort", () => going.clear(), { once: true });

/** The current submission phase for a held outbox key. */
export const outboxPhaseOf = (key: string): OutboxPhase | undefined => going.get(key)?.phase;

const named = (error: unknown, name: string): boolean =>
  error instanceof Error && error.name === name;

/**
 * Whether a request may have arrived all the same, as when a phone puts the page to sleep before the answer: iOS then
 * ends the fetch with an AbortError that no signal of the page's gave.
 */
export const isLost = (error: unknown): boolean =>
  error instanceof TypeError || named(error, "TimeoutError") || named(error, "AbortError");

/** Whether the person took the message back, which is no failure. */
export const wasTakenBack = (error: unknown): boolean => named(error, "TakenBack");

function stillHeld(key: string, stamp: Stamp): boolean {
  const current = unsentAt(nameOf(key));
  return current?.at === stamp.at && current.generation === stamp.generation;
}

/** Forgets what `hold` has under `key`, unless the error is from an attempt already taken back. */
export function letGo(key: string, error?: unknown): void {
  if (wasTakenBack(error) || !stillSignedInHere()) {
    return;
  }
  const current = going.get(key);
  if (current && stillHeld(key, current)) {
    dropUnsent(nameOf(key));
  }
  current?.releaseUpload?.();
  going.delete(key);
}

/** Gives up on a message that waits; what sent it puts its text back in the box. */
export function takeBack(key: string): void {
  const reason = new Error("Taken back");
  reason.name = "TakenBack";
  const taken = going.get(key);
  if (taken !== undefined) {
    taken.phase = { state: "retracted" };
  }
  letGo(key);
  taken?.undo.abort(reason);
}

/** Until the page is visible and the connection may be back, or the send ends. */
async function nextChance(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => {
    const over = new AbortController();
    const go = () => {
      if (!signal.aborted && document.visibilityState !== "visible") {
        return;
      }
      clearTimeout(timer);
      over.abort();
      resolve();
    };
    const timer = setTimeout(go, ms);
    window.addEventListener("online", go, { signal: over.signal });
    document.addEventListener("visibilitychange", go, { signal: over.signal });
    signal.addEventListener("abort", go, { signal: over.signal });
  });
}

/** One page at a time tries a message. No page holds the lock while waiting for a connection. */
const alone = <T>(key: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> =>
  "locks" in navigator ? navigator.locks.request(nameOf(key), { signal }, work) : work();

const isUploading = ({ written }: Posted) =>
  written.some(
    (part) => typeof part !== "string" && part.kind === "file" && part.file === undefined,
  );

function withUploadLock(key: string, signal: AbortSignal, work: () => Promise<void>) {
  void alone(key, signal, work).catch((error: unknown) => {
    if (!signal.aborted) {
      reportError(error);
    }
  });
}

function attempt(key: string, replaying?: Stamp): Attempt {
  checkOwner();
  const current = going.get(key);
  if (current !== undefined) {
    return current;
  }
  const undo = new AbortController();
  lastAt = Math.max(Date.now(), lastAt + 1);
  const next: Attempt = {
    undo,
    signal: AbortSignal.any([ownerSignal, undo.signal]),
    phase: { state: "held" },
    at: replaying?.at ?? lastAt,
    generation: replaying === undefined ? crypto.randomUUID() : replaying.generation,
  };
  going.set(key, next);
  return next;
}

const currentOwner = () => session?.owner ?? storedWorkspace()?.me.owner;

/** Keeps `posted` on the device until it is sent, and gives what tells that it was taken back. */
export function hold(posted: Posted): AbortSignal {
  const existing = going.get(posted.key);
  if (existing && !stillHeld(posted.key, existing)) {
    existing.releaseUpload?.();
    return existing.signal;
  }
  const current = attempt(posted.key);
  const { signal, at, generation } = current;
  const uploading = isUploading(posted);
  current.phase = uploading ? { state: "uploading" } : { state: "held" };
  if (uploading && current.releaseUpload === undefined && "locks" in navigator) {
    const { promise, resolve } = Promise.withResolvers<void>();
    current.releaseUpload = resolve;
    withUploadLock(posted.key, signal, () => unlessAborted(() => promise, signal));
  }
  const owner = currentOwner();
  putUnsent(nameOf(posted.key), {
    ...posted,
    at,
    generation,
    ...(owner !== undefined && { owner }),
  });
  if (!uploading && current.releaseUpload !== undefined) {
    current.releaseUpload();
    delete current.releaseUpload;
  }
  return signal;
}

/**
 * Sends what `hold` has under `key` until the Worker takes or refuses it, however long there is no connection. Tries
 * carry the same id, so one whose answer was lost is not sent twice. Undefined when another page sent it.
 */
export async function sendHeld<T>(
  key: string,
  ask: (signal: AbortSignal) => Promise<T>,
  waits: (why: string) => void,
): Promise<T | undefined> {
  const current = attempt(key);
  const { signal } = current;
  const reportWait = (why: string) => {
    current.phase = { state: "waiting", why };
    waits(why);
  };
  const send = async () => {
    checkOwner();
    signal.throwIfAborted();
    if (!stillHeld(key, current)) {
      return { answer: undefined };
    }
    current.phase = { state: "sending" };
    const slow = setTimeout(() => reportWait(NO_CONNECTION), SLOW_MS);
    try {
      const answer = await unlessAborted(() => ask(signal), signal);
      signal.throwIfAborted();
      if (!stillHeld(key, current)) {
        return { answer: undefined };
      }
      current.phase = { state: "sent" };
      dropUnsent(nameOf(key));
      return { answer };
    } catch (error) {
      signal.throwIfAborted();
      if (!stillHeld(key, current)) {
        return { answer: undefined };
      }
      if (isLost(error) || named(error, "SignedOut")) {
        return { retry: named(error, "SignedOut") ? "Waiting until you sign in" : NO_CONNECTION };
      }
      current.phase = { state: "refused" };
      dropUnsent(nameOf(key));
      throw error;
    } finally {
      clearTimeout(slow);
    }
  };
  try {
    for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, MOST_WAIT_MS)) {
      signal.throwIfAborted();
      const result = await alone(key, signal, send);
      signal.throwIfAborted();
      if (result.retry === undefined) {
        return result.answer;
      }
      reportWait(result.retry);
      await nextChance(wait, signal);
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    if (going.get(key) === current) {
      going.delete(key);
    }
  }
}

async function replay<T>(
  kept: Kept,
  signal: AbortSignal,
  ask: () => Promise<T>,
): Promise<T | undefined> {
  const { key, owner } = kept;
  if (owner !== undefined) {
    const { owner: signedIn } = await api.whoami(signal);
    if (typeof signedIn !== "string" || !signedIn.trim()) {
      throw new TypeError("The Worker didn’t identify the sender.");
    }
    if (signedIn !== owner) {
      return undefined;
    }
  }
  checkOwner();
  signal.throwIfAborted();
  if (!stillHeld(key, kept)) {
    return undefined;
  }
  putUnsent(nameOf(key), kept);
  return ask();
}

const filesOf = ({ written }: Kept) =>
  fileChipsOf(written).flatMap(({ file }) => (file === undefined ? [] : [file]));

async function deliverAgain(kept: Kept): Promise<void> {
  const { key } = kept;
  if (kept.kind === "message") {
    const { agent, body } = kept;
    await sendInOrder(
      agent,
      { key, text: body.text, brings: filesOf(kept) },
      async (waits) => {
        await sendHeld(
          key,
          (signal) => replay(kept, signal, () => api.send(agent, body, signal)),
          waits,
        );
      },
      attempt(key).signal,
    );
    return;
  }
  const shown = beginStart(kept.row);
  const waits = (why: string) => shown.waits(why, key);
  if (kept.kind === "say") {
    await sendSaying(
      key,
      shown,
      () =>
        sendHeld(key, (signal) => replay(kept, signal, () => api.say(kept.body, signal)), waits),
      async () => {},
    );
    return;
  }
  shown.asked(kept.body.requestId);
  try {
    const started = await sendHeld(
      key,
      (signal) => replay(kept, signal, () => api.start(kept.body, signal)),
      waits,
    );
    if (started === undefined) {
      shown.fail();
    } else {
      shown.confirm(started.id);
    }
  } catch (error) {
    shown.fail();
    throw error;
  }
}

let refused: (problem: Problem) => void = () => {};

/** Has `report` say what the Worker refused of `sendWhatWaits`. */
export function hearRefusals(report: (problem: Problem) => void): void {
  refused = report;
}

function recoverAbandonedUpload({ key, at, owner, generation }: Kept, draft: string) {
  if (owner === undefined || currentOwner() !== owner) {
    return;
  }
  withUploadLock(key, ownerSignal, async () => {
    if (!stillSignedInHere(owner) || currentOwner() !== owner || going.has(key)) {
      return;
    }
    const latest = unsentAt(nameOf(key));
    if (
      !isPosted(latest, key) ||
      latest.owner !== owner ||
      latest.at !== at ||
      latest.generation !== generation ||
      !isUploading(latest)
    ) {
      return;
    }
    offerRetry(draft, latest.written, key, false);
    dropUnsent(nameOf(key));
  });
}

async function sendAgain(kept: Kept): Promise<void> {
  const { key } = kept;
  const draft = kept.kind === "message" ? kept.agent : "new";
  const wasUploading = isUploading(kept);
  const written = wasUploading ? pendingMessage(draft, key) : kept.written;
  if (written === undefined) {
    recoverAbandonedUpload(kept, draft);
    return;
  }
  attempt(key, kept);
  const settle = keepWhileSent(draft, written, key);
  if (wasUploading) {
    const files = uploadedIn(written);
    if (files.length !== fileChipsOf(kept.written).length || kept.kind === "start") {
      letGo(key);
      settle();
      offerRetry(draft, written, key, false);
      return;
    }
    kept.written = written;
    kept.body.files = files;
  }
  try {
    await deliverAgain(kept);
    if (stillSignedInHere() && !going.has(key)) {
      settle();
    }
  } catch (error) {
    if (!stillSignedInHere() || going.has(key)) {
      return;
    }
    settle();
    offerRetry(draft, written, key, false);
    if (!wasTakenBack(error)) {
      const { text, signedOut } = problemOf(error);
      const where = kept.kind === "message" ? "its chat" : "New agent";
      refused({
        text: `A message wasn’t sent: ${asSentence(text)} It is back in ${where}.`,
        signedOut,
      });
    }
  }
}

/** Goes on with what the last page here could not send. Call it before any message box shows. */
export function sendWhatWaits(): void {
  if (!stillSignedInHere()) {
    return;
  }
  const waiting = [...unsentOf(KIND, isPosted).values()].toSorted((a, b) => a.at - b.at);
  lastAt = Math.max(lastAt, waiting.at(-1)?.at ?? 0);
  for (const kept of waiting) {
    const owner = currentOwner();
    if (
      (kept.owner === undefined || owner === undefined || kept.owner === owner) &&
      !going.has(kept.key)
    ) {
      void sendAgain(kept);
    }
  }
}
