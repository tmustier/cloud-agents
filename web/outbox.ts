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
import { isLost, nextChance, NO_CONNECTION, waitTimes } from "./connection.ts";
import type { HearWaits } from "./connection.ts";
import { sendSaying } from "./just-sent.ts";
import { storedWorkspace } from "./kept.ts";
import { note } from "./note.ts";
import {
  dropSend,
  fileAt,
  forgetStore,
  isFor,
  isSameStamp,
  keepSend,
  keepsFiles,
  sendAt,
  sendsKept,
  tidyStore,
} from "./outbox-store.ts";
import type { Stamp, Stored } from "./outbox-store.ts";
import { checkOwner, departure, ownerSignal, session, stillSignedInHere } from "./owner.ts";
import { sendInOrder, unlessAborted } from "./sending.ts";
import { startWith } from "./start-body.ts";
import { beginStart } from "./starting.ts";
import { dropUnsent, hasUnsent, isStoredObject, putUnsent, unsentAt, unsentOf } from "./unsent.ts";
import {
  arrivedIds,
  shownFile,
  startUpload,
  uploadedFile,
  uploadPhaseOf,
  withArrived,
} from "./uploads.ts";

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

// agent-default (not a user rule): 2026-12-29 — a message on its way for longer than this is said to wait.
const SLOW_MS = 6000;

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
  /** What became of the second copy, which one change at a time is made to; none for what an earlier page left. */
  copy?: Promise<Stored>;
  isNoted?: true;
};
const going = new Map<string, Attempt>();
ownerSignal.addEventListener(
  "abort",
  () => {
    going.clear();
    if (departure?.elsewhere !== true) {
      void forgetStore();
    }
  },
  { once: true },
);

/** The current submission phase for a held outbox key. */
export const outboxPhaseOf = (key: string): OutboxPhase | undefined => going.get(key)?.phase;

const named = (error: unknown, name: string): boolean =>
  error instanceof Error && error.name === name;

/** Whether the person took the message back, which is no failure. */
export const wasTakenBack = (error: unknown): boolean => named(error, "TakenBack");

const isReplaced = (key: string, stamp: Stamp): boolean => {
  const here = unsentAt(nameOf(key));
  return here !== undefined && !isSameStamp(here, stamp);
};

/**
 * Whether `one` is still to be sent, rather than sent or taken back in another tab. That it is missing from
 * `localStorage` doesn't tell: when WebKit can't save a value it takes it back a moment later, without an error
 * (`didSetItem`, https://github.com/WebKit/WebKit/blob/main/Source/WebKit/WebProcess/WebStorage/StorageAreaMap.cpp).
 */
async function isHeld(key: string, one: Attempt): Promise<boolean> {
  const here = unsentAt(nameOf(key));
  if (here !== undefined) {
    return isSameStamp(here, one);
  }
  const own = await one.copy;
  if (own === "gone") {
    return false;
  }
  const copy = own === "failed" ? undefined : await sendAt(key);
  const held = copy === undefined ? own !== undefined : isSameStamp(copy.value, one);
  if (held && !isReplaced(key, one) && one.isNoted === undefined) {
    one.isNoted = true;
    note("storage lost a message", { hasCopy: copy !== undefined });
  }
  return held && !isReplaced(key, one);
}

function dropHeld(key: string, one: Attempt): void {
  if (!isReplaced(key, one)) {
    dropUnsent(nameOf(key));
  }
  const before = one.copy;
  one.copy = (async (): Promise<Stored> => {
    await before;
    await dropSend(key, one);
    return "gone";
  })();
}

