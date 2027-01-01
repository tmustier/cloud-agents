import { withoutEnvelope, writtenBy } from "../clients/pi-roam/shared/chat-model.ts";
import { lettersApart, plain, startsOf, wordsOf } from "./search-words.ts";
import type { Sql } from "./sql";
import type { TimelineEntry } from "./timeline";

/** One thing a person, an agent or another agent wrote in an agent's conversation. */
export type Said = {
  entry: number;
  /** The first of an answer's parts that has text; a message's parts are one. */
  part?: number;
  at: number;
  text: string;
};

/** `GET /search?q=`: one message of each agent that has the words. */
export type Found = {
  agentId: string;
  /** The key of its row in the chat (`rowsOf` in `chat-model.ts`). */
  row: string;
  at: number;
  /** The text around the match, cut before and after each matching word: every second piece matched. */
  excerpt: Array<string>;
};

// A Durable Object's row holds 2 MB, and a character takes up to 4 bytes.
const MAX_CHARS = 500_000;
/** What a search found, the best first. */
export type Search = {
  found: Array<Found>;
  /** What was searched for instead, when nothing has the words as they were written. */
  corrected?: string;
};

// agent-default (not a user rule): 2026-12-30 — agents one search answers with, of the owner's own threads and of all others.
const MOST_FOUND = 30;
// agent-default (not a user rule): 2026-12-30 — letters from which on a word is corrected by one letter, and by two.
const ONE_WRONG = 4;
const TWO_WRONG = 8;
// agent-default (not a user rule): 2026-12-30 — messages that have a word before another is corrected to it, as others are typos too.
const COMMON = 3;
// agent-default (not a user rule): 2026-12-30 — how much it says about a conversation that its first message has the words, where 1 is that they are in 10 of its 100 messages.
const ASKED_WEIGHT = 1;
// agent-default (not a user rule): 2026-12-30 — the age at which a message counts for half as much as a new one.
const HALF_AS_MUCH_MS = 14 * 24 * 3_600_000;
// agent-default (not a user rule): 2026-12-26 — words shown around a match.
const EXCERPT_WORDS = 16;
const CUT = "\u0001";

/**
 * What of `entries` was said here first. Tool calls, their results and thoughts are not said, and a child's report is
 * in the child's own conversation.
 */
export function saidIn(entries: ReadonlyArray<TimelineEntry>): Array<Said> {
  return entries.flatMap((entry): Array<Said> => {
    const isPerson = entry.source === undefined || entry.source === "user";
    if (
      entry.role !== "assistant" &&
      (entry.role !== "user" || !(isPerson || entry.source === "agent"))
    ) {
      return [];
    }
    const written = entry.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n\n");
    const text = (isPerson ? writtenBy(entry.author, written) : withoutEnvelope(written))
      .trim()
      .slice(0, MAX_CHARS);
    if (text === "") {
      return [];
    }
    const said: Said = { entry: entry.id, at: entry.at ?? 0, text };
    if (entry.role === "assistant") {
      said.part = entry.parts.findIndex((part) => part.type === "text" && part.text.trim() !== "");
    }
    return [said];
  });
}

const phrase = (word: string) => `"${word.replaceAll('"', '""')}"*`;
const anyForm = (word: string) => `(${startsOf(word).map(phrase).join(" OR ")})`;

/** `text` for FTS5's MATCH, where each word may also be the start of one; undefined when it has no word. */
export function matchOf(text: string): string | undefined {
  const words = wordsOf(text);
  return words.length === 0 ? undefined : words.map(anyForm).join(" AND ");
}

type Hit = { id: number; agent_id: string };
type Together = { own: Array<Hit>; others: Array<Hit> };

