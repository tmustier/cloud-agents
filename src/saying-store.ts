import { normalizeKeptSaying } from "./say.ts";
import type { KeptSaying, StoredSentPart } from "./say.ts";
import type { Sql } from "./sql.ts";

// agent-default (not a user rule): 2026-12-29 — for how long what was said can be sent again or elsewhere.
const KEPT_MS = 24 * 3_600_000;

/** What one owner said without choosing where it goes, kept in `Control` for a day. */
export class SayingStore {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS sayings (key TEXT PRIMARY KEY, saying TEXT NOT NULL, created_at INTEGER NOT NULL)",
    );
  }

  get(key: string): KeptSaying | undefined {
    const [row] = this.#sql
      .exec<{ saying: string }>("SELECT saying FROM sayings WHERE key = ?", key)
      .toArray();
    if (row === undefined) {
      return undefined;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `keep` and `change` write it.
    const parsed = JSON.parse(row.saying) as Omit<KeptSaying, "sent"> & {
      sent: Array<StoredSentPart>;
    };
    return normalizeKeptSaying(parsed);
  }

  /** Keeps `saying` unless there is one under its key, and gives the one there is. */
  keep(saying: KeptSaying, now: number): KeptSaying {
    this.#sql.exec("DELETE FROM sayings WHERE created_at < ?", now - KEPT_MS);
    this.#sql.exec(
      "INSERT OR IGNORE INTO sayings (key, saying, created_at) VALUES (?, ?, ?)",
      saying.said.key,
      JSON.stringify(saying),
      now,
    );
    return this.get(saying.said.key) ?? saying;
  }

  change(saying: KeptSaying): void {
    this.#sql.exec(
      "UPDATE sayings SET saying = ? WHERE key = ?",
      JSON.stringify(saying),
      saying.said.key,
    );
  }
}
