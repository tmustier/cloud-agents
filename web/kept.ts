import type { JsonObject } from "@earendil-works/pi-durable";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Known } from "../clients/pi-roam/shared/chat-model.ts";
import { applyTimelineEvent, joinKnown, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline, TimelineEvent, TimelineLive } from "../src/timeline.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { earlierContextOf } from "../src/earlier-context.ts";
import { parseSharing } from "../src/sharing.ts";
import { api } from "./api.ts";
import { cachedAgents, cachedApprovals } from "./cached-rows.ts";
import type { Approval, Models, Workspace } from "./api.ts";
import { forgetSavedDrafts, resumeDrafts } from "./draft.ts";
import {
  canPersist,
  clearKeptMedia,
  confirmOwner,
  departure,
  isOwner,
  ownerSignal,
  reserveSession,
  SESSION,
  session,
  stillSignedInHere,
  readDeviceSession,
} from "./owner.ts";
export { forgetAll, onDeparture as onForget, stillSignedInHere } from "./owner.ts";
import { compactTask } from "../clients/pi-roam/shared/task-preview.ts";
import { note } from "./note.ts";
import { isReading, whileReading } from "./reading.ts";
import { namesIn } from "./unsent.ts";

type Place = {
  row: string | undefined;
  top: number;
  through?: number | undefined;
  /** When it was left, if that was at its end. */
  endedAt?: number;
};
export type KeptChat = { timeline: Timeline; known: Known; place?: Place | undefined };
/** A chat to fetch ahead: read again when older than `updatedAt`, and `isPersisted` when the device is to keep it. */
export type Wanted = { id: string; updatedAt: number | undefined; isPersisted: boolean };
type DeviceChat = Known & {
  live: TimelineLive;
  updatedAt?: number;
  place?: Place;
  revision?: string;
};

// agent-default (not a user rule): 2026-12-26 — chats kept in memory, so that one seen before opens at once.
const MOST_CHATS = 40;
// agent-default (not a user rule): 2026-12-29 — recent chats kept on the device, so that they open at once and without a connection.
const DEVICE_CHATS = 12;
// agent-default (not a user rule): 2026-12-29 — how much of the end of a chat the device keeps; a browser gives a page about 5 MB for everything.
const DEVICE_CHAT_CHARS = 100_000;
// agent-default (not a user rule): 2026-12-29 — how many chats are fetched ahead at the same time.
const AHEAD_AT_ONCE = 3;
// agent-default (not a user rule): 2026-12-27 — how long after streaming pauses a chat is written to the device.
const PERSIST_MS = 800;
// agent-default (not a user rule): 2026-12-26 — a chat fetched ahead is given up after this long.
const AHEAD_MS = 15_000;
// agent-default (not a user rule): 2026-12-27 — how long a stream warmed on touch-down waits to be claimed.
const WARM_MS = 4000;
// agent-default (not a user rule): 2026-12-27 — how long HTML bootstrap data counts as fresh on mount.
const BOOT_FRESH_MS = 3000;

// agent-default (not a user rule): 2026-12-29 — what the device keeps goes once the page has not been signed in for this long.
const SIGNED_IN_MS = 7 * 24 * 60 * 60 * 1000;
// agent-default (not a user rule): 2026-12-29 — how often the device notes that the page is still signed in.
const NOTED_MS = 60_000;

const PREFIX = "kept/";
const SIGNED_IN_AT = `${PREFIX}signed-in-at`;
const LIST = `${PREFIX}list/2`;
const FULL_TASK_LIST = `${PREFIX}list/1`;
const SAVED_AT = `${PREFIX}list-saved-at`;
const AGENTS = `${PREFIX}agents/2`;
const APPROVALS = `${PREFIX}approvals/1`;
const MODELS = `${PREFIX}models/1`;
const WORKSPACE = `${PREFIX}workspace/2`;
const ANSWER_PREFIX = `${PREFIX}answer/`;
const CHAT_INDEX = `${PREFIX}chats/1`;
const CHAT_PREFIX = `${PREFIX}chat/`;

/** Whether `name` holds what a sign-out takes off the device. */
export const isKept = (name: string): boolean => name.startsWith(PREFIX);

const chats = new Map<string, KeptChat>();
const chatVersions = new Map<string, number>();
type Prefetch = {
  signal: AbortSignal;
  ahead: Map<string, { read: Promise<void>; wanted: Wanted }>;
  wanted: Array<Wanted>;
  fetching: number;
};
let prefetch: Prefetch | undefined;
const pendingPersist = new Map<string, ReturnType<typeof setTimeout>>();

