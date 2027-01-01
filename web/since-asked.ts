import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { filesIn, rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made, Row } from "../clients/pi-roam/shared/chat-model.ts";
import { canBeSeen, madeIn } from "../src/since-asked.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { answeredIn } from "./answered.ts";
import { api } from "./api.ts";
import { canPersist, ownerSignal, session, stillSignedInHere } from "./owner.ts";
import { bootedSinceAsked, fetchAhead, isKeptCurrent, kept, onForget } from "./kept.ts";
import { shownFor } from "./shown.ts";

/** Explicit lifecycle of a card's brief read. */
type Read =
  | {
      readonly phase: "loading";
      since: SinceAsked | undefined;
      isRead: boolean;
      readonly updatedAt: number;
      readonly work: Promise<void>;
    }
  | {
      readonly phase: "local";
      readonly since: SinceAsked;
      readonly isRead: true;
      readonly updatedAt: number;
    }
  | {
      readonly phase: "ready";
      readonly since: SinceAsked | undefined;
      readonly isRead: true;
      readonly updatedAt: number;
    }
  | {
      readonly phase: "failed";
      readonly since: SinceAsked | undefined;
      readonly isRead: true;
      readonly updatedAt: undefined;
    };
type About = Pick<AgentRow, "id" | "updatedAt" | "parentId">;

const SENDS: ReadonlySet<string> = new Set(["send_file", "ui", "show_map", "show_change"]);
// agent-default (not a user rule): 2026-12-29 — matches `src/since-asked.ts`.
const MOST_MESSAGES_BACK = 3;
// agent-default (not a user rule): 2027-01-01 — recent Focus briefs persisted on the device so Focus renders on frame 0.
const MOST_STORED_BRIEFS = 8;
const BRIEFS_KEY = "kept/briefs/1";

const isPerson = ({ role, source }: TimelineEntry) =>
  role === "user" && (source === undefined || source === "user");

const isRunsEnd = ({ role, parts, error }: TimelineEntry) =>
  role === "assistant" && error === undefined && !parts.some(({ type }) => type === "tool_call");

function showsAnything(entries: ReadonlyArray<TimelineEntry>): boolean {
  const made = madeIn(entries);
  return (
    made !== undefined &&
    (made.changes.length > 0 || [...made.files, ...made.asked.flatMap(filesIn)].some(canBeSeen))
  );
}

class SyncSends {
  readonly entries: Array<TimelineEntry> = [];
  readonly #shownIn = new Set<string>();
  #isWhole = false;

  add(entry: TimelineEntry): void {
    if (this.#isWhole) {
      return;
    }
    if (isRunsEnd(entry)) {
      if (this.entries.length > 0 && madeIn(this.entries) !== undefined) {
        this.#isWhole = true;
      } else {
        this.entries.length = 0;
        this.#shownIn.clear();
      }
    } else {
      const parts = entry.parts.filter((part) => this.#isSend(part));
      if (parts.length > 0) {
        this.entries.unshift({ ...entry, parts });
      }
    }
  }

  #isSend(part: TimelineEntry["parts"][number]): boolean {
    if (part.type === "tool_result" && part.name === "ask_owner" && /^Shown: /m.test(part.text)) {
      this.#shownIn.add(part.callId);
    }
    return (
      (part.type === "tool_call" || part.type === "tool_result") &&
      (SENDS.has(part.name) || this.#shownIn.has(part.callId))
    );
  }
}

function answerInSync(entries: ReadonlyArray<TimelineEntry>): TimelineEntry | undefined {
  const answers = rowsOf(entries, IDLE).flatMap((row) =>
    row.kind === "answer" && !row.sentBack ? [row] : [],
  );
  let person: number | undefined;
  let last: number | undefined;
  for (const { key, to } of answers) {
    const id = Number(key.split("-")[0]);
    if (id !== last && to === undefined) {
      person = id;
    }
    last = id;
  }
  return entries.find(({ id }) => id === (person ?? last));
}

/** Synchronous version of `sinceAsked` for in-memory `kept(id)` entry arrays. */
export function sinceAskedSync(
  entries: ReadonlyArray<TimelineEntry>,
  isHelper: boolean,
): SinceAsked {
  const spoken: Array<TimelineEntry> = [];
  const sent = new SyncSends();
  let before = new SyncSends();
  let asked: TimelineEntry | undefined;
  let back = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) {
      continue;
    }
    const isAsk = isPerson(entry) || (isHelper && entry.source === "agent");
    if (asked === undefined) {
      if (entry.role === "user" || isRunsEnd(entry)) {
        spoken.unshift(entry);
      }
      sent.add(entry);
      if (isAsk) {
        asked = entry;
        if (showsAnything(sent.entries)) {
          break;
        }
      }
      continue;
    }
    before.add(entry);
    if (isRunsEnd(entry) || isAsk) {
      if (showsAnything(before.entries)) {
        break;
      }
      before = new SyncSends();
    }
    if (isAsk) {
      back += 1;
      if (back === MOST_MESSAGES_BACK) {
        break;
      }
    }
  }
  const answer = answerInSync(spoken);
  const lastSent = sent.entries.at(-1);
  const isSentBefore =
    lastSent !== undefined &&
    answer !== undefined &&
    spoken.some((entry) => isRunsEnd(entry) && entry.id > lastSent.id && entry.id < answer.id);
  return {
    before: showsAnything(before.entries) ? before.entries : [],
    ...(asked && { asked }),
    sent: sent.entries,
    ...(isSentBefore && { isSentBefore }),
    ...(answer && { answer }),
  };
}

