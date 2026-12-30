import { isJsonObject } from "./parse";
import { isPurpose } from "./keep-secret";
import type { KeepIn } from "./keep-secret";
import { parseSecretUse } from "./secrets";
import type { Sql } from "./sql";

// agent-default (not a user rule): 2026-12-30 — how long taking a secret off a page may take, waiting for it included.
const TICKET_MS = 2 * 60_000;

function parseKeepIn(stored: string): KeepIn | undefined {
  const value: unknown = JSON.parse(stored);
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { kind, name, connector, purpose, use } = value;
  if (kind === "secret" && typeof name === "string") {
    return { kind, name, ...(use !== undefined && { use: parseSecretUse(use) }) };
  }
  return kind === "app" && typeof connector === "string" && isPurpose(purpose)
    ? { kind, connector, purpose }
    : undefined;
}

/** Where each secret goes that an agent has the platform take off a page, and which ones each agent had it take. */
export class KeepTickets {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS keep_tickets (
      ticket TEXT PRIMARY KEY, agent_id TEXT NOT NULL, goes TEXT NOT NULL, until INTEGER NOT NULL,
      approved INTEGER NOT NULL DEFAULT 0)`);
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(keep_tickets)").toArray();
    if (!columns.some(({ name }) => name === "approved")) {
      sql.exec("ALTER TABLE keep_tickets ADD COLUMN approved INTEGER NOT NULL DEFAULT 0");
    }
    sql.exec(`CREATE TABLE IF NOT EXISTS kept_by (
      agent_id TEXT NOT NULL, goes TEXT NOT NULL, PRIMARY KEY (agent_id, goes))`);
  }

  /** What the agent's sandbox hands in the value with, once. */
  issue(agentId: string, to: KeepIn, now: number, approved = false): string {
    this.#sql.exec("DELETE FROM keep_tickets WHERE until <= ?", now);
    const ticket = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO keep_tickets (ticket, agent_id, goes, until, approved) VALUES (?, ?, ?, ?, ?)",
      ticket,
      agentId,
      JSON.stringify(to),
      now + TICKET_MS,
      approved ? 1 : 0,
    );
    return ticket;
  }

  redeem(
    agentId: string,
    ticket: string,
    now: number,
  ): { to: KeepIn; approved: boolean } | undefined {
    const [row] = this.#sql
      .exec<{ goes: string; approved: number }>(
        "DELETE FROM keep_tickets WHERE ticket = ? AND agent_id = ? AND until > ? RETURNING goes, approved",
        ticket,
        agentId,
        now,
      )
      .toArray();
    if (row === undefined) {
      return undefined;
    }
    const to = parseKeepIn(row.goes);
    return to === undefined ? undefined : { to, approved: row.approved === 1 };
  }

  note(agentId: string, to: KeepIn): void {
    const place: KeepIn = to.kind === "secret" ? { kind: to.kind, name: to.name } : to;
    this.#sql.exec(
      "INSERT OR IGNORE INTO kept_by (agent_id, goes) VALUES (?, ?)",
      agentId,
      JSON.stringify(place),
    );
  }

  /** What `agentId` had taken, whose values are struck out of what its tools print. */
  keptBy(agentId: string): Array<KeepIn> {
    return this.#sql
      .exec<{ goes: string }>("SELECT goes FROM kept_by WHERE agent_id = ?", agentId)
      .toArray()
      .flatMap(({ goes }) => parseKeepIn(goes) ?? []);
  }
}
