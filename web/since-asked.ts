import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { filesIn, rowsOf, withTurns } from "../clients/pi-roam/chat-model.ts";
import type { Made, Row } from "../clients/pi-roam/chat-model.ts";
import { madeIn, sinceAsked } from "../src/since-asked.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { IDLE } from "../src/timeline.ts";
import { answeredIn } from "./answered.ts";
import { api } from "./api.ts";
import { fetchAhead, isKeptCurrent, kept } from "./kept.ts";
import { shownFor } from "./shown.ts";

type Read = { since: SinceAsked; updatedAt: number };
type About = Pick<AgentRow, "id" | "updatedAt" | "parentId">;

const known = new Map<string, Read>();
const reading = new Map<string, Promise<void>>();
/** The agents whose brief can't be read now. */
const unread = new Set<string>();
const listeners = new Set<() => void>();

function note(id: string, read: Read | undefined): void {
  if (read === undefined) {
    unread.add(id);
  } else {
    known.set(id, read);
    unread.delete(id);
  }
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

/** Reads what an agent was last asked and what came of it, and its chat too, as that is where its reader may go next. */
export function readSinceAsked(agent: About): Promise<void> {
  const { id, updatedAt } = agent;
  const underway = reading.get(id);
  if (underway !== undefined) {
    return underway;
  }
  const isCurrent = isKeptCurrent(id, updatedAt);
  const chat = fetchAhead(id, updatedAt);
  if (known.get(id)?.updatedAt === updatedAt) {
    return Promise.resolve();
  }
  const read = (async () => {
    const asked = api.sinceAsked(id);
    try {
      if (isCurrent && !known.has(id)) {
        const since = await fromKept(agent);
        if (since?.asked !== undefined) {
          note(id, { since, updatedAt: 0 });
        }
      }
      note(id, { since: await asked, updatedAt });
    } catch {
      // The page says by itself that it has no connection, and the next look asks again.
      await chat;
      const since = await fromKept(agent);
      note(id, known.get(id) ?? (since === undefined ? undefined : { since, updatedAt: 0 }));
    } finally {
      reading.delete(id);
    }
  })();
  reading.set(id, read);
  return read;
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

const isBriefRead = (id: string) => known.has(id) || unread.has(id);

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
