import type { ComposerValue } from "@earendil-works/elanor-react";
import type { TimelineFile } from "../src/timeline.ts";
import { fileMark, imageMark } from "../src/image-marks.ts";
import { isDraftKey } from "../src/drafts.ts";
import type { UnreadMessage } from "../src/timeline-view.ts";
import { api } from "./api.ts";
import { ownerSignal, stillSignedInHere } from "./owner.ts";
import { wordsAfter } from "./shown.ts";
import {
  dropUnsent,
  inTab,
  hasUnsent,
  isStoredObject,
  parkWriting,
  pickUpWriting,
  putDraft,
  writtenJson,
  tabNames,
  namesIn,
  putUnsentJson,
  unsentOf,
} from "./unsent.ts";

export type CommentChip = {
  kind: "comment";
  id: string;
  label: string;
  on: string;
  code: string;
  text: string;
  place?: {
    file: string;
    start: number;
    end: number;
    page?: number;
    spot?: { x: number; y: number };
  };
  isProse?: boolean;
};

export type MessageChip =
  | {
      kind: "file";
      id: string;
      label: string;
      type?: string;
      file?: TimelineFile;
      voice?: boolean;
    }
  | { kind: "quote"; id: string; label: string; text: string }
  | { kind: "path"; id: string; label: string; path: string }
  | CommentChip
  | { kind: "answer"; id: string; label: string; page: string; text: string; state: unknown }
  | { kind: "reply"; id: string; label: string; question: string; option: string };

export type Message = ComposerValue<MessageChip>;

export type FileChip = Extract<MessageChip, { kind: "file" }>;

export type Written = { text: string; files: Array<string> };

function isChip(chip: unknown): chip is MessageChip {
  if (!isStoredObject(chip) || typeof chip.id !== "string" || typeof chip.label !== "string") {
    return false;
  }
  const { file, place } = chip;
  switch (chip.kind) {
    case "file":
      return (
        (chip.type === undefined || typeof chip.type === "string") &&
        (chip.voice === undefined || typeof chip.voice === "boolean") &&
        (file === undefined ||
          (isStoredObject(file) &&
            typeof file.id === "string" &&
            typeof file.name === "string" &&
            typeof file.contentType === "string" &&
            typeof file.size === "number"))
      );
    case "comment":
      return (
        typeof chip.on === "string" &&
        typeof chip.code === "string" &&
        typeof chip.text === "string" &&
        (place === undefined ||
          (isStoredObject(place) &&
            typeof place.file === "string" &&
            typeof place.start === "number" &&
            typeof place.end === "number"))
      );
    case "quote":
      return typeof chip.text === "string";
    case "answer":
      return typeof chip.text === "string" && typeof chip.page === "string";
    case "path":
      return typeof chip.path === "string";
    case "reply":
      return typeof chip.question === "string" && typeof chip.option === "string";
    default:
      return false;
  }
}

export const isMessage = (value: unknown): value is Message =>
  Array.isArray(value) && value.every((part: unknown) => typeof part === "string" || isChip(part));

export const fileChipsOf = (message: Message): Array<FileChip> =>
  message.flatMap((part) => (typeof part !== "string" && part.kind === "file" ? [part] : []));

export const uploadedIn = (message: Message): Array<string> =>
  fileChipsOf(message).flatMap(({ file }) => (file === undefined ? [] : [file.id]));

export const isPicture = ({ type, file }: FileChip): boolean =>
  (file?.contentType ?? type ?? "").startsWith("image/");

const quoted = (text: string): string => text.replaceAll(/^/gm, "> ");

