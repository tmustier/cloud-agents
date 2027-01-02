import { withoutEnvelope, writtenBy } from "../clients/pi-roam/shared/chat-model.ts";
import { ASKED_WEIGHT, HALF_AS_MUCH_MS, MOST_FOUND, rowKey, searchedWords } from "./search-rank.ts";
import type { SaidPage, SaidRow } from "./search-rank.ts";
import { excerptOf, formsOf, lettersOf } from "./search-excerpt.ts";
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

// agent-default (not a user rule): 2026-12-30 — letters from which on a word is corrected by one letter, and by two.
const ONE_WRONG = 4;
const TWO_WRONG = 8;
// agent-default (not a user rule): 2026-12-30 — messages that have a word before another is corrected to it, as others are typos too.
const COMMON = 3;
// agent-default (not a user rule): 2027-01-02 — how much of what was said a device gets at first, the newest, and in one answer.
const DEVICE_CHARS = 100_000_000;
const PAGE_CHARS = 4_000_000;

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
const anyForm = (word: string) => {
  const starts = startsOf(word);
  const [first, second] = starts;
  const pruned =
    starts.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    first.toLowerCase().startsWith(second.toLowerCase())
      ? [second]
      : starts;
  return `(${pruned.map(phrase).join(" OR ")})`;
};

/** `text` for FTS5's MATCH, where each word may also be the start of one; undefined when it has no word. */
export function matchOf(text: string): string | undefined {
  const words = wordsOf(text);
  return words.length === 0 ? undefined : words.map(anyForm).join(" AND ");
}

type Hit = { id: number; agent_id: string };
type Together = { own: Array<Hit>; others: Array<Hit> };
type VocabTerm = { term: string; doc: number; order: number };