/** Forgets what `hold` has under `key`, unless the error is from an attempt already taken back. */
export function letGo(key: string, error?: unknown): void {
  if (wasTakenBack(error) || !stillSignedInHere()) {
    return;
  }
  const current = going.get(key);
  if (current) {
    dropHeld(key, current);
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

/** One page at a time tries a message. No page holds the lock while waiting for a connection. */
const alone = <T>(key: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> =>
  "locks" in navigator ? navigator.locks.request(nameOf(key), { signal }, work) : work();

const isUploading = ({ written }: Posted) =>
  written.some(
    (part) => typeof part !== "string" && part.kind === "file" && part.file === undefined,
  );

const hasAllFiles = (written: Message) =>
  uploadedIn(written).length === fileChipsOf(written).length;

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
  if (existing && isReplaced(posted.key, existing)) {
    existing.releaseUpload?.();
    return existing.signal;
  }
  const isMissing = existing !== undefined && !hasUnsent(nameOf(posted.key));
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
  const value = {
    ...posted,
    at,
    ...(generation !== undefined && { generation }),
    ...(owner !== undefined && { owner }),
  };
  if (!isMissing) {
    putUnsent(nameOf(posted.key), value);
  }
  const before = current.copy;
  current.copy = (async () => {
    const was = await before;
    return was === "gone" ? was : keepSend(posted.key, value, was === "kept");
  })();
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
  waits: HearWaits,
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
    if (!(await isHeld(key, current))) {
      return { answer: undefined };
    }
    signal.throwIfAborted();
    current.phase = { state: "sending" };
    const slow = setTimeout(() => reportWait(NO_CONNECTION), SLOW_MS);
    try {
      const answer = await unlessAborted(() => ask(signal), signal);
      signal.throwIfAborted();
      if (isReplaced(key, current)) {
        return { answer: undefined };
      }
      current.phase = { state: "sent" };
      dropHeld(key, current);
      return { answer };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "ForNow") {
        return { retry: `${error.message} Trying again…` };
      }
      if (isLost(error) || named(error, "SignedOut")) {
        return { retry: named(error, "SignedOut") ? "Waiting until you sign in" : NO_CONNECTION };
      }
      if (!(await isHeld(key, current))) {
        return { answer: undefined };
      }
      current.phase = { state: "refused" };
      dropHeld(key, current);
      throw error;
    } finally {
      clearTimeout(slow);
    }
  };
  try {
    for (const wait of waitTimes()) {
      signal.throwIfAborted();
      const result = await alone(key, signal, send);
      signal.throwIfAborted();
      if (result.retry === undefined) {
        return result.answer;
      }
      reportWait(result.retry);
      await nextChance(wait, signal);
    }
    return undefined;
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
  current: Attempt,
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
  if (!(await isHeld(key, current))) {
    return undefined;
  }
  signal.throwIfAborted();
  putUnsent(nameOf(key), kept);
  return ask();
}

/** Another page sent it or took it back, which leaves nothing to do here. */
const gone = () => Object.assign(new Error("Another page has it"), { name: "Gone" });

/** `kept` with its files, which go up from the device's copies where they have not arrived. */
async function withFiles(
  kept: Kept,
  written: Message,
  draft: string,
  current: Attempt,
  waits: HearWaits,
): Promise<Kept> {
  const { key } = kept;
  const { signal } = current;
  // The page that it was written in holds this lock while it uploads.
  return alone(key, signal, async () => {
    if (!(await isHeld(key, current))) {
      throw gone();
    }
    const owner = currentOwner();
    for (const chip of fileChipsOf(written)) {
      if (uploadedFile(chip) !== undefined || uploadPhaseOf(chip.id)?.state === "going") {
        continue;
      }
      const stored = await fileAt(chip.id, owner);
      signal.throwIfAborted();
      if (stored === undefined) {
        throw new Error(`${chip.label} is no longer on this device. Add it again.`);
      }
      startUpload(chip, stored.file, { draft, to: stored.to }).catch(() => {});
    }
    const files = await unlessAborted(() => arrivedIds(written, waits), signal);
    signal.throwIfAborted();
    const whole = { ...kept, written: withArrived(written) };
    const sent: Kept =
      whole.kind === "message"
        ? { ...whole, body: { ...whole.body, files } }
        : whole.kind === "say"
          ? { ...whole, body: { ...whole.body, files } }
          : { ...whole, body: await startWith(whole.body, key, files) };
    hold(sent);
    return sent;
  });
}

/** Sends what an earlier page left, once `prepare` has all of it. */
async function deliverAgain(
  kept: Kept,
  current: Attempt,
  prepare: (waits: HearWaits) => Promise<Kept>,
): Promise<void> {
  const { key } = kept;
  const post = async <T>(ready: Kept, waits: HearWaits, ask: (signal: AbortSignal) => Promise<T>) =>
    sendHeld(key, (signal) => replay(ready, current, signal, () => ask(signal)), waits);
  if (kept.kind === "message") {
    const { agent, body } = kept;
    await sendInOrder(
      agent,
      { key, text: body.text, brings: fileChipsOf(kept.written).map(shownFile) },
      async (waits) => {
        const ready = await prepare(waits);
        if (ready.kind === "message") {
          await post(ready, waits, (signal) => api.send(agent, ready.body, signal));
        }
      },
      current.signal,
    );
    return;
  }
  const shown = beginStart(kept.row);
  const waits: HearWaits = (why) => shown.waits(why, key);
  if (kept.kind === "say") {
    await sendSaying(
      key,
      shown,
      async () => {
        const ready = await prepare(waits);
        return ready.kind === "say"
          ? post(ready, waits, (signal) => api.say(ready.body, signal))
          : undefined;
      },
      async () => {},
    );
    return;
  }
  shown.asked(kept.body.requestId);
  try {
    const ready = await prepare(waits);
    if (ready.kind !== "start") {
      return;
    }
    shown.asked(ready.body.requestId);
    const started = await post(ready, waits, (signal) => api.start(ready.body, signal));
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
  const pending = wasUploading ? pendingMessage(draft, key) : undefined;
  const written = pending ?? kept.written;
  if (wasUploading && !keepsFiles() && (pending === undefined || !hasAllFiles(pending))) {
    if (pending === undefined) {
      recoverAbandonedUpload(kept, draft);
    } else {
      attempt(key, kept);
      letGo(key);
      keepWhileSent(draft, written, key)();
      offerRetry(draft, written, key, false);
    }
    return;
  }
  const current = attempt(key, kept);
  const settle = keepWhileSent(draft, written, key);
  try {
    await deliverAgain(kept, current, (waits) =>
      wasUploading ? withFiles(kept, written, draft, current, waits) : Promise.resolve(kept),
    );
    if (stillSignedInHere() && !going.has(key)) {
      settle();
    }
  } catch (error) {
    if (going.get(key) === current) {
      if (named(error, "Gone")) {
        going.delete(key);
      } else {
        letGo(key, error);
      }
    }
    if (!stillSignedInHere() || going.has(key)) {
      return;
    }
    settle();
    if (named(error, "Gone")) {
      return;
    }
    offerRetry(draft, written, key, false);
    if (!wasTakenBack(error)) {
      const { text, signedOut } = problemOf(error);
      const where = kept.kind === "message" ? "its chat" : "New agent";
      refused({
        text: `A message wasn’t sent: ${asSentence(text)} It is back in ${where}.`,
        signedOut,
        opens: kept.kind === "message" ? `/a/${kept.agent}` : "/new",
      });
    }
  }
}

const isOwnersHere = (kept: Kept): boolean => isFor(kept, currentOwner());

function sendEachAgain(found: Iterable<Kept>): void {
  const waiting = [...found].toSorted((a, b) => a.at - b.at);
  lastAt = Math.max(lastAt, waiting.at(-1)?.at ?? 0);
  for (const kept of waiting) {
    if (isOwnersHere(kept) && !going.has(kept.key)) {
      void sendAgain(kept);
    }
  }
}

// agent-default (not a user rule): 2027-01-01 — how long a file that was picked and never sent stays on the device, as long as the rest it keeps (`SIGNED_IN_MS`).
const FILE_MS = 7 * 24 * 60 * 60 * 1000;

/** Sends what only the second copy still has. */
async function sendFromCopies(): Promise<void> {
  const owner = currentOwner();
  if (!keepsFiles()) {
    return;
  }
  if (owner !== undefined) {
    await tidyStore(owner, Date.now() - FILE_MS);
  }
  const copies = await sendsKept();
  if (!stillSignedInHere(owner)) {
    return;
  }
  const lost = [...copies].flatMap(([key, value]) =>
    isPosted(value, key) && isOwnersHere(value) && !going.has(key) && !hasUnsent(nameOf(key))
      ? [value]
      : [],
  );
  if (lost.length > 0) {
    note("sent from the second copy", { messages: lost.length });
    sendEachAgain(lost);
  }
}

let reading = Promise.resolve();

/** Once all that waits to be sent is known, so that none of it is taken for a send that was cut off. */
export const outboxRead = (): Promise<void> => reading;

/** Goes on with what the last page here could not send. Call it before any message box shows. */
export function sendWhatWaits(): void {
  if (!stillSignedInHere()) {
    return;
  }
  sendEachAgain(unsentOf(KIND, isPosted).values());
  reading = sendFromCopies();
}