function blockOf(part: Message[number]): string | undefined {
  if (typeof part === "string") {
    return undefined;
  }
  switch (part.kind) {
    case "quote":
      return quoted(part.text);
    case "answer":
      return part.text;
    case "comment": {
      const { on, code, text, isProse } = part;
      if (code === "") {
        return `On ${on}:\n\n${text}`;
      }
      if (isProse === true) {
        return `On ${on}:\n${quoted(code)}\n\n${text}`;
      }
      const fence = "`".repeat(
        Math.max(3, ...Array.from(code.matchAll(/`+/g), ([ticks]) => ticks.length + 1)),
      );
      return `On ${on}:\n${fence}\n${code}\n${fence}\n\n${text}`;
    }
    default:
      return undefined;
  }
}

export function toSend(message: Message): Written {
  const files: Array<string> = [];
  let voice = false;
  let pictures = 0;
  let isAfterMark = false;
  const spaced = message.flatMap((part, index): Message => {
    const previous = message[index - 1];
    const isMark = typeof part !== "string" && part.kind === "file" && !part.voice;
    const needsSpace = isMark
      ? isAfterMark || (typeof previous === "string" && /\S$/.test(previous))
      : isAfterMark && typeof part === "string" && /^[\p{L}\p{N}]/u.test(part);
    isAfterMark = isMark;
    return needsSpace ? [" ", part] : [part];
  });
  const paragraphs: Array<string> = [];
  let words = "";
  const endWords = () => {
    paragraphs.push(words.replaceAll(/[ \u00a0]*\n{2,}[ \u00a0]*/g, "\n\n").trim());
    words = "";
  };
  for (const [index, part] of spaced.entries()) {
    const block = blockOf(part);
    if (block !== undefined) {
      endWords();
      paragraphs.push(block);
    } else if (typeof part === "string") {
      const about = spaced[index - 1];
      words +=
        typeof about === "object" && about.kind === "reply" && /\S/.test(part)
          ? wordsAfter(about.option, part)
          : part;
    } else if (part.kind === "path") {
      words += `\`${part.path}\``;
    } else if (part.kind === "reply") {
      const after = spaced
        .slice(index + 1)
        .find((one) => typeof one !== "string" || /\S/.test(one));
      const joined = typeof after === "object" ? "\n\n" : "";
      words += `\n\n${part.question}\n→ ${part.option}${joined}`;
    } else if (part.kind === "file") {
      if (part.file !== undefined) {
        files.push(part.file.id);
      }
      if (part.voice) {
        voice = true;
      } else if (isPicture(part)) {
        pictures += 1;
        words += imageMark(pictures);
      } else {
        words += fileMark(part.label);
      }
    }
  }
  endWords();
  const text = paragraphs.filter((one) => one !== "").join("\n\n");
  return { text: voice && !text ? "Listen to the attached voice message." : text, files };
}

export function toWrite({ text, files }: UnreadMessage): Message {
  const loose: Array<MessageChip> = [];
  const message: Array<string | MessageChip> = [text];
  let pictures = 0;
  for (const file of files) {
    const { id, name: label, contentType: type } = file;
    const chip: FileChip = { kind: "file", id, label, type, file };
    const mark = isPicture(chip) ? imageMark((pictures += 1)) : fileMark(label);
    const at = message.findIndex((part) => typeof part === "string" && part.includes(mark));
    const part = message[at];
    if (typeof part === "string") {
      const from = part.indexOf(mark);
      message.splice(at, 1, part.slice(0, from), chip, part.slice(from + mark.length));
    } else {
      loose.push(chip);
    }
  }
  return [...loose, ...message].filter((part) => part !== "");
}

export const AUDIO_MODEL = "openai-codex/gpt-6.3-astra";

export const needsAudioModel = (message: Message, model: string | undefined): boolean =>
  model !== AUDIO_MODEL &&
  message.some((part) => typeof part !== "string" && part.kind === "file" && part.voice === true);

const flat = (messages: ReadonlyArray<Message>): Message =>
  messages.flatMap((message, index) => (index === 0 ? message : ["\n\n", ...message]));

export const before = (written: Message, now: Message): Message =>
  flat([written, now].filter((message) => message.length > 0));

type Pending = { message: Message; key: string };

type Kept = {
  message: Message;
  revision?: string;
  edit?: string;
  isSaved: boolean;
  unanswered?: ReadonlyArray<string>;
  leaving?: Message;
  pending?: ReadonlyArray<Pending>;
  offered?: ReadonlyArray<Pending>;
};

const messageOf = ({ message, offered }: Kept): Message =>
  offered === undefined ? message : before(flat(offered.map((one) => one.message)), message);

const retryOf = ({ message, offered }: Kept): Pending | undefined =>
  message.length === 0 && offered?.length === 1 ? offered[0] : undefined;

// agent-default (not a user rule): 2027-01-01 — how many saves without an answer are remembered; the Worker takes as many.
const MOST_UNANSWERED = 200;
// agent-default (not a user rule): 2026-12-26 — how long writing rests before the Worker is given the draft.
const SAVE_MS = 700;
// agent-default (not a user rule): 2027-01-01 — how long typing rests before drafts are written to Web Storage.
const WRITE_MS = 250;
// Browsers limit a `keepalive` request, which outlives its page, to 64 KiB.
const MOST_AFTER_PAGE = 60_000;

export type DraftSyncPhase =
  | { readonly state: "local" }
  | { readonly state: "saving" }
  | { readonly state: "held"; readonly holds: number }
  | { readonly state: "synced"; readonly revision: string }
  | { readonly state: "conflict"; readonly copies: number };

type DraftRuntime = {
  due?: ReturnType<typeof setTimeout>;
  flushDue?: ReturnType<typeof setTimeout>;
  dirty?: boolean;
  persistedName?: string | undefined;
  saving?: Promise<void>;
  stopSaving?: AbortController;
  left?: number;
  holds: number;
  copies: number;
  reading?: { next: boolean };
  box?: { take: (message: Message) => void; latest?: Kept | undefined };
  flying: Set<string>;
};

const PREFIX = "draft/";
const UNSENT = "draft/";
const REVISION = "draft-edit/";
const competing = new Map<string, { key: string; kept: Kept; saving: boolean }>();
const runtimes = new Map<string, DraftRuntime>();

function runtimeOf(key: string): DraftRuntime {
  let runtime = runtimes.get(key);
  if (runtime === undefined) {
    runtime = { holds: 0, copies: 0, flying: new Set() };
    runtimes.set(key, runtime);
  }
  return runtime;
}

const isPending = (value: unknown): value is ReadonlyArray<Pending> =>
  Array.isArray(value) &&
  value.every(
    (one: unknown) => isStoredObject(one) && typeof one.key === "string" && isMessage(one.message),
  );

const isKeptDraft = (value: unknown, key: string): value is Kept =>
  isDraftKey(key) &&
  isStoredObject(value) &&
  isMessage(value.message) &&
  typeof value.isSaved === "boolean" &&
  (value.edit === undefined || typeof value.edit === "string") &&
  (value.revision === undefined || typeof value.revision === "string") &&
  (value.unanswered === undefined ||
    (Array.isArray(value.unanswered) &&
      value.unanswered.every((one: unknown) => typeof one === "string"))) &&
  (value.leaving === undefined || isMessage(value.leaving)) &&
  (value.pending === undefined || isPending(value.pending)) &&
  (value.offered === undefined || isPending(value.offered));

function read(key: string): Kept | undefined {
  const latest = runtimes.get(key)?.box?.latest;
  if (latest !== undefined) {
    return latest;
  }
  try {
    const kept: unknown = JSON.parse(inTab(PREFIX + key) ?? "null");
    return isKeptDraft(kept, key) ? kept : undefined;
  } catch {
    return undefined;
  }
}

function unsavedName(key: string, kept: Kept | undefined): string | undefined {
  if (!kept || kept.isSaved) {
    return undefined;
  }
  return kept.edit === undefined ? UNSENT + key : `${REVISION}${key}/${kept.edit}`;
}

function write(key: string, kept: Kept | undefined): void {
  const runtime = runtimes.get(key);
  if (!stillSignedInHere()) {
    if (runtime !== undefined) {
      clearTimeout(runtime.flushDue);
      delete runtime.flushDue;
      runtime.dirty = false;
      delete runtime.persistedName;
    }
    return;
  }
  const previous = runtime?.dirty === true ? runtime.persistedName : unsavedName(key, read(key));
  if (runtime !== undefined) {
    clearTimeout(runtime.flushDue);
    delete runtime.flushDue;
    runtime.dirty = false;
    delete runtime.persistedName;
  }
  const next = unsavedName(key, kept);
  const box = runtime?.box;
  if (box) {
    box.latest = kept;
  }
  const json = kept && writtenJson(kept);
  putDraft(PREFIX + key, json);
  if (previous !== undefined && previous !== next) {
    dropUnsent(previous);
  }
  if (kept && next && json) {
    if (kept.pending === undefined) {
      putUnsentJson(next, json);
    } else {
      const { pending: _, ...draft } = kept;
      putUnsentJson(next, writtenJson(draft));
    }
  }
}

function writeDeferred(key: string, current: Kept | undefined, kept: Kept): void {
  if (!stillSignedInHere()) {
    return;
  }
  attachFlushListeners();
  const runtime = runtimeOf(key);
  if (runtime.dirty !== true) {
    runtime.persistedName = unsavedName(key, current);
    runtime.dirty = true;
  }
  if (runtime.box) {
    runtime.box.latest = kept;
  }
  clearTimeout(runtime.flushDue);
  runtime.flushDue = setTimeout(() => flushDraft(key), WRITE_MS);
}

export function flushDraft(key: string): void {
  const runtime = runtimes.get(key);
  if (runtime?.dirty !== true) {
    return;
  }
  clearTimeout(runtime.flushDue);
  delete runtime.flushDue;
  if (runtime.box?.latest !== undefined) {
    write(key, runtime.box.latest);
  } else {
    runtime.dirty = false;
    delete runtime.persistedName;
  }
}

function flushDrafts(): void {
  for (const [key, runtime] of runtimes) {
    if (runtime.dirty === true) {
      flushDraft(key);
    }
  }
}

let flushListenersAttached = false;
function attachFlushListeners(): void {
  if (flushListenersAttached) {
    return;
  }
  flushListenersAttached = true;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", flushDrafts, { signal: ownerSignal });
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") {
          flushDrafts();
        }
      },
      { signal: ownerSignal },
    );
  }
}

