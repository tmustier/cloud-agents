import { LifecycleCapability } from "agents/lifecycle";
import type { LifecycleJobOutcome } from "agents/lifecycle";
import type { Given } from "./fill-ask.ts";
import type { Sql } from "./sql";
import type { ToType, TypedSecret } from "./typed-secrets";

const FORGET = "forget-given-once";
// agent-default (not a user rule): 2026-12-30 — long enough for an agent to open the page again, whose machine had stopped.
export const ONCE_MS = 15 * 60_000;

type Row = { name: string; site: string; value: string; is_used: number };

/**
 * What owners entered for one use on one site. A used one stays until its time is up, to be struck out of what the
 * agent's tools print.
 */
export class GivenOnce extends LifecycleCapability {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    super(FORGET);
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS given_once (
      agent_id TEXT NOT NULL, name TEXT NOT NULL, site TEXT NOT NULL, value TEXT NOT NULL,
      until INTEGER NOT NULL, ticket TEXT, is_used INTEGER NOT NULL DEFAULT 0)`);
  }

  override async onStart(): Promise<void> {
    await this.#arm();
  }

  async give(agentId: string, { site, values }: Given, now = Date.now()): Promise<void> {
    for (const { name, value } of values) {
      this.#sql.exec(
        "UPDATE given_once SET is_used = 1, ticket = NULL WHERE agent_id = ? AND name = ?",
        agentId,
        name,
      );
      this.#sql.exec(
        "INSERT INTO given_once (agent_id, name, site, value, until) VALUES (?, ?, ?, ?, ?)",
        agentId,
        name,
        site,
        value,
        now + ONCE_MS,
      );
    }
    await this.#arm();
  }

  /** Why `name` can't be typed on `site`; undefined when it can. */
  problem(agentId: string, name: string, site: string, now = Date.now()): string | undefined {
    const rows = this.#of(agentId, now).filter((row) => row.is_used === 0);
    const row = rows.find((one) => one.name === name);
    if (row === undefined) {
      return `${name} was typed already, or its 15 minutes are over. Ask for it again with ask_owner's fill.${rows.length === 0 ? "" : ` There still is ${rows.map((one) => one.name).join(", ")}.`}`;
    }
    return site === row.site || site.endsWith(`.${row.site}`)
      ? undefined
      : `Your owner gave ${name} for ${row.site}, so it isn't typed on ${site}.`;
  }

  /** What the agent's sandbox trades for the value, once. */
  ticket(
    agentId: string,
    name: string,
    site: string,
    now = Date.now(),
  ): { ticket: string } | { error: string } {
    const error = this.problem(agentId, name, site, now);
    if (error !== undefined) {
      return { error };
    }
    const ticket = crypto.randomUUID();
    this.#sql.exec(
      "UPDATE given_once SET ticket = ? WHERE agent_id = ? AND name = ? AND is_used = 0",
      ticket,
      agentId,
      name,
    );
    return { ticket };
  }

  redeem(agentId: string, ticket: string, now = Date.now()): ToType | undefined {
    const [row] = this.#sql
      .exec<{ value: string }>(
        "UPDATE given_once SET is_used = 1, ticket = NULL WHERE ticket = ? AND agent_id = ? AND until > ? RETURNING value",
        ticket,
        agentId,
        now,
      )
      .toArray();
    return row && { text: row.value };
  }

  /** The same with the values, for what is struck out. */
  typedFor(agentId: string, now = Date.now()): Array<TypedSecret> {
    return this.#of(agentId, now).map(({ name, value }) => ({ name, form: "text", value }));
  }

  forget(now = Date.now()): void {
    this.#sql.exec("DELETE FROM given_once WHERE until <= ?", now);
  }

  async onJob(): Promise<LifecycleJobOutcome> {
    this.forget();
    const next = this.#next();
    return next === undefined ? undefined : { rescheduleAt: next };
  }

  #of(agentId: string, now: number): Array<Row> {
    return this.#sql
      .exec<Row>(
        "SELECT name, site, value, is_used FROM given_once WHERE agent_id = ? AND until > ?",
        agentId,
        now,
      )
      .toArray();
  }

  #next(): number | undefined {
    const [row] = this.#sql
      .exec<{ next: number | null }>("SELECT MIN(until) AS next FROM given_once")
      .toArray();
    return row?.next ?? undefined;
  }

  async #arm(): Promise<void> {
    const next = this.#next();
    if (next !== undefined && this.lifecycle.jobs.get(FORGET) === undefined) {
      await this.lifecycle.jobs.push({ id: FORGET, fn: FORGET, time: next, singleflight: true });
    }
  }
}
