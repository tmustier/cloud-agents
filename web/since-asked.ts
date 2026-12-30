import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { filesIn, rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made, Row } from "../clients/pi-roam/shared/chat-model.ts";
import { madeIn, sinceAsked } from "../src/since-asked.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { IDLE } from "../src/timeline.ts";
import { answeredIn } from "./answered.ts";
import { api } from "./api.ts";
import { fetchAhead, isKeptCurrent, kept, onForget } from "./kept.ts";
import { shownFor } from "./shown.ts";

/** `isRead` once it is known what there is, or that it can't be read now. */
type Read = {
  since: SinceAsked | undefined;
  isRead: boolean;
  updatedAt: number | undefined;
  work?: Promise<void>;
};
type About = Pick<AgentRow, "id" | "updatedAt" | "parentId">;

const known = new Map<string, Read>();
onForget(() => known.clear());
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

/** What of it is on the device, for a page without a connection. */
async function fromKept({ id, parentId }: About): Promise<SinceAsked | undefined> {
  const entries = kept(id)?.known.entries;
  if (entries === undefined) {
    return undefined;
  }
  const newestFirst = async function* () {
    yield* entries.toReversed();
  };
  return await sinceAsked(newestFirst(), parentId !== undefined);
}

/** Reads what the card shows, and its chat too when this is the card being looked at. */
export function readSinceAsked(agent: About, withChat = false): Promise<void> {
  const { id, updatedAt } = agent;
  const isCurrent = isKeptCurrent(id, updatedAt);
  const chat = withChat ? fetchAhead(id, updatedAt) : undefined;
  const old = known.get(id);
  if (old?.updatedAt === updatedAt) {
    return old.work ?? Promise.resolve();
  }
  const current: Read = { since: old?.since, isRead: old?.isRead === true, updatedAt };
  known.set(id, current);
  current.work = (async () => {
    const asked = api.sinceAsked(id);
    try {
      if (isCurrent && current.since === undefined) {
        const since = await fromKept(agent);
        if (since?.asked !== undefined) {
          current.since = since;
          current.isRead = true;
          tell();
        }
      }
      current.since = await asked;
    } catch {
      await chat;
      current.since ??= await fromKept(agent);
      current.updatedAt = undefined;
    } finally {
      current.isRead = true;
      delete current.work;
      tell();
    }
  })();
  return current.work;
}

type Asked = Extract<Row, { kind: "message" }>;

export type Brief = {
  /** What it showed before `asked`, when it has shown nothing since. */
  before: Made | undefined;
  asked: Asked | undefined;
  /** What it sent in the last run that sent something. */
  made: Made | undefined;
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

export function briefOf({ before, asked, sent, answer }: SinceAsked): Brief {
  const spoken = withTurns(
    rowsOf([...(asked ? [asked] : []), ...(answer ? [answer] : [])], IDLE),
    false,
  );
  const message = spoken.find((row) => row.kind === "message");
  const said = spoken.flatMap((row) => (row.kind === "answer" ? [row.text] : [])).join("\n\n");
  return {
    before: withShown(madeIn(before), message),
    asked: message,
    made: withShown(madeIn(sent), message),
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