function isDraftEdit(value: unknown, path: string): value is Kept {
  const [key] = path.split("/");
  return (
    key !== undefined && isKeptDraft(value, key) && unsavedName(key, value) === REVISION + path
  );
}

export function adoptUnsentDrafts(): void {
  for (const [key, kept] of unsentOf(UNSENT, isKeptDraft)) {
    const name = unsavedName(key, kept);
    if (name && kept.edit !== undefined) {
      putUnsentJson(name, writtenJson(kept));
      dropUnsent(UNSENT + key);
    } else if (!read(key)) {
      write(key, kept);
    }
  }
  for (const [path, kept] of unsentOf(REVISION, isDraftEdit)) {
    const [key = ""] = path.split("/");
    const current = read(key);
    if (current === undefined) {
      write(key, kept);
    } else if (kept.edit !== current.edit) {
      competing.set(REVISION + path, { key, kept, saving: false });
    }
  }
}

const isFlying = (key: string) => (runtimes.get(key)?.flying.size ?? 0) > 0;

const changes = new EventTarget();

export function watchCopies(key: string, notify: () => void) {
  changes.addEventListener(key, notify);
  return () => changes.removeEventListener(key, notify);
}

export const copiesOf = (key: string) => runtimes.get(key)?.copies ?? 0;

