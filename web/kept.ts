import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Known } from "../clients/pi-roam/chat-model.ts";
import type { Bills } from "../src/bills.ts";
import type { SignInRow } from "../src/models.ts";
import type { Limits } from "../src/plan-limits.ts";
import { applyTimelineEvent, joinKnown, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline, TimelineEvent, TimelineLive } from "../src/timeline.ts";
import { earlierContextOf } from "../src/earlier-context.ts";
import type { UsageReport } from "../src/usage.ts";
import { api } from "./api.ts";
import type { Approval, Models, ProjectRow, Workspace } from "./api.ts";
import { forgetSavedDrafts } from "./draft.ts";
import { namesIn } from "./unsent.ts";
import { usageWithoutAgents, withoutAgents } from "./usage-model.ts";

export type KeptChat = { timeline: Timeline; known: Known };
/** A chat to fetch ahead: read again when older than `updatedAt`, and `isPersisted` when the device is to keep it. */
export type Wanted = { id: string; updatedAt: number | undefined; isPersisted: boolean };
type DeviceChat = Known & { live: TimelineLive; updatedAt?: number; revision?: string };
export type Places = { projects: Array<ProjectRow>; repositories: Array<string> };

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
const LIST = `${PREFIX}list/1`;
const SESSION = `${PREFIX}list-session`;
const SAVED_AT = `${PREFIX}list-saved-at`;
const AGENTS = `${PREFIX}agents/2`;
const APPROVALS = `${PREFIX}approvals/1`;
const MODELS = `${PREFIX}models/1`;
const WORKSPACE = `${PREFIX}workspace/2`;
const PLACES = `${PREFIX}places/1`;
const BILLS = `${PREFIX}bills/1`;
const SIGN_INS = `${PREFIX}sign-ins/1`;
const LIMITS = `${PREFIX}limits/1`;
const USAGE = `${PREFIX}usage/1`;
const CHAT_INDEX = `${PREFIX}chats/1`;
const CHAT_PREFIX = `${PREFIX}chat/`;

/** Whether `name` holds what a sign-out takes off the device. */
export const isKept = (name: string): boolean => name.startsWith(PREFIX);

const chats = new Map<string, KeptChat>();
const chatVersions = new Map<string, number>();
const ahead = new Map<string, Promise<void>>();
let prefetch = new AbortController();
let wanted: Array<Wanted> = [];
let fetching = 0;
const pendingPersist = new Map<string, ReturnType<typeof setTimeout>>();