type BootPayload = {
  cursor?: string;
  agents?: Array<AgentRow>;
  approvals?: Array<Approval>;
  drafts?: unknown;
  models?: Models;
  workspace?: Workspace;
  chat?: { id: string; snapshot: Extract<TimelineEvent, { type: "snapshot" }> };
  sinceAsked?: { id: string; updatedAt: number; since: SinceAsked };
};

let bootRead = false;
let bootedAt = 0;
let bootedChatId: string | undefined;
let bootedBrief: { id: string; updatedAt: number; since: SinceAsked } | undefined;
let knownDrafts: Record<string, string> | undefined;
const draftListeners = new Set<() => void>();

function isDraftMap(value: unknown): value is Record<string, string> {
  return record(value) && Object.values(value).every((one) => typeof one === "string");
}

function sameDrafts(
  before: Record<string, string> | undefined,
  after: Record<string, string>,
): boolean {
  if (before === undefined) {
    return false;
  }
  const beforeKeys = Object.keys(before);
  const afterKeys = Object.keys(after);
  return (
    beforeKeys.length === afterKeys.length &&
    afterKeys.every((key) => Object.hasOwn(before, key) && before[key] === after[key])
  );
}

function setKnownDrafts(next: Record<string, string>): void {
  if (ownerSignal.aborted || sameDrafts(knownDrafts, next)) {
    return;
  }
  knownDrafts = { ...next };
  for (const listener of draftListeners) {
    listener();
  }
}

/** Records the latest remote draft revisions from `#boot` or `GET /api/list`. */
export function noteRemoteDrafts(drafts: Record<string, string>): void {
  setKnownDrafts(drafts);
}

/** Remote draft revision for `key` from the server: `undefined` before known, `null` when absent, or its revision string. */
export function knownRemoteDraft(key: string): string | null | undefined {
  ensureBoot();
  if (knownDrafts === undefined) {
    return undefined;
  }
  return Object.hasOwn(knownDrafts, key) ? (knownDrafts[key] ?? null) : null;
}

/** Subscribes to changes in the server's known remote draft map. */
export function watchKnownDrafts(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
}

const hasDevice = (): boolean => typeof document !== "undefined";

function workspaceOwner(workspace: Workspace | undefined): string | undefined {
  const owner = workspace?.me?.owner;
  return isOwner(owner) ? owner : undefined;
}

const deviceOwner = () => session?.owner ?? workspaceOwner(readJson<Workspace>(WORKSPACE));

let notedAt = 0;
function startSession(owner: string | undefined): void {
  const previous = deviceOwner();
  if (previous !== owner) {
    clearDevice(previous === undefined);
    clearKeptMedia();
    if (previous !== undefined) {
      forgetSavedDrafts(previous);
    }
    notedAt = 0;
  }
  if (session === undefined || session.owner !== owner) {
    reserveSession(owner);
  }
  resumeDrafts(owner);
}

/** Reserves the sign-in before the first request, including when there was no bootstrap. */
function beginListRead(): void {
  if (session === undefined && hasDevice() && stillSignedInHere()) {
    startSession(deviceOwner());
  }
}

/** A different owner starts with a fresh page, rather than inheriting any of this one's work. */
export function noteSignedIn(owner?: string): void {
  if (!hasDevice() || !stillSignedInHere(owner)) {
    return;
  }
  if (owner !== undefined) {
    confirmOwner(owner);
    resumeDrafts(owner);
  }
  if (Date.now() - notedAt > NOTED_MS && canPersist()) {
    notedAt = Date.now();
    writeJson(SIGNED_IN_AT, notedAt);
  }
}

function clearDevice(keepReservation = false): void {
  for (const name of namesIn(localStorage).filter(isKept)) {
    if (!keepReservation || name !== SESSION) {
      localStorage.removeItem(name);
    }
  }
}

function readJson<T>(key: string, parse?: (raw: unknown) => T | undefined): T | undefined {
  if (!hasDevice() || !stillSignedInHere()) {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) {
      return undefined;
    }
    const value: unknown = JSON.parse(raw);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this module writes these keys.
    return parse === undefined ? (value as T) : parse(value);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!canPersist()) {
    return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full store only costs the head start.
  }
}