/** The index of what was said in every agent's conversation. */
export class SaidIndex {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS said (
      id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL,
      part INTEGER, text TEXT NOT NULL, UNIQUE (agent_id, entry))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS said_agents (
      agent_id TEXT PRIMARY KEY, count INTEGER NOT NULL, first_entry INTEGER NOT NULL) WITHOUT ROWID`);
    if (
      sql.exec("SELECT 1 FROM said_agents LIMIT 1").toArray().length === 0 &&
      sql.exec("SELECT 1 FROM said LIMIT 1").toArray().length > 0
    ) {
      sql.exec(
        `INSERT INTO said_agents (agent_id, count, first_entry)
         SELECT agent_id, COUNT(*), MIN(entry) FROM said GROUP BY agent_id`,
      );
    }
    sql.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS said_words USING fts5(text, content='said', content_rowid='id')",
    );
    sql.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS said_vocabulary USING fts5vocab('said_words', 'row')",
    );
  }

  /** Adds messages; those it has already count once. */
  add(agentId: string, messages: ReadonlyArray<Said>): void {
    let addedCount = 0;
    let minEntry = Number.POSITIVE_INFINITY;
    for (const { entry, part, at, text } of messages) {
      const added = this.#sql
        .exec<{ id: number }>(
          `INSERT INTO said (agent_id, entry, part, at, text) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING RETURNING id`,
          agentId,
          entry,
          part ?? null,
          at,
          text,
        )
        .toArray()[0];
      if (added !== undefined) {
        this.#sql.exec("INSERT INTO said_words (rowid, text) VALUES (?, ?)", added.id, text);
        addedCount += 1;
        if (entry < minEntry) {
          minEntry = entry;
        }
      }
    }
    if (addedCount > 0) {
      this.#sql.exec(
        `INSERT INTO said_agents (agent_id, count, first_entry) VALUES (?, ?, ?)
         ON CONFLICT (agent_id) DO UPDATE SET
           count = count + excluded.count,
           first_entry = MIN(first_entry, excluded.first_entry)`,
        agentId,
        addedCount,
        minEntry,
      );
    }
  }

  /**
   * Finds `text`. The threads in `own` come first, those with all of it in one message before those with its words in
   * several. Then come all others.
   */
  search(text: string, own: ReadonlyArray<string> = [], mayCorrect = false): Search {
    // SQLite takes seconds to cut excerpts around a letter that starts words everywhere.
    const words = wordsOf(text).filter((word) => !/^[a-z]$/i.test(word));
    const hits = this.#together(words, own);
    if (words.length > 1 && hits.own.length < MOST_FOUND) {
      const known = new Set(hits.own.map(({ agent_id }) => agent_id));
      hits.own.push(
        ...this.#apart(
          words,
          own.filter((id) => !known.has(id)),
        ).slice(0, MOST_FOUND - known.size),
      );
    }
    const all = [...hits.own, ...hits.others];
    if (all.length === 0 && mayCorrect) {
      const corrected = this.#corrected(words);
      return corrected === undefined
        ? { found: [] }
        : { found: this.search(corrected, own).found, corrected };
    }
    return { found: this.#excerpts(words, all) };
  }

  /**
   * The newest message of each agent that has every word. First come agents that were asked with these words at the
   * start, or that have them in many of their messages: theirs is a conversation about it, not one that mentions it.
   */
  #together(words: ReadonlyArray<string>, own: ReadonlyArray<string>): Together {
    const match = matchOf(words.join(" "));
    const hits =
      match === undefined
        ? []
        : this.#sql
            .exec<Hit & { is_own: number }>(
              `WITH matched AS (
                 SELECT said.agent_id, MAX(said.entry) AS newest, MIN(said.entry) AS oldest,
                   COUNT(*) AS times
                 FROM said_words JOIN said ON said.id = said_words.rowid
                 WHERE said_words MATCH ?1 GROUP BY said.agent_id),
               weighed AS (
                 SELECT said.id, said.agent_id, said.at,
                   said.agent_id IN (SELECT value FROM json_each(?2)) AS is_own,
                   times / sqrt(sa.count) + ?4 * (oldest = sa.first_entry) AS weight
                 FROM matched
                 JOIN said_agents sa ON sa.agent_id = matched.agent_id
                 JOIN said ON said.agent_id = matched.agent_id AND said.entry = matched.newest),
               numbered AS (
                 SELECT id, agent_id, is_own, ROW_NUMBER() OVER (PARTITION BY is_own
                   ORDER BY weight / (1 + (?5 - at) / ?6) DESC, at DESC) AS place
                 FROM weighed)
               SELECT id, agent_id, is_own FROM numbered WHERE place <= ?3 ORDER BY place`,
              match,
              JSON.stringify(own),
              MOST_FOUND,
              ASKED_WEIGHT,
              Date.now(),
              HALF_AS_MUCH_MS,
            )
            .toArray();
    return {
      own: hits.filter(({ is_own }) => is_own === 1),
      others: hits.filter(({ is_own }) => is_own === 0),
    };
  }

  /** For each of `own` that has every word, but in no one message, the message that has most of them. */
  #apart(words: ReadonlyArray<string>, own: ReadonlyArray<string>): Array<Hit> {
    let agents = own;
    for (const word of words) {
      if (agents.length === 0) {
        return [];
      }
      agents = this.#sql
        .exec<{ agent_id: string }>(
          `SELECT DISTINCT said.agent_id FROM said_words JOIN said ON said.id = said_words.rowid
           WHERE said_words MATCH ? AND said.agent_id IN (SELECT value FROM json_each(?))`,
          anyForm(word),
          JSON.stringify(agents),
        )
        .toArray()
        .map(({ agent_id }) => agent_id);
    }
    const best = new Map<string, Hit>();
    const byRank = this.#sql.exec<Hit>(
      `SELECT said.id, said.agent_id FROM said_words JOIN said ON said.id = said_words.rowid
       WHERE said_words MATCH ? AND said.agent_id IN (SELECT value FROM json_each(?)) ORDER BY rank`,
      words.map(anyForm).join(" OR "),
      JSON.stringify(agents),
    );
    for (const hit of byRank.toArray()) {
      if (!best.has(hit.agent_id)) {
        best.set(hit.agent_id, hit);
      }
    }
    return [...best.values()];
  }

  #excerpts(words: ReadonlyArray<string>, hits: ReadonlyArray<Hit>): Array<Found> {
    if (hits.length === 0) {
      return [];
    }
    const rows = this.#sql
      .exec<{
        id: number;
        agent_id: string;
        entry: number;
        part: number | null;
        at: number;
        excerpt: string;
      }>(
        `SELECT said.id, said.agent_id, said.entry, said.part, said.at,
           snippet(said_words, 0, ?2, ?2, '…', ?3) AS excerpt
         FROM said_words JOIN said ON said.id = said_words.rowid
         WHERE said_words MATCH ?1 AND said_words.rowid IN (SELECT value FROM json_each(?4))`,
        words.map(anyForm).join(" OR "),
        CUT,
        EXCERPT_WORDS,
        JSON.stringify(hits.map(({ id }) => id)),
      )
      .toArray();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return hits.flatMap(({ id }) => {
      const row = byId.get(id);
      return row === undefined
        ? []
        : [
            {
              agentId: row.agent_id,
              row: row.part === null ? `${row.entry}` : `${row.entry}-${row.part}`,
              at: row.at,
              excerpt: row.excerpt.split(CUT),
            },
          ];
    });
  }

  /** `words` with those that nobody said replaced by the likeliest that somebody did. */
  #corrected(words: ReadonlyArray<string>): string | undefined {
    let isCorrected = false;
    const corrected = words.map((word) => {
      const known = this.#sql
        .exec("SELECT 1 FROM said_words WHERE said_words MATCH ? LIMIT 1", anyForm(word))
        .toArray();
      const likely = known.length > 0 ? undefined : this.#likely(plain(word));
      isCorrected ||= likely !== undefined;
      return likely ?? word;
    });
    return isCorrected ? corrected.join(" ") : undefined;
  }

  #likely(word: string): string | undefined {
    const length = Array.from(word).length;
    if (length < ONE_WRONG || !/^\p{L}+$/u.test(word)) {
      return undefined;
    }
    let most = length < TWO_WRONG ? 1 : 2;
    let likely: string | undefined;
    const terms = this.#sql.exec<{ term: string }>(
      `SELECT term FROM said_vocabulary
       WHERE LENGTH(term) BETWEEN ? AND ? AND doc >= ? ORDER BY doc DESC`,
      length - most,
      length + most,
      COMMON,
    );
    for (const { term } of terms) {
      const apart = lettersApart(word, term, most);
      if (apart <= most) {
        likely = term;
        if (apart === 1) {
          break;
        }
        most = apart - 1;
      }
    }
    return likely;
  }
}
