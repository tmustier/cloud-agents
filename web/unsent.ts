import type { JsonObject } from "@earendil-works/pi-durable";
import type { Message } from "./draft.ts";
import type { Replies } from "./replies-kept.ts";
import { holdsDevice, isOwner, session, stillSignedInHere } from "./owner.ts";

type Writing = { message: Message } | { written: Message } | Pick<Replies, "words">;

const PREFIX = "unsent/";
const SPARE = "kept/chat/";
const inMemory = new Map<string, string | null>();

/** Every name `storage` has something under. */
export function namesIn(storage: Storage): Array<string> {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "");
}

export const isUnsent = (name: string): boolean => name.startsWith(PREFIX);
const isWriting = (name: string): boolean => isUnsent(name) || name.startsWith("draft/");
const parkedFor = (owner: string) => `waiting/${encodeURIComponent(owner)}/`;

/** A tab's draft can outlive the device marker, even across a rollback to an earlier page. */
export function writtenJson<T extends Writing>(value: T): string {
  return JSON.stringify({ ...value, writer: session?.owner });
}

export const isStoredObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parse(raw: string): JsonObject | undefined {
  try {
    const saved: unknown = JSON.parse(raw);
    return isStoredObject(saved) ? saved : undefined;
  } catch {
    return undefined;
  }
}

function writerOf(saved: JsonObject | undefined): string | undefined {
  if (saved) {
    if (isOwner(saved.writer)) {
      return saved.writer;
    }
    if (isOwner(saved.owner)) {
      return saved.owner;
    }
  }
  return undefined;
}

export function inTab(name: string): string | null {
  const newer = inMemory.get(name);
  return newer !== undefined ? newer : sessionStorage.getItem(name);
}

function setInTab(name: string, value: string | null): void {
  inMemory.delete(name);
  if (value === null) {
    sessionStorage.removeItem(name);
    return;
  }
  try {
    sessionStorage.setItem(name, value);
  } catch {
    inMemory.set(name, value);
  }
}

function put(name: string, value: string | null): void {
  if (!stillSignedInHere()) {
    return;
  }
  if (!isUnsent(name) || (session !== undefined && !holdsDevice())) {
    setInTab(name, value);
    return;
  }
  if (value === null) {
    localStorage.removeItem(name);
    setInTab(name, null);
    return;
  }
  try {
    localStorage.setItem(name, value);
  } catch {
    for (const spare of namesIn(localStorage).filter((one) => one.startsWith(SPARE))) {
      localStorage.removeItem(spare);
    }
    try {
      localStorage.setItem(name, value);
    } catch {
      setInTab(name, value);
      if (!inMemory.has(name)) {
        localStorage.removeItem(name);
      }
      return;
    }
  }
  setInTab(name, null);
}

export function putDraft(name: string, json: string | undefined): void {
  put(name, json ?? null);
}

export function putUnsent<T extends Writing>(name: string, value: T): void {
  putUnsentJson(name, writtenJson(value));
}

/** Like `putUnsent`, when the tab already encoded the value for its own copy. */
export function putUnsentJson(name: string, json: string): void {
  put(PREFIX + name, json);
}

export function dropUnsent(name: string): void {
  put(PREFIX + name, null);
}

export function hasUnsent(name: string): boolean {
  const key = PREFIX + name;
  return (localStorage.getItem(key) ?? inTab(key)) !== null;
}

/** The current copy of one unsent item, until its writer leaves. */
export function unsentAt(name: string): JsonObject | undefined {
  if (!stillSignedInHere()) {
    return undefined;
  }
  const key = PREFIX + name;
  const json = inTab(key) ?? localStorage.getItem(key);
  const value = json === null ? undefined : parse(json);
  const writer = writerOf(value);
  return writer === undefined || session === undefined || writer === session.owner
    ? value
    : undefined;
}

export const tabNames = () => new Set([...namesIn(sessionStorage), ...inMemory.keys()]);

/** What was put under names that start with `kind`, by the rest of the name. */
export function unsentOf(kind: string): Map<string, unknown>;
export function unsentOf<T>(
  kind: string,
  valid: (value: unknown, key: string) => value is T,
): Map<string, T>;
export function unsentOf(
  kind: string,
  valid?: (value: unknown, key: string) => boolean,
): Map<string, unknown> {
  const found = new Map<string, unknown>();
  if (!stillSignedInHere()) {
    return found;
  }
  const prefix = PREFIX + kind;
  for (const name of new Set([...tabNames(), ...namesIn(localStorage)])) {
    if (!name.startsWith(prefix)) {
      continue;
    }
    const key = name.slice(prefix.length);
    const value = unsentAt(kind + key);
    if (value !== undefined && (valid === undefined || valid(value, key))) {
      found.set(key, value);
    }
  }
  return found;
}

function park(name: string, value: string, previous?: string): void {
  const recorded = writerOf(parse(value));
  const owner = recorded ?? previous;
  const prefix = owner === undefined ? `unattributed/${crypto.randomUUID()}/` : parkedFor(owner);
  setInTab(prefix + name, value);
  if (
    recorded !== undefined &&
    inMemory.has(prefix + name) &&
    sessionStorage.getItem(name) === null
  ) {
    setInTab(name, value);
    inMemory.set(name, null);
  }
}

/** Takes the unfinished work off the device and keeps it only in this tab, under its writer's name. */
export function parkWriting(previous: string | undefined, leavesDevice: boolean): void {
  if (leavesDevice) {
    for (const name of namesIn(localStorage).filter(isUnsent)) {
      const value = localStorage.getItem(name);
      localStorage.removeItem(name);
      if (value !== null) {
        park(name, value, previous);
      }
    }
  }
  for (const name of tabNames()) {
    if (isWriting(name)) {
      const value = inTab(name);
      if (value !== null) {
        setInTab(name, null);
        park(name, value, previous);
      }
    }
  }
}

/** Includes a tab reopened after a sign-out it slept through. */
export function pickUpWriting(owner?: string): void {
  const names = tabNames();
  for (const name of names) {
    if (!isWriting(name)) {
      continue;
    }
    const value = inTab(name);
    if (value !== null) {
      const previous = writerOf(parse(value));
      if (previous !== undefined && previous !== owner) {
        setInTab(name, null);
        park(name, value, previous);
      }
    }
  }
  if (owner === undefined) {
    return;
  }
  const prefix = parkedFor(owner);
  for (const name of names) {
    if (name.startsWith(prefix)) {
      const value = inTab(name);
      if (value !== null) {
        setInTab(name, null);
        setInTab(name.slice(prefix.length), value);
      }
    }
  }
}