function isSinceAsked(value: unknown): value is SinceAsked {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "before" in value &&
    Array.isArray(value.before) &&
    "sent" in value &&
    Array.isArray(value.sent)
  );
}

function isStoredBriefEntry(value: unknown): value is { key: string; since: SinceAsked } {
  return (
    typeof value === "object" &&
    value !== null &&
    "key" in value &&
    typeof value.key === "string" &&
    "since" in value &&
    isSinceAsked(value.since)
  );
}

let storedBriefs: { sessionId: string; map: Map<string, SinceAsked> } | undefined;

function loadStoredBriefs(): Map<string, SinceAsked> | undefined {
  if (typeof document === "undefined" || !stillSignedInHere() || session === undefined) {
    return undefined;
  }
  if (storedBriefs?.sessionId === session.id) {
    return storedBriefs.map;
  }
  const map = new Map<string, SinceAsked>();
  try {
    const raw = localStorage.getItem(BRIEFS_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "session" in parsed &&
        parsed.session === session.id &&
        "entries" in parsed &&
        Array.isArray(parsed.entries)
      ) {
        const entries: ReadonlyArray<unknown> = parsed.entries;
        for (const item of entries) {
          if (isStoredBriefEntry(item)) {
            map.set(item.key, item.since);
          }
        }
      }
    }
  } catch {
    // Ignore unreadable cache; regular API fetches recover.
  }
  storedBriefs = { sessionId: session.id, map };
  return map;
}

const briefKey = (id: string, updatedAt: number) => `${id}:${updatedAt}`;

function storedBrief(id: string, updatedAt: number): SinceAsked | undefined {
  return loadStoredBriefs()?.get(briefKey(id, updatedAt));
}

function persistBrief(id: string, updatedAt: number, since: SinceAsked): void {
  if (typeof document === "undefined" || !canPersist() || session === undefined) {
    return;
  }
  const map = loadStoredBriefs();
  if (map === undefined) {
    return;
  }
  const key = briefKey(id, updatedAt);
  map.delete(key);
  map.set(key, since);
  while (map.size > MOST_STORED_BRIEFS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
  try {
    localStorage.setItem(
      BRIEFS_KEY,
      JSON.stringify({
        session: session.id,
        entries: [...map.entries()].map(([entryKey, entrySince]) => ({
          key: entryKey,
          since: entrySince,
        })),
      }),
    );
  } catch {
    // A full store only costs the reload head start.
  }
}

const known = new Map<string, Read>();
onForget(() => {
  known.clear();
  storedBriefs = undefined;
});
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) {
    listener();
  }
}

