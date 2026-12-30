import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Known } from "../clients/pi-roam/chat-model.ts";
import { applyTimelineEvent, joinKnown, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline, TimelineEvent, TimelineLive } from "../src/timeline.ts";
import { api } from "./api.ts";
import type { Approval, Models, Workspace } from "./api.ts";
import { forgetSavedDrafts } from "./draft.ts";
import { namesIn } from "./unsent.ts";

type Place = { row: string | undefined; top: number; through?: number | undefined };
export type KeptChat = { timeline: Timeline; known: Known; place?: Place | undefined };
/** A chat to fetch ahead: read again when older than `updatedAt`, and `isPersisted` when the device is to keep it. */
export type Wanted = { id: string; updatedAt: number | undefined; isPersisted: boolean };
type DeviceChat = Known & { live: TimelineLive; updatedAt?: number; place?: Place };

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
const ahead = new Map<string, Promise<void>>();
let wanted: Array<Wanted> = [];
let fetching = 0;
const pendingPersist = new Map<string, ReturnType<typeof setTimeout>>();

type BootPayload = {
  agents?: Array<AgentRow>;
  approvals?: Array<Approval>;
  models?: Models;
  workspace?: Workspace;
  chat?: { id: string; snapshot: Extract<TimelineEvent, { type: "snapshot" }> };
};

let bootRead = false;
let bootedAt = 0;
let bootedChatId: string | undefined;

const hasDevice = (): boolean => typeof document !== "undefined";

let notedAt = 0;

/** Notes that the Worker just answered whoever is signed in, which is what the device may keep something for. */
export function noteSignedIn(): void {
  if (hasDevice() && Date.now() - notedAt > NOTED_MS) {
    notedAt = Date.now();
    writeJson(SIGNED_IN_AT, notedAt);
  }
}

function clearDevice(): void {
  for (const name of namesIn(localStorage).filter(isKept)) {
    localStorage.removeItem(name);
  }
}

function readJson<T>(key: string): T | undefined {
  if (!hasDevice()) {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(key);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this module writes these keys.
    return raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!hasDevice()) {
    return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full store only costs the head start.
  }
}

/** The end of a chat that fits on the device, from where earlier messages can be read. */
export function endOf({ entries, earlier }: Known, reserved = 0): Known {
  let room = DEVICE_CHAT_CHARS - reserved;
  let from = entries.length;
  while (from > 0) {
    room -= JSON.stringify(entries[from - 1]).length + (from === entries.length ? 0 : 1);
    if (room < 0) {
      return { entries: entries.slice(from), earlier: entries[from - 1]?.id };
    }
    from -= 1;
  }
  return { entries, earlier };
}

function persistChatNow(id: string): void {
  clearTimeout(pendingPersist.get(id));
  pendingPersist.delete(id);
  if (!hasDevice()) {
    return;
  }
  const chat = chats.get(id);
  if (chat === undefined) {
    return;
  }
  try {
    const { live } = chat.timeline;
    const metadata = { live, updatedAt: chatVersions.get(id), place: chat.place };
    const envelope = JSON.stringify({
      ...metadata,
      entries: [],
      earlier: chat.known.entries.at(-1)?.id,
    }).length;
    const end = endOf(chat.known, envelope);
    if (end.entries.length === 0 && chat.known.entries.length > 0) {
      return;
    }
    const kept = JSON.stringify({ ...end, ...metadata });
    if (kept.length > DEVICE_CHAT_CHARS) {
      return;
    }
    localStorage.setItem(CHAT_PREFIX + id, kept);
    const index = (readJson<Array<string>>(CHAT_INDEX) ?? []).filter((one) => one !== id);
    index.push(id);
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
  if (!hasDevice()) {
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
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushChats();
    }
  });
  window.addEventListener("pagehide", flushChats);
}

