import type { EgressLogEntry } from "./egress-policy";
import type { Sql } from "./sql";

// agent-default (not a user rule): 2026-12-09 — cap retained egress log entries per owner in Control SQLite.
export const MAX_EGRESS_LOG_ROWS = 2000;
// agent-default (not a user rule): 2026-12-27 — trim to the cap once every this many extra entries.
export const EGRESS_TRIM_EVERY = 100;

const COLUMNS = `owner TEXT NOT NULL, agent_id TEXT NOT NULL, ts INTEGER NOT NULL,
  method TEXT NOT NULL, scheme TEXT NOT NULL, host TEXT NOT NULL, path TEXT NOT NULL,
  status INTEGER NOT NULL, allowed INTEGER NOT NULL, credential TEXT, duration_ms INTEGER NOT NULL, bytes INTEGER`;
const NAMES =
  "owner, agent_id, ts, method, scheme, host, path, status, allowed, credential, duration_ms, bytes";

/**
 * Makes the egress log, and gives an older one its present shape. Cloudflare bills every row a statement writes,
 * an index's entry and AUTOINCREMENT's counter in sqlite_sequence among them, which made each request cost three
 * rows where one does: the log is only read newest first by id.
 */
function prepareEgressLog(sql: Sql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS egress_logs (id INTEGER PRIMARY KEY, ${COLUMNS})`);
  sql.exec("DROP INDEX IF EXISTS idx_egress_owner_agent_ts");
  const [table] = sql
    .exec<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'egress_logs'",
    )
    .toArray();
  if (table === undefined || !table.sql.includes("AUTOINCREMENT")) {
    return;
  }
  const columns = sql
    .exec<{ name: string }>("PRAGMA table_info(egress_logs)")
    .toArray()
    .map(({ name }) => name);
  if (!columns.includes("bytes")) {
    sql.exec("ALTER TABLE egress_logs ADD COLUMN bytes INTEGER");
  }
  sql.exec("DROP TABLE IF EXISTS egress_logs_reshaped");
  sql.exec(`CREATE TABLE egress_logs_reshaped (id INTEGER PRIMARY KEY, ${COLUMNS})`);
  sql.exec(`INSERT INTO egress_logs_reshaped (id, ${NAMES}) SELECT id, ${NAMES} FROM egress_logs`);
  sql.exec("DROP TABLE egress_logs");
  sql.exec("ALTER TABLE egress_logs_reshaped RENAME TO egress_logs");
}

/** An owner's count is read once on first use; each trim then reads the excess, not all the rows retained. */
export class EgressLog {
  readonly #sql: Sql;
  readonly #kept = new Map<string, number>();

  constructor(sql: Sql) {
    this.#sql = sql;
    prepareEgressLog(sql);
  }

  write(entry: EgressLogEntry): void {
    this.#sql.exec(
      `INSERT INTO egress_logs (${NAMES}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.owner,
      entry.agentId,
      entry.ts,
      entry.method,
      entry.scheme,
      entry.host,
      entry.path,
      entry.status,
      entry.allowed ? 1 : 0,
      entry.credential ?? null,
      entry.durationMs,
      entry.bytes ?? null,
    );
    const { owner } = entry;
    const previous = this.#kept.get(owner);
    const count =
      previous === undefined
        ? this.#sql
            .exec<{ n: number }>("SELECT COUNT(*) AS n FROM egress_logs WHERE owner = ?", owner)
            .toArray()[0]?.n
        : previous + 1;
    if (count === undefined) {
      throw new Error("Could not count the egress log");
    }
    const excess = count - MAX_EGRESS_LOG_ROWS;
    if (excess < EGRESS_TRIM_EVERY) {
      this.#kept.set(owner, count);
      return;
    }
    this.#kept.delete(owner);
    this.#sql.exec(
      `DELETE FROM egress_logs WHERE owner = ? AND id <= (
      SELECT id FROM egress_logs WHERE owner = ? ORDER BY id LIMIT 1 OFFSET ?
    )`,
      owner,
      owner,
      excess - 1,
    );
    this.#kept.set(owner, MAX_EGRESS_LOG_ROWS);
  }
}