/** The index of what was said in every agent's conversation. */
export class SaidIndex {
  readonly #sql: Sql;
  #allOwnKnown: boolean | undefined;
  #ownTableReady = false;
  #vocabulary: Map<number, Array<VocabTerm>> | undefined;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS said (
      id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL,
      part INTEGER, text TEXT NOT NULL, UNIQUE (agent_id, entry))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS said_agents (
      agent_id TEXT PRIMARY KEY, count INTEGER NOT NULL, first_entry INTEGER NOT NULL,
      is_own INTEGER) WITHOUT ROWID`);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS said_own (id INTEGER PRIMARY KEY, chars INTEGER NOT NULL) WITHOUT ROWID",
    );
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(said_agents)").toArray();
    if (!columns.some(({ name }) => name === "is_own")) {
      sql.exec("ALTER TABLE said_agents ADD COLUMN is_own INTEGER");
    }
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

  /** Adds messages; those it has already count once. `isOwn` records whether the agent is a root thread. */
  add(agentId: string, messages: ReadonlyArray<Said>, isOwn?: boolean): void {
    const addedRows: Array<readonly [number, number]> = [];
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
        addedRows.push([added.id, text.length]);
        if (entry < minEntry) {
          minEntry = entry;
        }
      }
    }
    if (addedRows.length > 0) {
      const row = this.#sql
        .exec<{ is_own: number | null }>(
          `INSERT INTO said_agents (agent_id, count, first_entry, is_own) VALUES (?, ?, ?, ?)
           ON CONFLICT (agent_id) DO UPDATE SET
             count = count + excluded.count,
             first_entry = MIN(first_entry, excluded.first_entry),
             is_own = COALESCE(excluded.is_own, is_own)
           RETURNING is_own`,
          agentId,
          addedRows.length,
          minEntry,
          isOwn === undefined ? null : isOwn ? 1 : 0,
        )
        .toArray()[0];
      if (row?.is_own === 1) {
        for (const [id, chars] of addedRows) {
          this.#sql.exec("INSERT OR IGNORE INTO said_own (id, chars) VALUES (?, ?)", id, chars);
        }
      } else if (row?.is_own === null) {
        this.#allOwnKnown = false;
      } else if (this.#allOwnKnown === false && isOwn !== undefined) {
        this.#allOwnKnown = undefined;
      }
      this.#vocabulary = undefined;
    } else if (isOwn !== undefined) {
      this.#sql.exec(
        "UPDATE said_agents SET is_own = ? WHERE agent_id = ? AND is_own IS NULL",
        isOwn ? 1 : 0,
        agentId,
      );
      if (isOwn) {
        this.#sql.exec(
          "INSERT OR IGNORE INTO said_own (id, chars) SELECT id, LENGTH(text) FROM said WHERE agent_id = ?",
          agentId,
        );
      }
      if (this.#allOwnKnown === false) {
        this.#allOwnKnown = undefined;
      }
    }
  }

  #ensureOwnTable(): void {
    if (this.#ownTableReady) {
      return;
    }
    const hasOwnRow = this.#sql.exec("SELECT 1 FROM said_own LIMIT 1").toArray().length > 0;
    if (!hasOwnRow) {
      this.#sql.exec(
        `INSERT OR IGNORE INTO said_own (id, chars)
         SELECT said.id, LENGTH(said.text)
         FROM said
         JOIN said_agents sa ON sa.agent_id = said.agent_id
         WHERE sa.is_own = 1`,
      );
    }
    this.#ownTableReady = true;
  }

  /** What was said in the root threads after message `after`, or else the newest that a device keeps, in pages. */
  since(after?: number, most = DEVICE_CHARS, page = PAGE_CHARS): SaidPage {
    this.#ensureOwnTable();
    let from = after ?? 0;
    if (after === undefined) {
      let left = most;
      for (const { id, chars } of this.#sql.exec<{ id: number; chars: number }>(
        "SELECT id, chars FROM said_own ORDER BY id DESC",
      )) {
        left -= chars;
        if (left < 0) {
          from = id;
          break;
        }
      }
    }
    let left = page;
    let toId = from;
    let more = false;
    for (const { id, chars } of this.#sql.exec<{ id: number; chars: number }>(
      "SELECT id, chars FROM said_own WHERE id > ? ORDER BY id",
      from,
    )) {
      if (left <= 0) {
        more = true;
        break;
      }
      left -= chars;
      toId = id;
    }
    if (toId === from) {
      return { said: [], more: false };
    }
    const said: Array<SaidRow> = this.#sql
      .exec<{
        id: number;
        agent_id: string;
        entry: number;
        part: number | null;
        at: number;
        text: string;
      }>(
        `SELECT said.id, said.agent_id, said.entry, said.part, said.at, said.text
         FROM said_own
         JOIN said ON said.id = said_own.id
         WHERE said_own.id > ? AND said_own.id <= ?
         ORDER BY said_own.id`,
        from,
        toId,
      )
      .toArray()
      .map(({ id, agent_id, entry, part, at, text }) => [id, agent_id, entry, part, at, text]);
    return { said, more };
  }

  /** Whether every indexed agent already has its root-thread ownership (`is_own`) recorded. */
  allOwnKnown(): boolean {
    if (this.#allOwnKnown === undefined) {
      this.#allOwnKnown =
        this.#sql.exec("SELECT 1 FROM said_agents WHERE is_own IS NULL LIMIT 1").toArray()
          .length === 0;
    }
    return this.#allOwnKnown;
  }

  /** Records which indexed agents are root threads (`own`). */
  setOwn(own: ReadonlyArray<string>): void {
    if (own.length === 0) {
      this.#sql.exec("UPDATE said_agents SET is_own = 0 WHERE is_own IS NOT 0");
      this.#sql.exec("DELETE FROM said_own");
    } else {
      this.#sql.exec(
        `WITH own_ids(id) AS (SELECT value FROM json_each(?))
         UPDATE said_agents
         SET is_own = CASE WHEN agent_id IN (SELECT id FROM own_ids) THEN 1 ELSE 0 END
         WHERE is_own IS NOT CASE WHEN agent_id IN (SELECT id FROM own_ids) THEN 1 ELSE 0 END`,
        JSON.stringify(own),
      );
      this.#sql.exec("DELETE FROM said_own");
      this.#sql.exec(
        `INSERT INTO said_own (id, chars)
         SELECT said.id, LENGTH(said.text)
         FROM said
         JOIN said_agents sa ON sa.agent_id = said.agent_id
         WHERE sa.is_own = 1`,
      );
    }
    this.#allOwnKnown = true;
    this.#ownTableReady = true;
  }

  /**
   * Finds `text`. The threads in `own` (or stored `is_own` when `own` is omitted) come first, those with all of it in
   * one message before those with its words in several. Then come all others.
   */
  search(text: string, own?: ReadonlyArray<string>, mayCorrect = false): Search {
    // SQLite takes seconds to cut excerpts around a letter that starts words everywhere.
    const words = searchedWords(wordsOf(text));
    const hits = this.#together(words, own);
    if (words.length > 1 && hits.own.length < MOST_FOUND) {
      const known = new Set(hits.own.map(({ agent_id }) => agent_id));
      hits.own.push(...this.#apart(words, own, known, MOST_FOUND - known.size));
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
  #together(words: ReadonlyArray<string>, own: ReadonlyArray<string> | undefined): Together {
    const match = matchOf(words.join(" "));
    if (match === undefined) {
      return { own: [], others: [] };
    }
    const isOwnExpr =
      own === undefined
        ? "COALESCE(sa.is_own, 0)"
        : own.length === 0
          ? "0"
          : "said.agent_id IN (SELECT value FROM json_each(?6))";
    const bindings: Array<string | number> = [
      match,
      MOST_FOUND,
      ASKED_WEIGHT,
      Date.now(),
      HALF_AS_MUCH_MS,
    ];
    if (own !== undefined && own.length > 0) {
      bindings.push(JSON.stringify(own));
    }
    const hits = this.#sql
      .exec<Hit & { is_own: number }>(
        `WITH matched AS (
           SELECT said.agent_id, MAX(said.entry) AS newest, MIN(said.entry) AS oldest,
             COUNT(*) AS times
           FROM said_words JOIN said ON said.id = said_words.rowid
           WHERE said_words MATCH ?1 GROUP BY said.agent_id),
         weighed AS (
           SELECT said.id, said.agent_id, said.at,
             ${isOwnExpr} AS is_own,
             times / sqrt(sa.count) + ?3 * (oldest = sa.first_entry) AS weight
           FROM matched
           JOIN said_agents sa ON sa.agent_id = matched.agent_id
           JOIN said ON said.agent_id = matched.agent_id AND said.entry = matched.newest),
         numbered AS (
           SELECT id, agent_id, is_own, ROW_NUMBER() OVER (PARTITION BY is_own
             ORDER BY weight / (1 + (?4 - at) / ?5) DESC, at DESC) AS place
           FROM weighed)
         SELECT id, agent_id, is_own FROM numbered WHERE place <= ?2 ORDER BY place`,
        ...bindings,
      )
      .toArray();
    return {
      own: hits.filter(({ is_own }) => is_own === 1),
      others: hits.filter(({ is_own }) => is_own === 0),
    };
  }

  /** For each of `own` that has every word, but in no one message, the message that has most of them. */
  #apart(
    words: ReadonlyArray<string>,
    own: ReadonlyArray<string> | undefined,
    exclude: ReadonlySet<string>,
    limit: number,
  ): Array<Hit> {
    if (limit <= 0) {
      return [];
    }
    let agents: Array<string>;
    let startIndex = 0;
    if (own === undefined) {
      const first = words[0];
      if (first === undefined) {
        return [];
      }
      agents = this.#sql
        .exec<{ agent_id: string }>(
          `SELECT DISTINCT said.agent_id
           FROM said_words
           JOIN said ON said.id = said_words.rowid
           JOIN said_agents sa ON sa.agent_id = said.agent_id
           WHERE said_words MATCH ? AND sa.is_own = 1`,
          anyForm(first),
        )
        .toArray()
        .map(({ agent_id }) => agent_id)
        .filter((agentId) => !exclude.has(agentId));
      startIndex = 1;
    } else {
      agents = own.filter((id) => !exclude.has(id));
    }
    for (let index = startIndex; index < words.length; index++) {
      if (agents.length === 0) {
        return [];
      }
      const word = words[index];
      if (word === undefined) {
        continue;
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
    if (agents.length === 0) {
      return [];
    }
    // SQLite guarantees bare columns in a GROUP BY with a single MIN() come from the minimizing row.
    return this.#sql
      .exec<Hit>(
        `SELECT id, agent_id
         FROM (
           SELECT said.id, said.agent_id, MIN(said_words.rank) AS score
           FROM said_words
           JOIN said ON said.id = said_words.rowid
           WHERE said_words MATCH ?1 AND said.agent_id IN (SELECT value FROM json_each(?2))
           GROUP BY said.agent_id
         )
         ORDER BY score
         LIMIT ?3`,
        words.map(anyForm).join(" OR "),
        JSON.stringify(agents),
        limit,
      )
      .toArray();
  }

  #excerpts(words: ReadonlyArray<string>, hits: ReadonlyArray<Hit>): Array<Found> {
    if (hits.length === 0) {
      return [];
    }
    const forms = words.map(formsOf);
    const rows = this.#sql
      .exec<{
        id: number;
        agent_id: string;
        entry: number;
        part: number | null;
        at: number;
        text: string;
      }>(
        `SELECT id, agent_id, entry, part, at, text
         FROM said
         WHERE id IN (SELECT value FROM json_each(?1))`,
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
              row: rowKey(row.entry, row.part),
              at: row.at,
              excerpt: excerptOf(row.text, lettersOf(row.text), forms),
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

  #vocabularyByLength(): Map<number, Array<VocabTerm>> {
    if (this.#vocabulary !== undefined) {
      return this.#vocabulary;
    }
    const byLength = new Map<number, Array<VocabTerm>>();
    const rows = this.#sql.exec<{ term: string; doc: number; len: number }>(
      `SELECT term, doc, LENGTH(term) AS len FROM said_vocabulary
       WHERE LENGTH(term) >= ? AND doc >= ? ORDER BY doc DESC`,
      ONE_WRONG - 1,
      COMMON,
    );
    let order = 0;
    for (const { term, doc, len } of rows) {
      let bucket = byLength.get(len);
      if (bucket === undefined) {
        bucket = [];
        byLength.set(len, bucket);
      }
      bucket.push({ term, doc, order });
      order += 1;
    }
    this.#vocabulary = byLength;
    return byLength;
  }

  #likely(word: string): string | undefined {
    const length = Array.from(word).length;
    if (length < ONE_WRONG || !/^\p{L}+$/u.test(word)) {
      return undefined;
    }
    const maxApart = length < TWO_WRONG ? 1 : 2;
    const byLength = this.#vocabularyByLength();
    const lengths =
      maxApart === 1
        ? [length, length - 1, length + 1]
        : [length, length - 1, length + 1, length - 2, length + 2];
    let bestApart = maxApart + 1;
    let bestDoc = -1;
    let bestOrder = Number.POSITIVE_INFINITY;
    let likely: string | undefined;
    for (const candidateLength of lengths) {
      const lengthDiff = Math.abs(candidateLength - length);
      if (lengthDiff > bestApart) {
        continue;
      }
      const bucket = byLength.get(candidateLength);
      if (bucket === undefined) {
        continue;
      }
      for (const entry of bucket) {
        const beatsCurrent =
          entry.doc > bestDoc || (entry.doc === bestDoc && entry.order < bestOrder);
        if (bestApart <= 1 && !beatsCurrent) {
          break;
        }
        const limit = bestApart <= 1 || !beatsCurrent ? 1 : maxApart;
        if (lengthDiff > limit) {
          break;
        }
        const apart = lettersApart(word, entry.term, limit);
        if (apart <= limit) {
          if (apart < bestApart || (apart === bestApart && beatsCurrent)) {
            likely = entry.term;
            bestApart = apart;
            bestDoc = entry.doc;
            bestOrder = entry.order;
            if (bestApart <= 1) {
              break;
            }
          }
        }
      }
    }
    return likely;
  }
}