function knownOf(source: Known): Known {
  const { entries, earlier, opening, prompt, beforePrompt, gaps } = source;
  return {
    entries,
    ...(earlier !== undefined && { earlier }),
    ...(opening !== undefined && { opening }),
    ...(prompt !== undefined && { prompt }),
    ...(beforePrompt !== undefined && { beforePrompt }),
    ...(gaps !== undefined && gaps.length > 0 && { gaps }),
  };
}

/** Keeps older pages alongside the live window, unless a new build has replaced it. */
export function chatFrom(timeline: Timeline, before?: KeptChat): KeptChat {
  const previous = before?.timeline.revision === timeline.revision ? before : undefined;
  const known =
    previous?.timeline.entries === timeline.entries &&
    previous.timeline.earlier === timeline.earlier &&
    previous.timeline.opening === timeline.opening &&
    previous.timeline.prompt === timeline.prompt &&
    previous.timeline.beforePrompt === timeline.beforePrompt
      ? previous.known
      : joinKnown(previous?.known, knownOf(timeline), previous?.timeline.earlier);
  return { timeline, known };
}

/** The end of a chat that fits on the device, from where earlier messages can be read. */
export function endOf(known: Known, reserved = 0): Known {
  const { entries, earlier, opening, prompt, beforePrompt, gaps } = known;
  let room = DEVICE_CHAT_CHARS - reserved;
  let from = entries.length;
  while (from > 0) {
    room -= JSON.stringify(entries[from - 1]).length + (from === entries.length ? 0 : 1);
    if (room < 0) {
      const keptEntries = entries.slice(from);
      const through = (id: number | undefined) =>
        gaps?.find((gap) => gap.after === id)?.through ?? id;
      const dropped = entries.slice(0, from);
      const isHelper = (opening ?? prompt ?? entries[0])?.source === "agent";
      const older = prompt === undefined ? dropped : [prompt, ...dropped];
      const context = earlierContextOf(older, keptEntries[0], isHelper);
      const firstKept = keptEntries[0]?.id ?? Number.POSITIVE_INFINITY;
      const keptGaps = gaps?.filter((gap) => gap.after >= firstKept);
      return knownOf({
        entries: keptEntries,
        earlier: through(dropped.at(-1)?.id),
        opening: opening ?? context.opening,
        prompt: context.prompt,
        beforePrompt:
          context.prompt === undefined
            ? undefined
            : context.prompt === prompt
              ? beforePrompt
              : context.prompt === dropped[0]
                ? earlier
                : through(context.beforePrompt),
        gaps: keptGaps,
      });
    }
    from -= 1;
  }
  return knownOf({ entries, earlier, opening, prompt, beforePrompt, gaps });
}

function deviceCopy(chat: KeptChat, updatedAt: number | undefined): string | undefined {
  const { live, revision } = chat.timeline;
  const metadata = { live, updatedAt, place: chat.place };
  let reserved = JSON.stringify({ ...metadata, entries: [], revision }).length;
  while (reserved <= DEVICE_CHAT_CHARS) {
    const end = endOf(chat.known, reserved);
    if (end.entries.length === 0 && chat.known.entries.length > 0) {
      return undefined;
    }
    const isWhole = !end.gaps?.length && (end.earlier ?? -1) <= (chat.timeline.earlier ?? -1);
    const copy = { ...end, ...metadata, revision: isWhole ? revision : undefined };
    const text = JSON.stringify(copy);
    if (text.length <= DEVICE_CHAT_CHARS) {
      return text;
    }
    reserved = JSON.stringify({ ...copy, entries: [] }).length;
  }
  return undefined;
}

function persistChatNow(id: string): void {
  clearTimeout(pendingPersist.get(id));
  pendingPersist.delete(id);
  if (!canPersist()) {
    return;
  }
  const chat = chats.get(id);
  if (chat === undefined) {
    return;
  }
  try {
    const text = deviceCopy(chat, chatVersions.get(id));
    if (text === undefined) {
      return;
    }
    localStorage.setItem(CHAT_PREFIX + id, text);
    const index = deviceOrder(CHAT_PREFIX, CHAT_INDEX, id);
    if (!canPersist()) {
      return;
    }
    while (index.length > DEVICE_CHATS) {
      const evicted = index.shift();
      if (evicted !== undefined) {
        localStorage.removeItem(CHAT_PREFIX + evicted);
      }
    }
    localStorage.setItem(CHAT_INDEX, JSON.stringify(index));
  } catch {
    // Quota exceeded only costs the reload head start.
  }
}