function countCopies(key: string, count: number) {
  if (copiesOf(key) !== count) {
    runtimeOf(key).copies = count;
    changes.dispatchEvent(new Event(key));
  }
}

export function draftSyncPhaseOf(key: string): DraftSyncPhase {
  const runtime = runtimes.get(key);
  if (runtime !== undefined && runtime.holds > 0) {
    return { state: "held", holds: runtime.holds };
  }
  if (runtime?.saving !== undefined) {
    return { state: "saving" };
  }
  const kept = read(key);
  if (kept !== undefined && !kept.isSaved) {
    return { state: "local" };
  }
  const copies = runtime?.copies ?? 0;
  const threshold = kept === undefined || messageOf(kept).length === 0 ? 0 : 1;
  if (copies > threshold) {
    return { state: "conflict", copies };
  }
  return { state: "synced", revision: kept?.revision ?? "" };
}

export const draftRevision = (key: string) => read(key)?.revision ?? "";

function editOf(kept: Kept) {
  return {
    message: messageOf(kept),
    base: kept.revision ?? "",
    revision: kept.edit ?? crypto.randomUUID(),
    replaces: (kept.unanswered ?? []).filter((one) => one !== kept.edit),
  };
}

function sendEdit(key: string, body: ReturnType<typeof editOf>, signal?: AbortSignal) {
  const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  return api.keepDraft(key, body, bytes <= MOST_AFTER_PAGE, signal);
}