function listen(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What of it is on the device, for a page without a connection or before the network answers. */
function fromKeptSync({ id, parentId }: About): SinceAsked | undefined {
  const entries = kept(id)?.known.entries;
  return entries === undefined ? undefined : sinceAskedSync(entries, parentId !== undefined);
}

/** Populates `known` synchronously from boot, the persisted LRU, or an up-to-date local chat. */
function hydrateSync(agent: About): void {
  if (ownerSignal.aborted) {
    return;
  }
  const { id, updatedAt } = agent;
  const old = known.get(id);
  if (
    old !== undefined &&
    old.updatedAt === updatedAt &&
    (old.phase === "ready" || old.phase === "loading")
  ) {
    return;
  }
  const cached = bootedSinceAsked(id, updatedAt) ?? storedBrief(id, updatedAt);
  if (cached !== undefined) {
    known.set(id, { phase: "ready", since: cached, isRead: true, updatedAt });
    return;
  }
  if (old?.isRead === true && old.updatedAt === updatedAt) {
    return;
  }
  if (isKeptCurrent(id, updatedAt)) {
    const local = fromKeptSync(agent);
    if (local?.asked !== undefined) {
      known.set(id, { phase: "local", since: local, isRead: true, updatedAt });
    }
  }
}

/** Reads what the card shows, and its chat too when this is the card being looked at. */
export function readSinceAsked(agent: About, withChat = false): Promise<void> {
  if (ownerSignal.aborted) {
    return Promise.resolve();
  }
  const { id, updatedAt } = agent;
  hydrateSync(agent);
  const chat = withChat ? fetchAhead(id, updatedAt) : undefined;
  const old = known.get(id);
  if (old !== undefined && old.updatedAt === updatedAt) {
    if (old.phase === "ready") {
      if (old.since !== undefined && storedBrief(id, updatedAt) === undefined) {
        persistBrief(id, updatedAt, old.since);
      }
      return Promise.resolve();
    }
    if (old.phase === "loading") {
      return old.work;
    }
  }
  let resolveWork!: () => void;
  const work = new Promise<void>((resolve) => {
    resolveWork = resolve;
  });
  const current: Extract<Read, { phase: "loading" }> = {
    phase: "loading",
    since: old?.since,
    isRead: old?.isRead === true,
    updatedAt,
    work,
  };
  known.set(id, current);
  void (async () => {
    try {
      const next = await api.sinceAsked(id);
      if (known.get(id) !== current || ownerSignal.aborted) {
        return;
      }
      known.set(id, { phase: "ready", since: next, isRead: true, updatedAt });
      persistBrief(id, updatedAt, next);
      tell();
    } catch {
      await chat;
      const fallback = current.since ?? fromKeptSync(agent);
      if (known.get(id) !== current || ownerSignal.aborted) {
        return;
      }
      known.set(id, { phase: "failed", since: fallback, isRead: true, updatedAt: undefined });
      tell();
    } finally {
      resolveWork();
    }
  })();
  return work;
}

type Asked = Extract<Row, { kind: "message" }>;

export type Brief = {
  /** What it showed before `asked`, when it has shown nothing since. */
  before: Made | undefined;
  beforeAt: number | undefined;
  asked: Asked | undefined;
  /** What it sent in the last run that sent something. */
  made: Made | undefined;
  madeAt: number | undefined;
  /** It came with an earlier answer than this one. */
  isMadeBefore: boolean;
  answer: string | undefined;
};

/** `made`, with what its questions showed among its files: of an answered one, what was chosen. */
function withShown(made: Made | undefined, asked: Asked | undefined): Made | undefined {
  if (made === undefined) {
    return undefined;
  }
  const { answered } = answeredIn(asked?.text ?? "");
  const shown = made.asked.flatMap((one) => {
    const answer = answered.find(({ question }) => question === one.question)?.answer;
    const chosen = answer === undefined ? undefined : shownFor(one, answer);
    return chosen === undefined ? filesIn(one) : [chosen.file];
  });
  const files = [...made.files, ...shown].filter(
    ({ id }, index, all) => all.findIndex((one) => one.id === id) === index,
  );
  return { ...made, asked: [], files };
}

export function briefOf({ before, asked, sent, isSentBefore, answer }: SinceAsked): Brief {
  const spoken = withTurns(
    rowsOf([...(asked ? [asked] : []), ...(answer ? [answer] : [])], IDLE),
    false,
  );
  const message = spoken.find((row) => row.kind === "message");
  const said = spoken.flatMap((row) => (row.kind === "answer" ? [row.text] : [])).join("\n\n");
  return {
    before: withShown(madeIn(before), message),
    beforeAt: before.at(-1)?.at,
    asked: message,
    made: withShown(madeIn(sent), message),
    madeAt: sent.at(-1)?.at,
    isMadeBefore: isSentBefore === true,
    answer: said === "" ? undefined : said,
  };
}

/** What was read of it so far. */
export function briefNow(id: string): Brief | undefined {
  const since = known.get(id)?.since;
  return since === undefined ? undefined : briefOf(since);
}

const isBriefRead = (id: string) => known.get(id)?.isRead === true;

/** The brief is undefined until it is read, or when it can't be: `isRead` tells which. */
export function useBrief(agent: AgentRow) {
  const { id, updatedAt, parentId } = agent;
  hydrateSync({ id, updatedAt, parentId });
  const since = useSyncExternalStore(listen, () => known.get(id)?.since);
  const isRead = useSyncExternalStore(listen, () => isBriefRead(id));
  // Before it is drawn, as what the device has of it is there at once.
  useLayoutEffect(() => {
    void readSinceAsked({ id, updatedAt, parentId });
  }, [id, updatedAt, parentId]);
  const brief = useMemo(() => (since === undefined ? undefined : briefOf(since)), [since]);
  return { brief, isRead };
}

/** Whether the first card can be drawn whole, or was waited for long enough. Later cards are read ahead. */
export function useFirstBrief(agent: AgentRow | undefined, isReady: boolean): boolean {
  const [isBegun, setBegun] = useState(false);
  const { id, updatedAt, parentId } = agent ?? {};
  if (isReady && id !== undefined && updatedAt !== undefined) {
    hydrateSync({ id, updatedAt, parentId });
  }
  const isRead = useSyncExternalStore(listen, () => id === undefined || isBriefRead(id));
  const isDone = isReady && (isBegun || isRead);
  if (isDone && !isBegun) {
    setBegun(true);
  }
  // Before it is drawn, as what the device has of it is there at once.
  useLayoutEffect(() => {
    if (isDone || !isReady || id === undefined || updatedAt === undefined) {
      return undefined;
    }
    void readSinceAsked({ id, updatedAt, parentId });
    const timer = setTimeout(() => setBegun(true), BRIEF_MS);
    return () => clearTimeout(timer);
  }, [isDone, isReady, id, updatedAt, parentId]);
  return isDone;
}

// agent-default (not a user rule): 2026-12-30 — how long a card waits for what it is about, so that this doesn't move it.
export const BRIEF_MS = 1000;