function schedulePersistChat(id: string): void {
  if (!hasDevice() || !isReading(true)) {
    return;
  }
  clearTimeout(pendingPersist.get(id));
  pendingPersist.set(
    id,
    setTimeout(() => persistChatNow(id), PERSIST_MS),
  );
}

if (typeof document !== "undefined") {
  const flushChats = () => {
    for (const id of pendingPersist.keys()) {
      persistChatNow(id);
    }
  };
  whileReading((signal) => {
    prefetch = { signal, ahead: new Map(), wanted: [], fetching: 0 };
    return () => {
      prefetch = undefined;
      dropWarm();
      flushList();
    };
  });
  whileReading(() => flushChats, { throughCalls: true });
}

function ensureBoot(): void {
  if (bootRead || typeof document === "undefined" || ownerSignal.aborted) {
    return;
  }
  bootRead = true;
  const intact = readDeviceSession();
  const date = readJson<unknown>(SIGNED_IN_AT);
  const last = typeof date === "number" && Number.isFinite(date) ? date : undefined;
  const workspace = session?.owner === undefined ? readJson<Workspace>(WORKSPACE) : undefined;
  const previous = session?.owner ?? workspaceOwner(workspace);
  const damagedOwner = previous === undefined && (!intact || workspace !== undefined);
  if (last === undefined || Date.now() - last > SIGNED_IN_MS || damagedOwner) {
    if (last !== undefined || previous === undefined) {
      forgetSavedDrafts(previous);
    }
    clearDevice(last === undefined);
    clearKeptMedia();
    readDeviceSession();
  }
  resumeDrafts(session?.owner);
  const element = document.querySelector("#boot");
  if (element === null) {
    return;
  }
  const raw = element.textContent;
  element.remove();
  try {
    const parsed: unknown = JSON.parse(raw ?? "null");
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const boot = parsed as BootPayload;
    const bootDrafts = isDraftMap(boot.drafts) ? boot.drafts : undefined;
    if (Array.isArray(boot.agents)) {
      startSession(workspaceOwner(boot.workspace) ?? deviceOwner());
      const snapshot = restoreRows(boot.agents, boot.approvals, boot.cursor);
      storeList(snapshot, bootDrafts);
      noteSignedIn();
      if (listMiss === undefined) {
        bootedAt = Date.now();
      }
    } else if (bootDrafts !== undefined) {
      noteRemoteDrafts(bootDrafts);
    }
    if (boot.models !== undefined) {
      storeModels(boot.models);
    }
    if (boot.workspace !== undefined && workspaceOwner(boot.workspace) !== undefined) {
      storeWorkspace(boot.workspace);
    }
    if (boot.chat !== undefined) {
      const timeline = applyTimelineEvent(kept(boot.chat.id)?.timeline, boot.chat.snapshot);
      if (timeline !== undefined) {
        const row = savedList?.agents.find((one) => one.id === boot.chat?.id);
        keep(boot.chat.id, { timeline, known: knownOf(timeline) }, row?.updatedAt, "now");
        bootedChatId = boot.chat.id;
      }
    }
    if (
      boot.sinceAsked !== undefined &&
      typeof boot.sinceAsked.id === "string" &&
      typeof boot.sinceAsked.updatedAt === "number" &&
      Array.isArray(boot.sinceAsked.since?.before) &&
      Array.isArray(boot.sinceAsked.since?.sent)
    ) {
      bootedBrief = boot.sinceAsked;
    }
  } catch {
    // Ignore malformed bootstrap payload; regular API fetches recover.
  }
}

/** Whether the initial HTML bootstrap delivered fresh data moments ago. */
export function wasBootedFresh(): boolean {
  ensureBoot();
  return bootedAt !== 0 && Date.now() - bootedAt < BOOT_FRESH_MS;
}

/** Whether `id` was freshly hydrated from the HTML bootstrap just now. */
export function isBootedChat(id: string): boolean {
  ensureBoot();
  return bootedChatId === id && wasBootedFresh();
}

/** The Focus card brief included in the HTML bootstrap, when it matches `id` and `updatedAt`. */
export function bootedSinceAsked(id: string, updatedAt: number): SinceAsked | undefined {
  ensureBoot();
  return bootedBrief?.id === id && bootedBrief.updatedAt === updatedAt
    ? bootedBrief.since
    : undefined;
}