function saveCompetingDrafts(): void {
  for (const [name, one] of competing) {
    if (one.saving) {
      continue;
    }
    if (!hasUnsent(name)) {
      competing.delete(name);
      continue;
    }
    one.saving = true;
    void sendEdit(one.key, editOf(one.kept)).then(
      ({ count }) => {
        if (competing.get(name) === one && stillSignedInHere()) {
          dropUnsent(name);
          competing.delete(name);
          countCopies(one.key, Math.max(copiesOf(one.key), count));
        }
      },
      () => {
        one.saving = false;
      },
    );
  }
}

function save(key: string): Promise<void> {
  flushDraft(key);
  const runtime = runtimeOf(key);
  clearTimeout(runtime.due);
  delete runtime.due;
  if (ownerSignal.aborted || runtime.holds > 0) {
    return Promise.resolve();
  }
  if (runtime.saving !== undefined) {
    return runtime.saving.then(() => save(key));
  }
  const kept = read(key);
  if (kept === undefined || kept.isSaved) {
    return Promise.resolve();
  }
  const body = editOf(kept);
  delete runtime.reading;
  write(key, {
    ...kept,
    edit: body.revision,
    unanswered: [...body.replaces, body.revision].slice(-MOST_UNANSWERED),
  });
  const stop = new AbortController();
  runtime.stopSaving = stop;
  const work = sendEdit(key, body, stop.signal)
    .then(
      ({ count }) => {
        const now = read(key);
        if (!now) {
          return;
        }
        const isSaved = now.edit === body.revision;
        const revision = body.message.length === 0 ? "" : body.revision;
        const isGone =
          isSaved && !revision && now.leaving === undefined && now.pending === undefined;
        const { unanswered = [], ...rest } = now;
        const left = unanswered.filter(
          (one) => one !== body.revision && !body.replaces.includes(one),
        );
        write(
          key,
          isGone
            ? undefined
            : { ...rest, revision, isSaved, ...(left.length > 0 && { unanswered: left }) },
        );
        if (revision) {
          delete runtime.left;
        } else {
          runtime.left = count;
        }
        countCopies(key, count === 1 && revision ? 0 : count);
      },
      () => {},
    )
    .finally(() => {
      if (runtime.saving === work) {
        delete runtime.saving;
        delete runtime.stopSaving;
      }
    });
  runtime.saving = work;
  return work;
}

function saveSoon(key: string): void {
  const runtime = runtimeOf(key);
  clearTimeout(runtime.due);
  delete runtime.due;
  if (!ownerSignal.aborted && runtime.holds === 0) {
    runtime.due = setTimeout(() => void save(key), SAVE_MS);
  }
}

export function storeDraft(key: string, message: Message, defer = false): void {
  const kept = read(key);
  const leaving = isFlying(key) ? kept?.leaving : undefined;
  const previous = kept === undefined ? [] : messageOf(kept);
  if (
    kept?.leaving === leaving &&
    previous.length === message.length &&
    previous.every((part, index) => {
      const next = message[index];
      return (
        part === next ||
        (typeof part === "object" &&
          typeof next === "object" &&
          JSON.stringify(part) === JSON.stringify(next))
      );
    })
  ) {
    return;
  }
  const runtime = runtimes.get(key);
  const edit =
    kept !== undefined &&
    !kept.isSaved &&
    kept.edit !== undefined &&
    runtime?.saving === undefined &&
    !(kept.unanswered?.includes(kept.edit) ?? false)
      ? kept.edit
      : crypto.randomUUID();
  const nextKept: Kept = {
    message,
    revision: kept?.revision ?? "",
    edit,
    isSaved: false,
    ...(kept?.unanswered !== undefined && { unanswered: kept.unanswered }),
    ...(leaving !== undefined && { leaving }),
    ...(kept?.pending !== undefined && { pending: kept.pending }),
  };
  if (defer && message.length > 0 && runtime?.box !== undefined) {
    writeDeferred(key, kept, nextKept);
  } else {
    write(key, nextKept);
  }
  saveSoon(key);
}

