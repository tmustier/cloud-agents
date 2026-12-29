import { useEffect, useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { rowsOf, withTurns } from "../clients/pi-roam/chat-model.ts";
import type { Made, Row } from "../clients/pi-roam/chat-model.ts";
import { sinceAsked } from "../src/since-asked.ts";
import type { SinceAsked } from "../src/since-asked.ts";
import { IDLE } from "../src/timeline.ts";
import { api } from "./api.ts";
import { fetchAhead, kept } from "./kept.ts";

type Read = { since: SinceAsked; updatedAt: number };
type About = Pick<AgentRow, "id" | "updatedAt" | "parentId">;

const known = new Map<string, Read>();
const reading = new Map<string, Promise<void>>();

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
  const chat = fetchAhead(id, updatedAt);
  if (known.get(id)?.updatedAt === updatedAt) {
    return Promise.resolve();
  }
  const read = (async () => {
    try {
      known.set(id, { since: await api.sinceAsked(id), updatedAt });
    } catch {
      // The page says by itself that it has no connection, and the next look asks again.
      await chat;
      const since = await fromKept(agent);
      if (since !== undefined && !known.has(id)) {
        known.set(id, { since, updatedAt: 0 });
      }
    } finally {
      reading.delete(id);
    }
  })();
  reading.set(id, read);
  return read;
}

export type Brief = {
  asked: Extract<Row, { kind: "message" }> | undefined;
  /** What it sent in the last run that sent something. */
  made: Made | undefined;
  answer: string | undefined;
};

export function briefOf({ asked, sent, answer }: SinceAsked): Brief {
  const entries = [...(asked ? [asked] : []), ...sent, ...(answer ? [answer] : [])];
  const rows = withTurns(
    rowsOf(
      entries.toSorted((one, other) => one.id - other.id),
      IDLE,
    ),
    false,
  );
  const said = rows.flatMap((row) => (row.kind === "answer" ? [row.text] : [])).join("\n\n");
  return {
    asked: rows.find((row) => row.kind === "message"),
    made: rows.findLast((row) => row.kind === "made"),
    answer: said === "" ? undefined : said,
  };
}

/** The brief is undefined until it is read, or when it can't be: `isRead` tells which. */
export function useBrief(agent: AgentRow) {
  const { id, updatedAt, parentId } = agent;
  const [since, setSince] = useState(() => known.get(id)?.since);
  const [isRead, setRead] = useState(since !== undefined);
  useEffect(() => {
    let isLeft = false;
    void readSinceAsked({ id, updatedAt, parentId }).then(() => {
      if (!isLeft) {
        setSince(known.get(id)?.since);
        setRead(true);
      }
    });
    return () => {
      isLeft = true;
    };
  }, [id, updatedAt, parentId]);
  const brief = useMemo(() => (since === undefined ? undefined : briefOf(since)), [since]);
  return { brief, isRead };
}