/** A chat as it last showed on this device, or as `fetchAhead` found it. */
export function kept(id: string): KeptChat | undefined {
  ensureBoot();
  const inMemory = chats.get(id);
  if (inMemory !== undefined) {
    return inMemory;
  }
  const found = readJson<DeviceChat>(CHAT_PREFIX + id);
  if (Array.isArray(found?.entries) && found.live !== undefined) {
    const known = knownOf(found);
    const { gaps: _gaps, ...timelineKnown } = known;
    const timeline: Timeline = {
      ...timelineKnown,
      live: found.live,
      ...(found.revision !== undefined && { revision: found.revision }),
    };
    const chat = { timeline, known, place: found.place };
    keep(id, chat, found.updatedAt, "never");
    return chat;
  }
  return undefined;
}

/** Where the person left the chat, against its last entry: newer work opens at its own place. */
export function setPlace(id: string, place: Omit<Place, "through"> | undefined): void {
  const chat = chats.get(id);
  if (chat !== undefined && (place !== undefined || chat.place !== undefined)) {
    chat.place = place && { ...place, through: chat.known.entries.at(-1)?.id };
    persistChatNow(id);
  }
}

/** Keeps what was on screen, including work in progress, until the live feed takes over. */
export function keep(
  id: string,
  chat: KeptChat,
  updatedAt?: number,
  persists: "soon" | "now" | "never" = "soon",
): void {
  if (ownerSignal.aborted) {
    return;
  }
  const place = chats.get(id)?.place;
  chats.delete(id);
  chats.set(
    id,
    place?.through !== undefined && place.through === chat.known.entries.at(-1)?.id
      ? { ...chat, place }
      : chat,
  );
  if (updatedAt !== undefined) {
    chatVersions.set(id, updatedAt);
  }
  for (const oldest of chats.keys()) {
    if (chats.size <= MOST_CHATS) {
      break;
    }
    chats.delete(oldest);
    chatVersions.delete(oldest);
    clearTimeout(pendingPersist.get(oldest));
    pendingPersist.delete(oldest);
  }
  if (persists === "now") {
    persistChatNow(id);
  } else if (persists === "soon") {
    schedulePersistChat(id);
  }
}

/** Whether what `kept` has of a chat is as new as its agent's `updatedAt`. */
export const isKeptCurrent = (id: string, updatedAt: number): boolean =>
  kept(id) !== undefined && (chatVersions.get(id) ?? 0) >= updatedAt;

/** Reads a chat snapshot ahead of time when missing or stale relative to `updatedAt`; settles once `kept` has it. */
export async function fetchAhead(
  id: string,
  updatedAt?: number,
  isPersisted = true,
): Promise<void> {
  if (prefetch === undefined) {
    return;
  }
  const { signal, ahead } = prefetch;
  const underway = ahead.get(id);
  if (underway !== undefined) {
    const { wanted } = underway;
    if (
      updatedAt !== undefined &&
      (wanted.updatedAt === undefined || wanted.updatedAt < updatedAt)
    ) {
      wanted.updatedAt = updatedAt;
    }
    wanted.isPersisted ||= isPersisted;
    return underway.read;
  }
  const existing = kept(id);
  const isCurrent = updatedAt === undefined || (chatVersions.get(id) ?? 0) >= updatedAt;
  if (existing !== undefined && (isCurrent || warm?.id === id)) {
    return undefined;
  }
  const wanted = { id, updatedAt, isPersisted };
  const read = (async () => {
    try {
      const snapshot = await api.snapshot(
        id,
        AbortSignal.any([signal, AbortSignal.timeout(AHEAD_MS)]),
        existing?.timeline,
      );
      if (signal.aborted || chats.get(id) !== existing || !stillSignedInHere()) {
        return;
      }
      const timeline = applyTimelineEvent(existing?.timeline, snapshot);
      if (timeline !== undefined) {
        keep(id, chatFrom(timeline, existing), updatedAt, wanted.isPersisted ? "now" : "never");
      }
    } catch {
      // Opening the chat reads it again and shows what is wrong.
    } finally {
      ahead.delete(id);
    }
    if (!signal.aborted && wanted.updatedAt !== updatedAt) {
      await fetchAhead(id, wanted.updatedAt, wanted.isPersisted);
    }
  })();
  ahead.set(id, { read, wanted });
  return read;
}

/** Fetches these chats ahead a few at a time, in this order, instead of any that were still to come. */
export function fetchEachAhead(next: ReadonlyArray<Wanted>): void {
  if (prefetch === undefined) {
    return;
  }
  prefetch.wanted = [...next];
  while (prefetch.fetching < AHEAD_AT_ONCE && prefetch.wanted.length > 0) {
    void fetchNext(prefetch);
  }
}