export function placeFile(key: string, id: string, file: TimelineFile): void {
  const place = (message: Message): Message =>
    message.map((part) =>
      typeof part !== "string" && part.kind === "file" && part.id === id
        ? { ...part, label: file.name, file }
        : part,
    );
  const kept = read(key);
  if (kept?.pending !== undefined) {
    write(key, {
      ...kept,
      pending: kept.pending.map((one) => ({ ...one, message: place(one.message) })),
    });
  }
  if (kept !== undefined) {
    storeDraft(key, place(messageOf(kept)));
  }
}

export async function holdDraft(key: string): Promise<() => void> {
  flushDraft(key);
  const runtime = runtimeOf(key);
  runtime.holds += 1;
  clearTimeout(runtime.due);
  delete runtime.due;
  runtime.stopSaving?.abort(new DOMException("The message is sent instead.", "AbortError"));
  await runtime.saving;
  return () => {
    runtime.holds = Math.max(0, runtime.holds - 1);
    if (runtime.holds === 0) {
      void save(key);
    }
  };
}

export function isFileSending(key: string, id: string): boolean {
  const active = runtimes.get(key)?.flying;
  return (
    active !== undefined &&
    active.size > 0 &&
    (read(key)?.pending?.some(
      (one) => active.has(one.key) && fileChipsOf(one.message).some((chip) => chip.id === id),
    ) ??
      false)
  );
}

export const pendingMessage = (key: string, id: string): Message | undefined =>
  read(key)?.pending?.find((one) => one.key === id)?.message;

export function keepWhileSent(key: string, message: Message, id: string): () => void {
  const runtime = runtimeOf(key);
  runtime.flying.add(id);
  const { leaving: _, ...kept } = read(key) ?? { message: [], isSaved: true };
  const others = (kept.pending ?? []).filter((one) => one.key !== id);
  write(key, { ...kept, pending: [...others, { key: id, message }] });
  return () => {
    runtime.flying.delete(id);
    const now = read(key);
    if (now?.pending === undefined) {
      return;
    }
    const { pending, ...rest } = now;
    const left = pending.filter((one) => one.key !== id);
    const isGone = left.length === 0 && rest.message.length === 0 && !rest.offered && rest.isSaved;
    write(key, isGone ? undefined : { ...rest, ...(left.length > 0 && { pending: left }) });
  };
}

function offer(
  key: string,
  kept: Kept,
  offered: ReadonlyArray<Pending>,
  pending: ReadonlyArray<Pending>,
) {
  const next = {
    message: kept.message,
    revision: kept.revision ?? "",
    edit: crypto.randomUUID(),
    isSaved: false,
    ...(kept.unanswered !== undefined && { unanswered: kept.unanswered }),
    ...(offered.length > 0 && { offered }),
    ...(pending.length > 0 && { pending }),
  };
  write(key, next);
  saveSoon(key);
  return { message: messageOf(next), retry: retryOf(next)?.key };
}

export function recoverDraft(key: string, received: ReadonlySet<string>) {
  const kept = read(key);
  if (kept === undefined || (!kept.pending && !kept.offered)) {
    return undefined;
  }
  const active = runtimes.get(key)?.flying;
  const pending = kept.pending ?? [];
  const offered = kept.offered ?? [];
  const interrupted = pending.filter((one) => !active?.has(one.key));
  const missing = offered.filter((one) => !received.has(one.key));
  if (interrupted.length === 0 && missing.length === offered.length) {
    return undefined;
  }
  return offer(
    key,
    kept,
    [...interrupted.filter((one) => !received.has(one.key)), ...missing],
    pending.filter((one) => active?.has(one.key)),
  );
}

export function offerRetry(key: string, message: Message, id: string, alreadyShown: boolean): void {
  const kept = read(key) ?? { message: [], isSaved: true };
  offer(key, kept, [{ key: id, message }, ...(kept.offered ?? [])], kept.pending ?? []);
  if (!alreadyShown) {
    runtimes.get(key)?.box?.take(message);
  }
}

export function retryDraft(key: string): Pending | undefined {
  const kept = read(key);
  return kept && retryOf(kept);
}

