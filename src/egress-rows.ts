import type { EgressLogEntry } from "./egress-policy";
import type { Sql } from "./sql";

// agent-default (not a user rule): 2026-12-09 — the fewest newest egress log entries an owner's Control keeps; it
// holds up to twice as many.
export const MAX_EGRESS_LOG_ROWS = 2000;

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

/**
 * A log of each owner's newest requests, kept in two tables: entries go into `egress_logs` until it holds
 * MAX_EGRESS_LOG_ROWS, and then the older table is dropped whole and this one takes its place. Cloudflare bills dropping
 * a table as one row written, where deleting the entries one by one costs one each. Each Control holds one owner's log.
 */
export class EgressLog {
  readonly #sql: Sql;
  #held: number;
  #next: number;

  constructor(sql: Sql) {
    this.#sql = sql;
    prepareEgressLog(sql);
    sql.exec(`CREATE TABLE IF NOT EXISTS egress_logs_older (id INTEGER PRIMARY KEY, ${COLUMNS})`);
    const [now] = sql
      .exec<{ held: number; last: number | null; older: number | null }>(
        `SELECT COUNT(*) AS held, MAX(id) AS last, (SELECT MAX(id) FROM egress_logs_older) AS older
         FROM egress_logs`,
      )
      .toArray();
    this.#held = now?.held ?? 0;
    this.#next = Math.max(now?.last ?? 0, now?.older ?? 0) + 1;
  }

  write(entry: EgressLogEntry): void {
    if (this.#held >= MAX_EGRESS_LOG_ROWS) {
      this.#sql.exec("DROP TABLE egress_logs_older");
      this.#sql.exec("ALTER TABLE egress_logs RENAME TO egress_logs_older");
      this.#sql.exec(`CREATE TABLE egress_logs (id INTEGER PRIMARY KEY, ${COLUMNS})`);
      this.#held = 0;
    }
    this.#sql.exec(
      `INSERT INTO egress_logs (id, ${NAMES}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.#next,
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
    this.#next += 1;
    this.#held += 1;
  }

  /** The newest `limit` entries of `owner`, or of one of its agents, newest first. */
  list<Row extends Record<string, SqlStorageValue>>(
    owner: string,
    agentId: string | undefined,
    limit: number,
  ): Array<Row> {
    const which = agentId === undefined ? "owner = ?" : "owner = ? AND agent_id = ?";
    const bindings = agentId === undefined ? [owner] : [owner, agentId];
    return this.#sql
      .exec<Row>(
        `SELECT * FROM (
           SELECT id, ${NAMES} FROM egress_logs WHERE ${which}
           UNION ALL SELECT id, ${NAMES} FROM egress_logs_older WHERE ${which}
         ) ORDER BY id DESC LIMIT ?`,
        ...bindings,
        ...bindings,
        limit,
      )
      .toArray();
  }
}
