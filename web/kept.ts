import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Known } from "../clients/pi-roam/chat-model.ts";
import { applyTimelineEvent, IDLE, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline, TimelineEvent } from "../src/timeline.ts";
import { api } from "./api.ts";
import type { Approval, Models, ProjectRow, Workspace } from "./api.ts";
import { forgetSavedDrafts, namesIn } from "./draft.ts";

export type KeptChat = { timeline: Timeline; known: Known };
export type Places = { projects: Array<ProjectRow>; repositories: Array<string> };

// agent-default (not a user rule): 2026-12-26 — chats kept in memory, so that one seen before opens at once.
const MOST_CHATS = 30;
// agent-default (not a user rule): 2026-12-27 — recent chats kept in this tab's sessionStorage so iOS tab reloads open at once.
const SESSION_CHATS = 6;
// agent-default (not a user rule): 2026-12-27 — skip persisting oversized chats in sessionStorage.
const MAX_SESSION_CHAT_BYTES = 180_000;
// agent-default (not a user rule): 2026-12-27 — how long after streaming pauses a chat is flushed to sessionStorage.
const PERSIST_MS = 800;
// agent-default (not a user rule): 2026-12-26 — a chat fetched ahead is given up after this long.
const AHEAD_MS = 15_000;
// agent-default (not a user rule): 2026-12-27 — how long a stream warmed on touch-down waits to be claimed.
const WARM_MS = 4000;
// agent-default (not a user rule): 2026-12-27 — how long HTML bootstrap data counts as fresh on mount.
const BOOT_FRESH_MS = 3000;

const AGENTS = "agents/1";
const APPROVALS = "approvals/1";
const MODELS = "models/1";
const WORKSPACE = "workspace/1";
const PLACES = "places/1";
const CHAT_INDEX = "chats/1";
const CHAT_PREFIX = "chat/";

/** Where one release kept the list for good, also after a sign-out. */
const OUTLIVED = "agents/1";

const chats = new Map<string, KeptChat>();
const chatVersions = new Map<string, number>();
const ahead = new Set<string>();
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

function hasSessionStorage(): boolean {
  return typeof sessionStorage !== "undefined";
}

function readJson<T>(key: string): T | undefined {
  if (!hasSessionStorage()) {
    return undefined;
  }
  try {
    const raw = sessionStorage.getItem(key);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this module writes these sessionStorage keys.
    return raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!hasSessionStorage()) {
    return;
  }
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full store only costs the head start.
  }
}

function persistChatNow(id: string): void {
  clearTimeout(pendingPersist.get(id));
  pendingPersist.delete(id);
  if (!hasSessionStorage()) {
    return;
  }
  const chat = chats.get(id);
  if (chat === undefined) {
    return;
  }
  try {
    const serialized = JSON.stringify(chat);
    if (serialized.length > MAX_SESSION_CHAT_BYTES) {
      return;
    }
    sessionStorage.setItem(CHAT_PREFIX + id, serialized);
    const index = (readJson<Array<string>>(CHAT_INDEX) ?? []).filter((one) => one !== id);
    index.push(id);
    while (index.length > SESSION_CHATS) {
      const evicted = index.shift();
      if (evicted !== undefined) {
        sessionStorage.removeItem(CHAT_PREFIX + evicted);
      }
    }
    sessionStorage.setItem(CHAT_INDEX, JSON.stringify(index));
  } catch {
    // Quota exceeded only costs the reload head start.
  }
}

