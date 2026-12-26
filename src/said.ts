import { withoutEnvelope, writtenBy } from "../clients/pi-roam/chat-model.ts";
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

/** `GET /search?q=`: the newest message of each agent that has every word, newest first. */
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
// agent-default (not a user rule): 2026-12-26 — agents one search answers with.
const MOST_FOUND = 30;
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

/** `text` for FTS5's MATCH, where each word may also be the start of one; undefined when it has no word. */
export function matchOf(text: string): string | undefined {
  const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return words.length === 0
    ? undefined
    : words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(" ");
}

/** The index of what was said in every agent's conversation. */
export class SaidIndex {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS said (
      id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL,
      part INTEGER, text TEXT NOT NULL, UNIQUE (agent_id, entry))`);
    sql.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS said_words USING fts5(text, content='said', content_rowid='id')",
    );
  }

  /** Adds messages; those it has already count once. */
  add(agentId: string, messages: ReadonlyArray<Said>): void {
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
      }
    }
  }

  search(text: string): Array<Found> {
    const match = matchOf(text);
    if (match === undefined) {
      return [];
    }
    return this.#sql
      .exec<{ agent_id: string; entry: number; part: number | null; at: number; excerpt: string }>(
        `WITH newest AS (
           SELECT said.id, MAX(said.entry) FROM said_words JOIN said ON said.id = said_words.rowid
           WHERE said_words MATCH ?1 GROUP BY said.agent_id ORDER BY MAX(said.at) DESC LIMIT ?2)
         SELECT said.agent_id, said.entry, said.part, said.at,
           snippet(said_words, 0, ?3, ?3, '…', ?4) AS excerpt
         FROM said_words JOIN said ON said.id = said_words.rowid
         WHERE said_words MATCH ?1 AND said_words.rowid IN (SELECT id FROM newest)
         ORDER BY said.at DESC`,
        match,
        MOST_FOUND,
        CUT,
        EXCERPT_WORDS,
      )
      .toArray()
      .map((row) => ({
        agentId: row.agent_id,
        row: row.part === null ? `${row.entry}` : `${row.entry}-${row.part}`,
        at: row.at,
        excerpt: row.excerpt.split(CUT),
      }));
  }
}