type BootPayload = {
  cursor?: string;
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
type ListSession = { id: string; owner?: string };
let session: ListSession | undefined;
let onDevice = false;

function sessionHere(): boolean {
  return session !== undefined && readJson<ListSession>(SESSION)?.id === session.id;
}

function startSession(owner: string | undefined): void {
  const previous = session?.owner ?? readJson<Workspace>(WORKSPACE)?.me?.owner;
  if (previous !== undefined && previous !== owner) {
    clearDevice();
    forgetSavedDrafts();
    notedAt = 0;
    session = undefined;
  }
  if (session === undefined || owner === undefined || session.owner !== owner) {
    session = { id: crypto.randomUUID(), ...(owner !== undefined && { owner }) };
    writeJson(SESSION, session);
    onDevice = sessionHere();
  }
}

/** Reserves the sign-in that a request started under, including the first one after signing back in. */
export function beginListRead(): void {
  if (session === undefined && hasDevice()) {
    session = readJson<ListSession>(SESSION);
    onDevice = session !== undefined;
    if (session === undefined) {
      startSession(readJson<Workspace>(WORKSPACE)?.me?.owner);
    }
  }
}

/** A sign-out in another tab invalidates both a read in flight and the list already on screen. */
export function stillSignedInHere(): boolean {
  if (onDevice && !sessionHere()) {
    forgetLocally();
    return false;
  }
  return true;
}

/** Notes that the Worker just answered whoever is signed in, which is what the device may keep something for. */
export function noteSignedIn(owner?: string): void {
  if (!hasDevice()) {
    return;
  }
  if (owner !== undefined && session?.owner !== owner && sessionHere()) {
    startSession(owner);
  }
  if (Date.now() - notedAt > NOTED_MS && sessionHere()) {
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
      : joinKnown(previous?.known, knownOf(timeline));
  return { timeline, known };
}

/** The end of a chat that fits on the device, from where earlier messages can be read. */
export function endOf(known: Known): Known {
  const { entries, earlier, opening, prompt, beforePrompt, gaps } = known;
  let room = DEVICE_CHAT_CHARS;
  let from = entries.length;
  while (from > 0) {
    room -= JSON.stringify(entries[from - 1]).length;
    if (room < 0) {
      const keptEntries = entries.slice(from);
      const nextEarlier = entries[from - 1]?.id;
      const dropped = entries.slice(0, from);
      const isHelper =
        opening?.source === "agent" || prompt?.source === "agent" || entries[0]?.source === "agent";
      const older = [
        ...(opening !== undefined ? [opening] : []),
        ...(prompt !== undefined && prompt.id !== opening?.id ? [prompt] : []),
        ...dropped,
      ];
      const context = earlierContextOf(older, keptEntries[0], isHelper);
      const firstKept = keptEntries[0]?.id ?? Number.POSITIVE_INFINITY;
      const keptGaps = gaps?.filter((gap) => gap.after >= firstKept);
      return knownOf({
        entries: keptEntries,
        earlier: nextEarlier,
        opening: context.opening ?? opening,
        prompt: context.prompt,
        beforePrompt:
          context.prompt !== undefined
            ? (context.beforePrompt ??
              (context.prompt.id === prompt?.id ? beforePrompt : undefined))
            : undefined,
        gaps: keptGaps,
      });
    }
    from -= 1;
  }
  return knownOf({ entries, earlier, opening, prompt, beforePrompt, gaps });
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
    const end = endOf(chat.known);
    if (end.entries.length === 0 && chat.known.entries.length > 0) {
      return;
    }
    const complete = !end.gaps?.length && (end.earlier ?? -1) <= (chat.timeline.earlier ?? -1);
    const kept = {
      ...end,
      live: chat.timeline.live,
      updatedAt: chatVersions.get(id),
      revision: complete ? chat.timeline.revision : undefined,
    };
    localStorage.setItem(CHAT_PREFIX + id, JSON.stringify(kept));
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
    flushList();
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
  window.addEventListener("storage", ({ key }) => {
    if (key === SESSION || key === null) {
      stillSignedInHere();
    }
  });
}

function ensureBoot(): void {
  if (bootRead || typeof document === "undefined") {
    return;
  }
  bootRead = true;
  if (Date.now() - (readJson<number>(SIGNED_IN_AT) ?? 0) > SIGNED_IN_MS) {
    clearDevice();
  }
  session = readJson<ListSession>(SESSION);
  onDevice = session !== undefined;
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
      startSession(boot.workspace?.me?.owner);
      storeList({
        agents: boot.agents,
        approvals: Array.isArray(boot.approvals) ? boot.approvals : [],
        cursor: Array.isArray(boot.approvals) ? boot.cursor : undefined,
      });
      noteSignedIn();
      bootedAt = Date.now();
    }
    if (boot.models !== undefined) {
      storeModels(boot.models);
    }
    if (boot.workspace !== undefined) {
      storeWorkspace(boot.workspace);
    }
    if (boot.chat !== undefined) {
      const timeline = applyTimelineEvent(undefined, boot.chat.snapshot);
      if (timeline !== undefined) {
        const row = boot.agents?.find((one) => one.id === boot.chat?.id);
        keep(boot.chat.id, { timeline, known: knownOf(timeline) }, row?.updatedAt, "now");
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

function stripLive(chat: KeptChat): KeptChat {
  const live = {
    ...chat.timeline.live,
    partial: [],
    tools: chat.timeline.live.tools.map((tool) => ({ ...tool, output: "" })),
  };
  return { timeline: { ...chat.timeline, live }, known: chat.known };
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
    const clean = stripLive({ timeline, known });
    chats.set(id, clean);
    if (found.updatedAt !== undefined) {
      chatVersions.set(id, found.updatedAt);
    }
    return clean;
  }
  return undefined;
}

/** Last known state, without partial text or tool output. */
export function keep(
  id: string,
  chat: KeptChat,
  updatedAt?: number,
  persists: "soon" | "now" | "never" = "soon",
): void {
  const clean = stripLive(chat);
  chats.delete(id);
  chats.set(id, clean);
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
  const { signal } = prefetch;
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
        keep(id, chatFrom(timeline, existing), updatedAt, isPersisted ? "now" : "never");
      }
    } catch {
      // Opening the chat reads it again and shows what is wrong.
    } finally {
      if (!signal.aborted) {
        ahead.delete(id);
      }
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
  if (warm?.id === id) {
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

export type SavedList = {
  agents: Array<AgentRow>;
  approvals: Array<Approval>;
  cursor: string | undefined;
};
let savedList: SavedList | undefined;
let changedListAt: number | undefined;
let readDeviceList = false;

/** The server's snapshot, never the page's optimistic edits. A stored cursor belongs only to the rows beside it. */
export function storedList(): SavedList | undefined {
  ensureBoot();
  if (!readDeviceList && savedList === undefined) {
    readDeviceList = true;
    const saved = readJson<{ session: string; list: SavedList }>(LIST);
    if (
      saved?.session !== undefined &&
      saved.session === session?.id &&
      Array.isArray(saved.list?.agents) &&
      saved.list.agents.every(isRow) &&
      Array.isArray(saved.list.approvals)
    ) {
      savedList = saved.list;
    } else if (session === undefined) {
      beginListRead();
      const agents = readJson<Array<AgentRow>>(AGENTS);
      if (Array.isArray(agents) && agents.every(isRow)) {
        const approvals = readJson<Array<Approval>>(APPROVALS);
        storeList({
          agents,
          approvals: Array.isArray(approvals) ? approvals : [],
          cursor: undefined,
        });
      }
    }
  }
  return savedList;
}

export function storeList(list: SavedList): void {
  savedList = list;
  changedListAt = Date.now();
  if (hasDevice() && document.visibilityState === "hidden") {
    flushList();
  }
}

function flushList(): void {
  if (changedListAt === undefined || savedList === undefined || session === undefined) {
    return;
  }
  const current = readJson<number>(SAVED_AT);
  const savedAt = changedListAt;
  changedListAt = undefined;
  if (!sessionHere() || (current !== undefined && current > savedAt)) {
    return;
  }
  try {
    localStorage.setItem(LIST, JSON.stringify({ session: session.id, list: savedList }));
    localStorage.removeItem(AGENTS);
    localStorage.removeItem(APPROVALS);
    writeJson(SAVED_AT, savedAt);
  } catch {
    // A full store only costs the head start.
  }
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

export function storedPlaces(): Places | undefined {
  const found = readJson<Places>(PLACES);
  return found !== undefined && Array.isArray(found.projects) && Array.isArray(found.repositories)
    ? found
    : undefined;
}

export function storePlaces(places: Places): void {
  writeJson(PLACES, places);
}

/** A month's bills as last read; without the agents behind them unless they are `isWhole`. */
export type KnownBills = { bills: Bills; isWhole: boolean };

let knownBills: ReadonlyMap<string, KnownBills> | undefined;

/** The bills this page has read, by month, and the last the device keeps of the latest month. */
export function storedBills(): ReadonlyMap<string, KnownBills> {
  if (knownBills === undefined) {
    ensureBoot();
    const found = readJson<Bills>(BILLS);
    knownBills = new Map(
      found !== undefined && Array.isArray(found.days) && Array.isArray(found.keys)
        ? [[found.month, { bills: found, isWhole: false }]]
        : [],
    );
  }
  return knownBills;
}

export function storeBills(bills: Bills): void {
  knownBills = new Map(storedBills()).set(bills.month, { bills, isWhole: true });
  if (bills.month === bills.months.at(-1)) {
    writeJson(BILLS, withoutAgents(bills));
  }
}

export function storedSignIns(): Array<SignInRow> | undefined {
  ensureBoot();
  const found = readJson<Array<SignInRow>>(SIGN_INS);
  return Array.isArray(found) ? found : undefined;
}

export async function readSignIns(): Promise<Array<SignInRow>> {
  const signIns = await api.signIns();
  writeJson(SIGN_INS, signIns);
  return signIns;
}

export function storedLimits(): Limits | undefined {
  ensureBoot();
  const found = readJson<Limits>(LIMITS);
  return typeof found?.plans === "object" ? found : undefined;
}

export async function readLimits(): Promise<Limits> {
  const limits = await api.limits();
  writeJson(LIMITS, limits);
  return limits;
}

/** What the agents used, as last read; without which agent used it unless it is `isWhole`. */
export type KnownUsage = { report: UsageReport; isWhole: boolean };

// agent-default (not a user rule): 2026-12-30 — the days the Models page opens on, which the device keeps.
export const FIRST_DAYS = 7;

let knownUsage: ReadonlyMap<number, KnownUsage> | undefined;

/** What this page has read of the agents' use, by how many days it covers, and the last the device keeps. */
export function storedUsage(): ReadonlyMap<number, KnownUsage> {
  if (knownUsage === undefined) {
    ensureBoot();
    const found = readJson<UsageReport>(USAGE);
    knownUsage = new Map(
      found !== undefined && Array.isArray(found.days) && Array.isArray(found.rows)
        ? [[FIRST_DAYS, { report: found, isWhole: false }]]
        : [],
    );
  }
  return knownUsage;
}

export function storeUsage(days: number, report: UsageReport): void {
  knownUsage = new Map(storedUsage()).set(days, { report, isWhole: true });
  if (days === FIRST_DAYS) {
    writeJson(USAGE, usageWithoutAgents(report));
  }
}

const forgets = new Set<() => void>();

/** Has `forget` run too when the person is signed out. */
export const onForget = (forget: () => void): Set<() => void> => forgets.add(forget);

/** Forgets the list, every chat, cached metadata and the drafts the Worker has, for when the person is signed out. */
export function forgetAll(): void {
  forgetLocally();
  if (hasDevice()) {
    clearDevice();
  }
  forgetSavedDrafts();
}

function forgetLocally(): void {
  prefetch.abort();
  prefetch = new AbortController();
  ahead.clear();
  dropWarm();
  for (const forget of forgets) {
    forget();
  }
  for (const timer of pendingPersist.values()) {
    clearTimeout(timer);
  }
  pendingPersist.clear();
  wanted = [];
  savedList = undefined;
  session = undefined;
  onDevice = false;
  changedListAt = undefined;
  readDeviceList = true;
  knownBills = undefined;
  knownUsage = undefined;
  bootedAt = 0;
  bootedChatId = undefined;
  chats.clear();
  chatVersions.clear();
  notedAt = 0;
}

/** Clears cached chats after reading a timeline event when another tab or action needs it. */
export { readTimelineEvents };