export function storedDraft(key: string): Message {
  const kept = read(key);
  const draft = kept === undefined ? [] : messageOf(kept);
  return isFlying(key) || kept?.leaving === undefined ? draft : before(kept.leaving, draft);
}

export function takeReturned(key: string, take: (message: Message) => void): () => void {
  const runtime = runtimeOf(key);
  runtime.box = { take };
  return () => {
    if (runtime.box?.take === take) {
      flushDraft(key);
      delete runtime.box;
    }
  };
}

export function returnToDraft(key: string, message: Message): void {
  storeDraft(key, before(message, storedDraft(key)));
  runtimes.get(key)?.box?.take(message);
}

export async function newerDraft(
  key: string,
  accepts: () => boolean = () => true,
  next = false,
  signal?: AbortSignal,
): Promise<Message | undefined> {
  if (next) {
    await save(key);
    if (read(key)?.isSaved === false) {
      throw new Error("Couldn’t save this draft. Try switching again when it’s saved.");
    }
  }
  const kept = read(key);
  if (kept?.isSaved === false || isFlying(key) || kept?.pending !== undefined) {
    return undefined;
  }
  const revision = kept?.revision ?? "";
  const runtime = runtimeOf(key);
  if (!next && runtime.reading?.next) {
    return undefined;
  }
  const request = { next };
  runtime.reading = request;
  try {
    const remote = await api.draft(key, revision, next, signal);
    signal?.throwIfAborted();
    const now = read(key);
    if (
      runtime.reading !== request ||
      now?.isSaved === false ||
      (now?.revision ?? "") !== revision ||
      isFlying(key) ||
      now?.pending !== undefined
    ) {
      return undefined;
    }
    const isLeftOver =
      !next && revision === "" && runtime.left !== undefined && remote.count <= runtime.left;
    const take = !isLeftOver && accepts();
    countCopies(
      key,
      remote.count === 1 && (take || revision === remote.revision) ? 0 : remote.count,
    );
    if (!take || (remote.revision === kept?.revision && !next)) {
      return undefined;
    }
    write(key, { message: remote.message, revision: remote.revision, isSaved: true });
    return remote.message;
  } finally {
    if (runtime.reading === request) {
      delete runtime.reading;
    }
  }
}

const keysHere = (): Array<string> =>
  [...tabNames()].flatMap((name) => (name.startsWith(PREFIX) ? [name.slice(PREFIX.length)] : []));

export const awaitingWriter = (): boolean =>
  [...tabNames()].some((name) => name.startsWith("waiting/"));
let resumed: string | undefined;

export function forgetSavedDrafts(owner?: string, leavesDevice = true): void {
  flushDrafts();
  resumed = undefined;
  for (const runtime of runtimes.values()) {
    clearTimeout(runtime.due);
    clearTimeout(runtime.flushDue);
  }
  runtimes.clear();
  competing.clear();
  for (const key of keysHere()) {
    const kept = read(key);
    if (
      kept?.isSaved === true &&
      kept.leaving === undefined &&
      kept.pending === undefined &&
      kept.offered === undefined
    ) {
      sessionStorage.removeItem(PREFIX + key);
    }
  }
  parkWriting(owner, leavesDevice);
}

export function resumeDrafts(owner?: string): void {
  if (owner === undefined || resumed !== owner) {
    resumed = owner;
    pickUpWriting(owner);
  }
}

export function saveDrafts(): void {
  flushDrafts();
  saveCompetingDrafts();
  for (const key of keysHere()) {
    if ((runtimes.get(key)?.holds ?? 0) === 0) {
      void save(key);
    }
  }
}

export function adoptOldDrafts(): void {
  for (const name of namesIn(localStorage)) {
    const [kind, key] = name.split("/");
    if ((kind === "draft" || kind === "leaving") && key !== undefined && isDraftKey(key)) {
      try {
        const old: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
        if (isMessage(old)) {
          const kept = storedDraft(key);
          storeDraft(key, kind === "leaving" ? before(old, kept) : before(kept, old));
        }
      } catch {
        // Unreadable JSON is no draft.
      }
      localStorage.removeItem(name);
    }
  }
}
