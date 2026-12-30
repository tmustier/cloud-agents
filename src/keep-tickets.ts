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
      ticket TEXT PRIMARY KEY, agent_id TEXT NOT NULL, goes TEXT NOT NULL, until INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS kept_by (
      agent_id TEXT NOT NULL, goes TEXT NOT NULL, PRIMARY KEY (agent_id, goes))`);
  }

  /** What the agent's sandbox hands in the value with, once. */
  issue(agentId: string, to: KeepIn, now: number): string {
    this.#sql.exec("DELETE FROM keep_tickets WHERE until <= ?", now);
    const ticket = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO keep_tickets (ticket, agent_id, goes, until) VALUES (?, ?, ?, ?)",
      ticket,
      agentId,
      JSON.stringify(to),
      now + TICKET_MS,
    );
    return ticket;
  }

  redeem(agentId: string, ticket: string, now: number): KeepIn | undefined {
    const [row] = this.#sql
      .exec<{ goes: string }>(
        "DELETE FROM keep_tickets WHERE ticket = ? AND agent_id = ? AND until > ? RETURNING goes",
        ticket,
        agentId,
        now,
      )
      .toArray();
    return row === undefined ? undefined : parseKeepIn(row.goes);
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
