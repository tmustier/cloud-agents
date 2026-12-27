import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Known } from "../clients/pi-roam/chat-model.ts";
import { applyTimelineEvent, IDLE, readTimelineEvents } from "../src/timeline.ts";
import type { Timeline } from "../src/timeline.ts";
import { api } from "./api.ts";
import { forgetSavedDrafts } from "./draft.ts";

export type KeptChat = { timeline: Timeline; known: Known };

// agent-default (not a user rule): 2026-12-26 — chats kept in memory, so that one seen before opens at once.
const MOST_CHATS = 30;
// agent-default (not a user rule): 2026-12-26 — a chat fetched ahead is given up after this long.
const AHEAD_MS = 15_000;

const AGENTS = "agents/1";

/** Where one release kept the list for good, also after a sign-out. */
const OUTLIVED = "agents/1";

const chats = new Map<string, KeptChat>();
const ahead = new Set<string>();

/** A chat as it last showed here, or as `fetchAhead` found it. A live stream brings it up to date. */
export const kept = (id: string): KeptChat | undefined => chats.get(id);

/** Without what was happening at that moment, which is over when the chat shows again. */
export function keep(id: string, { timeline, known }: KeptChat): void {
  const { model, thinking, speed, busy } = timeline.live;
  const live = {
    ...IDLE,
    busy,
    ...(model !== undefined && { model }),
    ...(thinking !== undefined && { thinking }),
    ...(speed !== undefined && { speed }),
  };
  chats.delete(id);
  chats.set(id, { timeline: { ...timeline, live }, known });
  for (const oldest of chats.keys()) {
    if (chats.size <= MOST_CHATS) {
      break;
    }
    chats.delete(oldest);
  }
}

/** Reads a chat that is likely to be opened next, unless it is here already. */
export function fetchAhead(id: string): void {
  if (chats.has(id) || ahead.has(id)) {
    return;
  }
  ahead.add(id);
  const ended = new AbortController();
  const signal = AbortSignal.any([ended.signal, AbortSignal.timeout(AHEAD_MS)]);
  void (async () => {
    try {
      for await (const event of readTimelineEvents(await api.stream(id, signal))) {
        const timeline = applyTimelineEvent(undefined, event);
        if (timeline !== undefined && !chats.has(id)) {
          const { entries, earlier } = timeline;
          keep(id, { timeline, known: { entries, earlier } });
        }
        break;
      }
    } catch {
      // Opening the chat reads it again and shows what is wrong.
    } finally {
      ahead.delete(id);
      ended.abort();
    }
  })();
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
  localStorage.removeItem(OUTLIVED);
  const brought = document.querySelector("#list");
  const list = readList(brought?.textContent);
  brought?.remove();
  if (list !== undefined) {
    storeAgents(list);
  }
  return list ?? readList(sessionStorage.getItem(AGENTS));
}

let stored: string | undefined;

export function storeAgents(agents: ReadonlyArray<AgentRow>): void {
  const next = JSON.stringify(agents);
  if (next === stored) {
    return;
  }
  stored = next;
  try {
    sessionStorage.setItem(AGENTS, next);
  } catch {
    // A full store only costs the head start.
  }
}

/** Forgets the list, every chat and the drafts the Worker has, for when the person is signed out. */
export function forgetAll(): void {
  stored = undefined;
  sessionStorage.removeItem(AGENTS);
  chats.clear();
  forgetSavedDrafts();
}