function schedulePersistChat(id: string): void {
  if (!hasSessionStorage()) {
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
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(OUTLIVED);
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
      const timeline = applyTimelineEvent(undefined, boot.chat.snapshot);
      if (timeline !== undefined) {
        const { entries, earlier } = timeline;
        const row = boot.agents?.find((one) => one.id === boot.chat?.id);
        keep(boot.chat.id, { timeline, known: { entries, earlier } }, row?.updatedAt, true);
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
  const { model, thinking, speed, busy } = chat.timeline.live;
  const live = {
    ...IDLE,
    busy,
    ...(model !== undefined && { model }),
    ...(thinking !== undefined && { thinking }),
    ...(speed !== undefined && { speed }),
  };
  return { timeline: { ...chat.timeline, live }, known: chat.known };
}

/** A chat as it last showed here, in this tab's sessionStorage, or as `fetchAhead` found it. */
export function kept(id: string): KeptChat | undefined {
  ensureBoot();
  const inMemory = chats.get(id);
  if (inMemory !== undefined) {
    return inMemory;
  }
  const fromSession = readJson<KeptChat>(CHAT_PREFIX + id);
  if (
    fromSession !== undefined &&
    Array.isArray(fromSession.timeline?.entries) &&
    Array.isArray(fromSession.known?.entries)
  ) {
    const clean = stripLive(fromSession);
    chats.set(id, clean);
    return clean;
  }
  return undefined;
}

/** Without what was happening at that moment, which is over when the chat shows again. */
export function keep(
  id: string,
  chat: KeptChat,
  updatedAt?: number,
  persistImmediately = false,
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
  if (persistImmediately) {
    persistChatNow(id);
  } else {
    schedulePersistChat(id);
  }
}

/** Reads a chat snapshot ahead of time when missing or stale relative to `updatedAt`. */
export function fetchAhead(id: string, updatedAt?: number): void {
  if (ahead.has(id) || warm?.id === id) {
    return;
  }
  const existing = kept(id);
  if (existing !== undefined) {
    if (updatedAt === undefined || (chatVersions.get(id) ?? 0) >= updatedAt) {
      return;
    }
  }
  ahead.add(id);
  const ended = new AbortController();
  const signal = AbortSignal.any([ended.signal, AbortSignal.timeout(AHEAD_MS)]);
  void (async () => {
    try {
      const snapshot = await api.snapshot(id, signal);
      const timeline = applyTimelineEvent(existing?.timeline, snapshot);
      if (timeline !== undefined) {
        const { entries, earlier } = timeline;
        keep(id, { timeline, known: { entries, earlier } }, updatedAt, true);
      }
    } catch {
      // Opening the chat reads it again and shows what is wrong.
    } finally {
      ahead.delete(id);
      ended.abort();
    }
  })();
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
 * The list to show until it is read again: the one the page came with, or else as it was last read in this tab or
 * installed page. That one goes when the tab is closed and when the sign-in ends.
 */
export function storedAgents(): ReadonlyArray<AgentRow> | undefined {
  ensureBoot();
  return hasSessionStorage() ? readList(sessionStorage.getItem(AGENTS)) : undefined;
}

let storedAgentsJson: string | undefined;

export function storeAgents(agents: ReadonlyArray<AgentRow>): void {
  const next = JSON.stringify(agents);
  if (next === storedAgentsJson) {
    return;
  }
  storedAgentsJson = next;
  if (!hasSessionStorage()) {
    return;
  }
  try {
    sessionStorage.setItem(AGENTS, next);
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

export function storedPlaces(): Places | undefined {
  const found = readJson<Places>(PLACES);
  return found !== undefined && Array.isArray(found.projects) && Array.isArray(found.repositories)
    ? found
    : undefined;
}

export function storePlaces(places: Places): void {
  writeJson(PLACES, places);
}

/** Forgets the list, every chat, cached metadata and the drafts the Worker has, for when the person is signed out. */
export function forgetAll(): void {
  dropWarm();
  for (const timer of pendingPersist.values()) {
    clearTimeout(timer);
  }
  pendingPersist.clear();
  storedAgentsJson = undefined;
  storedApprovalsJson = undefined;
  bootedAt = 0;
  bootedChatId = undefined;
  chats.clear();
  chatVersions.clear();
  if (hasSessionStorage()) {
    for (const key of [AGENTS, APPROVALS, MODELS, WORKSPACE, PLACES, CHAT_INDEX]) {
      sessionStorage.removeItem(key);
    }
    for (const key of namesIn(sessionStorage)) {
      if (key.startsWith(CHAT_PREFIX)) {
        sessionStorage.removeItem(key);
      }
    }
  }
  forgetSavedDrafts();
}

/** Clears cached chats after reading a timeline event when another tab or action needs it. */
export { readTimelineEvents };