async function fetchNext(batch: Prefetch): Promise<void> {
  batch.fetching += 1;
  while (!batch.signal.aborted) {
    const next = batch.wanted.shift();
    if (next === undefined) {
      break;
    }
    await fetchAhead(next.id, next.updatedAt, next.isPersisted);
  }
  batch.fetching -= 1;
}

/** A live timeline stream started early on touch-down/hover so opening the chat claims it without a second round trip. */
export type WarmStream = {
  readonly id: string;
  readonly controller: AbortController;
  readonly body: Promise<ReadableStream<Uint8Array>>;
  readonly startedAt: number;
};

let warm:
  | (WarmStream & { timer: ReturnType<typeof setTimeout>; base: Timeline | undefined })
  | undefined;

function dropWarm(): void {
  if (warm !== undefined) {
    clearTimeout(warm.timer);
    warm.controller.abort(new Error("Warm stream replaced"));
    warm = undefined;
  }
}

/** Starts opening `/api/agents/:id/stream` on pointer-down/hover so tapping the row has a ~80-150ms head start. */
export function warmStream(id: string): void {
  if (prefetch === undefined || warm?.id === id) {
    return;
  }
  dropWarm();
  // Cloudflare compresses a snapshot but no event stream, so the first look at a chat comes several times faster from it: https://developers.cloudflare.com/speed/optimization/content/compression/
  void fetchAhead(id);
  const controller = new AbortController();
  const base = kept(id)?.timeline;
  const body = api.stream(id, controller.signal, base);
  // Suppress unhandled rejection if aborted before being claimed.
  void body.catch(() => {});
  const entry = {
    id,
    base,
    controller,
    body,
    startedAt: Date.now(),
    timer: setTimeout(() => {
      if (warm === entry) {
        dropWarm();
      }
    }, WARM_MS),
  };
  warm = entry;
}

/** Claims an in-flight warm stream for `id`, transferring ownership of its AbortController to the caller. */
export function claimWarmStream(id: string, current?: Timeline): WarmStream | undefined {
  if (warm?.id !== id) {
    return undefined;
  }
  if (warm.base?.revision !== undefined && warm.base.entries !== current?.entries) {
    dropWarm();
    return undefined;
  }
  const claimed = warm;
  clearTimeout(claimed.timer);
  warm = undefined;
  return claimed;
}