function ensureBoot(): void {
  if (bootRead || typeof document === "undefined") {
    return;
  }
  bootRead = true;
  if (Date.now() - (readJson<number>(SIGNED_IN_AT) ?? 0) > SIGNED_IN_MS) {
    clearDevice();
  }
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
    if (Array.isArray(boot.agents) && boot.agents.every(isRow)) {
      storeAgents(boot.agents);
      noteSignedIn();
      bootedAt = Date.now();
    }
    if (Array.isArray(boot.approvals)) {
      storeApprovals(boot.approvals);
    }
    if (boot.models !== undefined) {
      storeModels(boot.models);
    }
    if (boot.workspace !== undefined) {
      storeWorkspace(boot.workspace);
    }
    if (boot.chat !== undefined) {
      const timeline = applyTimelineEvent(kept(boot.chat.id)?.timeline, boot.chat.snapshot);
      if (timeline !== undefined) {
        const { entries, earlier } = timeline;
        const row = boot.agents?.find((one) => one.id === boot.chat?.id);
        keep(boot.chat.id, { timeline, known: { entries, earlier } }, row?.updatedAt, "now");
        bootedChatId = boot.chat.id;
      }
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

/** A chat as it last showed on this device, or as `fetchAhead` found it. */
export function kept(id: string): KeptChat | undefined {
  ensureBoot();
  const inMemory = chats.get(id);
  if (inMemory !== undefined) {
    return inMemory;
  }
  const found = readJson<DeviceChat>(CHAT_PREFIX + id);
  if (Array.isArray(found?.entries) && found.live !== undefined) {
    const { entries, earlier, live } = found;
    const timeline = { entries, live, ...(earlier !== undefined && { earlier }) };
    const chat = { timeline, known: { entries, earlier }, place: found.place };
    chats.set(id, chat);
    if (found.updatedAt !== undefined) {
      chatVersions.set(id, found.updatedAt);
    }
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
  const underway = ahead.get(id);
  if (underway !== undefined) {
    return underway;
  }
  const existing = kept(id);
  const isCurrent = updatedAt === undefined || (chatVersions.get(id) ?? 0) >= updatedAt;
  if (existing !== undefined && (isCurrent || warm?.id === id)) {
    return undefined;
  }
  const read = (async () => {
    try {
      const snapshot = await api.snapshot(id, AbortSignal.timeout(AHEAD_MS));
      const timeline = applyTimelineEvent(existing?.timeline, snapshot);
      if (timeline !== undefined && chats.get(id) === existing) {
        const { entries, earlier } = timeline;
        keep(
          id,
          { timeline, known: joinKnown(existing?.known, { entries, earlier }) },
          updatedAt,
          isPersisted ? "now" : "never",
        );
      }
    } catch {
      // Opening the chat reads it again and shows what is wrong.
    } finally {
      ahead.delete(id);
    }
  })();
  ahead.set(id, read);
  return read;
}

/** Fetches these chats ahead a few at a time, in this order, instead of any that were still to come. */
export function fetchEachAhead(next: ReadonlyArray<Wanted>): void {
  wanted = [...next];
  while (fetching < AHEAD_AT_ONCE && wanted.length > 0) {
    void fetchNext();
  }
}

async function fetchNext(): Promise<void> {
  fetching += 1;
  for (let next = wanted.shift(); next !== undefined; next = wanted.shift()) {
    await fetchAhead(next.id, next.updatedAt, next.isPersisted);
  }
  fetching -= 1;
}

/** A live timeline stream started early on touch-down/hover so opening the chat claims it without a second round trip. */
export type WarmStream = {
  readonly id: string;
  readonly controller: AbortController;
  readonly body: Promise<ReadableStream<Uint8Array>>;
  readonly startedAt: number;
};

let warm: (WarmStream & { timer: ReturnType<typeof setTimeout> }) | undefined;

function dropWarm(): void {
  if (warm !== undefined) {
    clearTimeout(warm.timer);
    warm.controller.abort(new Error("Warm stream replaced"));
    warm = undefined;
  }
}

/** Starts opening `/api/agents/:id/stream` on pointer-down/hover so tapping the row has a ~80-150ms head start. */
export function warmStream(id: string): void {
  if (warm?.id === id) {
    return;
  }
  dropWarm();
  // Cloudflare compresses a snapshot but no event stream, so the first look at a chat comes several times faster from it: https://developers.cloudflare.com/speed/optimization/content/compression/
  void fetchAhead(id);
  const controller = new AbortController();
  const body = api.stream(id, controller.signal);
  // Suppress unhandled rejection if aborted before being claimed.
  void body.catch(() => {});
  const entry = {
    id,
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
export function claimWarmStream(id: string): WarmStream | undefined {
  if (warm?.id !== id) {
    return undefined;
  }
  const claimed = warm;
  clearTimeout(claimed.timer);
  warm = undefined;
  return claimed;
}

const TEXTS = ["id", "name", "task", "model", "status"] as const;
const NUMBERS = ["pendingApprovals", "usageCost", "createdAt", "updatedAt"] as const;

/** Whether `row` has what every agent in the list has. What a later release adds is read again from the Worker. */
function isRow(row: unknown): row is AgentRow {
  if (typeof row !== "object" || row === null) {
    return false;
  }
  const has = (name: string, type: string) =>
    name in row && typeof Object.getOwnPropertyDescriptor(row, name)?.value === type;
  return TEXTS.every((name) => has(name, "string")) && NUMBERS.every((name) => has(name, "number"));
}

function readList(json: string | null | undefined): ReadonlyArray<AgentRow> | undefined {
  try {
    const list: unknown = JSON.parse(json ?? "null");
    return Array.isArray(list) && list.every(isRow) ? list : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The list to show until it is read again: the one the page came with, or else as it was last read on this device,
 * which goes when the sign-in ends.
 */
export function storedAgents(): ReadonlyArray<AgentRow> | undefined {
  ensureBoot();
  return hasDevice() ? readList(localStorage.getItem(AGENTS)) : undefined;
}

let storedAgentsJson: string | undefined;

export function storeAgents(agents: ReadonlyArray<AgentRow>): void {
  const next = JSON.stringify(agents);
  if (next === storedAgentsJson) {
    return;
  }
  storedAgentsJson = next;
  if (!hasDevice()) {
    return;
  }
  try {
    localStorage.setItem(AGENTS, next);
  } catch {
    // A full store only costs the head start.
  }
}

let storedApprovalsJson: string | undefined;

export function storedApprovals(): ReadonlyArray<Approval> {
  ensureBoot();
  const list = readJson<Array<Approval>>(APPROVALS);
  return Array.isArray(list) ? list : [];
}

export function storeApprovals(approvals: ReadonlyArray<Approval>): void {
  const next = JSON.stringify(approvals);
  if (next === storedApprovalsJson) {
    return;
  }
  storedApprovalsJson = next;
  writeJson(APPROVALS, approvals);
}

export function storedModels(): Models | undefined {
  ensureBoot();
  const found = readJson<Models>(MODELS);
  return found !== undefined && Array.isArray(found.models) ? found : undefined;
}

export function storeModels(models: Models): void {
  writeJson(MODELS, models);
}

export function storedWorkspace(): Workspace | undefined {
  ensureBoot();
  const found = readJson<Workspace>(WORKSPACE);
  return found !== undefined && Array.isArray(found.members) ? found : undefined;
}

export function storeWorkspace(workspace: Workspace): void {
  writeJson(WORKSPACE, workspace);
}

// agent-default (not a user rule): 2026-12-30 — an answer longer than this is not kept on the device, whose room chats need more.
const DEVICE_ANSWER_CHARS = 300_000;

/** Whether something on screen was drawn from an answer that only the device had. */
let isFromDevice = false;

/** What the device kept of the answer to the question of this name. */
export function onDevice<T>(name: string): T | undefined {
  ensureBoot();
  const found = readJson<T>(ANSWER_PREFIX + name);
  isFromDevice ||= found !== undefined;
  return found;
}

export function storeOnDevice(name: string, value: unknown): void {
  if (!hasDevice()) {
    return;
  }
  const { length } = JSON.stringify(value);
  const isTooLong = length > DEVICE_ANSWER_CHARS;
  if (isTooLong) {
    localStorage.removeItem(ANSWER_PREFIX + name);
  } else {
    writeJson(ANSWER_PREFIX + name, value);
  }
  if (name.includes("/")) {
    makeRoom(name, isTooLong ? undefined : length);
  }
}

// agent-default (not a user rule): 2026-12-30 — what the device keeps in all of answers about one agent, file or page each; there is no end to those.
const DEVICE_EACH_CHARS = 600_000;
const DEVICE_EACH = `${PREFIX}each/1`;

/** Drops the answers about single things that were stored longest ago, once `name` leaves them too little room. */
function makeRoom(name: string, length: number | undefined): void {
  const others = (readJson<Array<[string, number]>>(DEVICE_EACH) ?? []).filter(
    ([one]) => one !== name,
  );
  const held: Array<[string, number]> = length === undefined ? others : [...others, [name, length]];
  let taken = held.reduce((sum, [, one]) => sum + one, 0);
  while (taken > DEVICE_EACH_CHARS) {
    const [oldest, size] = held.shift() ?? ["", taken];
    localStorage.removeItem(ANSWER_PREFIX + oldest);
    taken -= size;
  }
  writeJson(DEVICE_EACH, held);
}

/**
 * Drops the answers on the device, and says whether any was in use: an earlier release may have kept one in a shape
 * that this one can't draw.
 */
export function dropDeviceAnswers(): boolean {
  const wasUsed = isFromDevice;
  isFromDevice = false;
  for (const name of namesIn(localStorage).filter((one) => one.startsWith(ANSWER_PREFIX))) {
    localStorage.removeItem(name);
  }
  return wasUsed;
}

const forgets = new Set<() => void>();

/** Has `forget` run too when the person is signed out. */
export const onForget = (forget: () => void): Set<() => void> => forgets.add(forget);

/** Forgets the list, every chat, cached metadata and the drafts the Worker has, for when the person is signed out. */
export function forgetAll(): void {
  dropWarm();
  for (const forget of forgets) {
    forget();
  }
  for (const timer of pendingPersist.values()) {
    clearTimeout(timer);
  }
  pendingPersist.clear();
  wanted = [];
  storedAgentsJson = undefined;
  storedApprovalsJson = undefined;
  bootedAt = 0;
  bootedChatId = undefined;
  chats.clear();
  chatVersions.clear();
  notedAt = 0;
  if (hasDevice()) {
    clearDevice();
  }
  forgetSavedDrafts();
}

/** Clears cached chats after reading a timeline event when another tab or action needs it. */
export { readTimelineEvents };
