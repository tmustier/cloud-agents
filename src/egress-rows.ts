import type { EgressLogEntry } from "./egress-policy";
import type { Sql } from "./sql";

// agent-default (not a user rule): 2026-12-09 — cap retained egress log entries per owner in Control SQLite.
export const MAX_EGRESS_LOG_ROWS = 2000;
// agent-default (not a user rule): 2026-12-27 — trim to the cap once every this many entries, as each trim reads the cap's rows.
export const EGRESS_TRIM_EVERY = 100;

/** Logs one request from a sandbox, and now and then drops the owner's entries beyond the cap. */
export function writeEgress(sql: Sql, entry: EgressLogEntry): void {
  const [row] = sql
    .exec<{ id: number }>(
      `INSERT INTO egress_logs (
        owner, agent_id, ts, method, scheme, host, path, status, allowed, credential, duration_ms, bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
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
    )
    .toArray();
  if (row === undefined || row.id % EGRESS_TRIM_EVERY !== 0) {
    return;
  }
  sql.exec(
    `DELETE FROM egress_logs WHERE owner = ? AND id <= (
      SELECT id FROM egress_logs WHERE owner = ? ORDER BY id DESC LIMIT 1 OFFSET ?
    )`,
    entry.owner,
    entry.owner,
    MAX_EGRESS_LOG_ROWS,
  );
}