function record(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type SavedList = {
  agents: Array<AgentRow>;
  approvals: Array<Approval>;
  cursor: string | undefined;
};
let savedList: SavedList | undefined;
let changedListAt: number | undefined;
let readDeviceList = false;

let listMiss: { why: string; skipped?: number } | undefined;

/** Opening the list precedes loading the recorder. Only counts and the reason cross that gap. */
export function takeListMiss() {
  const miss = listMiss;
  listMiss = undefined;
  return miss;
}

function restoreRows(rows: ReadonlyArray<unknown>, waiting: unknown, cursor: unknown): SavedList {
  const agents = cachedAgents(rows);
  const approvals = Array.isArray(waiting) ? cachedApprovals(waiting) : [];
  const skipped =
    rows.length - agents.length + (Array.isArray(waiting) ? waiting.length - approvals.length : 0);
  if (skipped > 0 || !Array.isArray(waiting)) {
    listMiss = { why: skipped > 0 ? "invalid rows" : "incomplete", skipped };
    return { agents, approvals, cursor: undefined };
  }
  return { agents, approvals, cursor: typeof cursor === "string" ? cursor : undefined };
}

function readList(): void {
  try {
    const current = localStorage.getItem(LIST);
    const raw = current ?? localStorage.getItem(FULL_TASK_LIST);
    if (raw === null) {
      listMiss = { why: "absent" };
      if (session !== undefined) {
        return;
      }
      const rows = readJson<unknown>(AGENTS);
      if (!Array.isArray(rows)) {
        return;
      }
      savedList = restoreRows(rows, readJson(APPROVALS), undefined);
    } else {
      const saved: unknown = JSON.parse(raw);
      if (!record(saved) || session === undefined || saved["session"] !== session.id) {
        listMiss = { why: "session" };
        return;
      }
      const list = saved["list"];
      if (!record(list) || !Array.isArray(list["agents"])) {
        listMiss = { why: "format" };
        return;
      }
      savedList = restoreRows(list["agents"], list["approvals"], list["cursor"]);
      if (savedList.cursor === undefined) {
        listMiss ??= { why: "no cursor" };
      }
    }
    if (current === null) {
      savedList.agents = savedList.agents.map(compactTask);
      changedListAt = Date.now();
    }
  } catch (error) {
    listMiss = { why: error instanceof SyntaxError ? "invalid JSON" : "unavailable" };
  }
}

/** The server's snapshot, never the page's optimistic edits. A stored cursor belongs only to the rows beside it. */
export function storedList(): SavedList | undefined {
  ensureBoot();
  if (!readDeviceList && savedList === undefined && hasDevice()) {
    readDeviceList = true;
    readList();
    const unbound = session === undefined && savedList !== undefined;
    beginListRead();
    if (unbound) {
      flushList();
    }
  }
  return savedList;
}

export function storeList(list: SavedList, drafts?: Record<string, string>): void {
  if (ownerSignal.aborted) {
    return;
  }
  if (drafts !== undefined) {
    noteRemoteDrafts(drafts);
  }
  savedList = list;
  changedListAt = Date.now();
  if (hasDevice() && document.visibilityState === "hidden") {
    flushList();
  }
}

function removeEarlierLists(): void {
  for (const name of [AGENTS, APPROVALS, FULL_TASK_LIST]) {
    localStorage.removeItem(name);
  }
}

function isQuota(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

function writeList(raw: string): void {
  try {
    localStorage.setItem(LIST, raw);
    return;
  } catch (error) {
    if (!isQuota(error) || !canPersist()) {
      throw error;
    }
  }
  const index = readJson<Array<string>>(CHAT_INDEX);
  const byAge = Array.isArray(index) ? index.filter((id) => typeof id === "string") : [];
  const removed = new Map<string, string>();
  const free = (name: string) => {
    const value = localStorage.getItem(name);
    if (value !== null) {
      removed.set(name, value);
      localStorage.removeItem(name);
    }
  };
  try {
    for (const name of [AGENTS, APPROVALS, FULL_TASK_LIST]) {
      free(name);
    }
    for (;;) {
      try {
        localStorage.setItem(LIST, raw);
        if (byAge.length !== index?.length && index !== undefined) {
          writeJson(CHAT_INDEX, byAge);
        }
        return;
      } catch (error) {
        const oldest = byAge.shift();
        if (!isQuota(error) || oldest === undefined || !canPersist()) {
          throw error;
        }
        free(CHAT_PREFIX + oldest);
      }
    }
  } catch (error) {
    for (const [name, value] of removed) {
      if (canPersist() && localStorage.getItem(name) === null) {
        localStorage.setItem(name, value);
      }
    }
    throw error;
  }
}

function flushList(): void {
  if (changedListAt === undefined || savedList === undefined || session === undefined) {
    return;
  }
  const current = readJson<number>(SAVED_AT);
  const savedAt = changedListAt;
  if (!canPersist() || (current !== undefined && current > savedAt)) {
    return;
  }
  const rows = savedList.agents.length;
  let chars = 0;
  try {
    const list = { ...savedList, agents: savedList.agents.map(compactTask) };
    const raw = JSON.stringify({ session: session.id, list });
    chars = raw.length;
    writeList(raw);
    changedListAt = undefined;
    removeEarlierLists();
    writeJson(SAVED_AT, savedAt);
  } catch (error) {
    note("list save failed", {
      why: isQuota(error) ? "quota" : "storage",
      chars,
      rows,
    });
  }
}

export function storedModels(): Models | undefined {
  ensureBoot();
  const found = readJson<Models>(MODELS);
  return typeof found?.default?.model === "string" &&
    typeof found.default.thinking === "string" &&
    Array.isArray(found.models) &&
    found.models.every(
      (model) =>
        typeof model?.id === "string" &&
        typeof model.name === "string" &&
        typeof model.provider === "string" &&
        typeof model.contextWindow === "number" &&
        Array.isArray(model.thinking) &&
        model.thinking.every((level) => typeof level === "string") &&
        Array.isArray(model.speeds) &&
        model.speeds.every(
          (speed) => speed === "standard" || speed === "fast" || speed === "ultrafast",
        ),
    )
    ? found
    : undefined;
}

export function storeModels(models: Models): void {
  writeJson(MODELS, models);
}

export function storedWorkspace(): Workspace | undefined {
  ensureBoot();
  const found = readJson<Workspace>(WORKSPACE);
  return isOwner(found?.me?.owner) &&
    (session?.owner === undefined || session.owner === found.me.owner) &&
    (found.me.role === "admin" || found.me.role === "member") &&
    parseSharing(found.sharing) !== undefined &&
    Array.isArray(found.members) &&
    found.members.every(
      (member) => typeof member?.owner === "string" && typeof member.displayName === "string",
    )
    ? found
    : undefined;
}

export function storeWorkspace(workspace: Workspace): void {
  noteSignedIn(workspace.me.owner);
  writeJson(WORKSPACE, workspace);
}

// agent-default (not a user rule): 2026-12-30 — an answer longer than this is not kept on the device, whose room chats need more.
const DEVICE_ANSWER_CHARS = 300_000;

/** Whether something on screen was drawn from an answer that only the device had. */
let isFromDevice = false;

/** What the device kept of the answer to the question of this name. */
export function answerOnDevice<T>(
  name: string,
  parse?: (raw: unknown) => T | undefined,
): T | undefined {
  ensureBoot();
  const found = readJson<T>(ANSWER_PREFIX + name, parse);
  isFromDevice ||= found !== undefined;
  return found;
}

export function storeOnDevice(name: string, value: unknown): void {
  if (!hasDevice() || !canPersist()) {
    return;
  }
  try {
    const text = JSON.stringify(value);
    if (text === undefined || text.length > DEVICE_ANSWER_CHARS) {
      localStorage.removeItem(ANSWER_PREFIX + name);
      return;
    }
    localStorage.setItem(ANSWER_PREFIX + name, text);
    if (name.includes("/")) {
      makeRoom(name);
    }
  } catch {
    // A full store only costs the head start.
  }
}

// agent-default (not a user rule): 2026-12-30 — what the device keeps in all of answers about one agent, file or page each; there is no end to those.
const DEVICE_EACH_CHARS = 600_000;
const DEVICE_EACH = `${PREFIX}each/1`;

/** An index gives the order, not the contents: quota can stop a write between the value and its index. */
function deviceOrder(prefix: string, index: string, newest: string): Array<string> {
  const names = new Set(
    namesIn(localStorage)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .filter((id) => prefix === CHAT_PREFIX || id.includes("/")),
  );
  names.delete(newest);
  const saved = readJson<unknown>(index);
  const ordered: Array<string> = [];
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      const id: unknown = Array.isArray(entry) ? entry[0] : entry;
      if (typeof id === "string" && names.delete(id)) {
        ordered.push(id);
      }
    }
  }
  return [...names, ...ordered, newest];
}

function makeRoom(name: string): void {
  const held: Array<[string, number]> = [];
  let taken = 0;
  const ordered = deviceOrder(ANSWER_PREFIX, DEVICE_EACH, name);
  if (!canPersist()) {
    return;
  }
  for (const key of ordered.reverse()) {
    const length = localStorage.getItem(ANSWER_PREFIX + key)?.length;
    if (length === undefined) {
      continue;
    }
    taken += length;
    if (taken > DEVICE_EACH_CHARS) {
      localStorage.removeItem(ANSWER_PREFIX + key);
    } else {
      held.push([key, length]);
    }
  }
  writeJson(DEVICE_EACH, held.reverse());
}

/**
 * Drops the answers on the device, and says whether any was in use: an earlier release may have kept one in a shape
 * that this one can't draw.
 */
export function dropDeviceAnswers(): boolean {
  const wasUsed = isFromDevice;
  isFromDevice = false;
  if (!hasDevice() || !stillSignedInHere()) {
    return false;
  }
  localStorage.removeItem(DEVICE_EACH);
  for (const name of namesIn(localStorage).filter((one) => one.startsWith(ANSWER_PREFIX))) {
    localStorage.removeItem(name);
  }
  return wasUsed;
}

ownerSignal.addEventListener("abort", () => {
  const elsewhere = departure?.elsewhere === true;
  forgetSavedDrafts(session?.owner, !elsewhere);
  if (hasDevice() && !elsewhere) {
    clearDevice();
  }
  dropWarm();
  for (const timer of pendingPersist.values()) {
    clearTimeout(timer);
  }
  pendingPersist.clear();
  savedList = undefined;
  listMiss = undefined;
  changedListAt = undefined;
  readDeviceList = true;
  bootedAt = 0;
  bootedChatId = undefined;
  bootedBrief = undefined;
  if (knownDrafts !== undefined) {
    knownDrafts = undefined;
    for (const listener of draftListeners) {
      listener();
    }
  }
  chats.clear();
  chatVersions.clear();
  notedAt = 0;
});

/** Clears cached chats after reading a timeline event when another tab or action needs it. */
export { readTimelineEvents };
