import { changedSecret, parseSecretUse, typedSecrets } from "./secrets";
import type { SecretChange, SecretSummary } from "./secrets";
import { toType } from "./typed-secrets";
import type { CardPart, ToType, TypedSecret } from "./typed-secrets";

export type StoredSecret = SecretSummary & { value: string };

type SummaryRow = { repo: string; name: string; how: string; updated_at: number };
type SecretRow = SummaryRow & { value: string };

function summaryOf({ repo, name, how, updated_at }: SummaryRow): SecretSummary {
  return {
    name,
    ...(repo !== "" && { repo }),
    use: parseSecretUse(JSON.parse(how)),
    updatedAt: updated_at,
  };
}

/** Of two rows with one name, the project's comes last and stays. */
function byName<Row extends SummaryRow>(rows: ReadonlyArray<Row>): Array<Row> {
  return [...new Map(rows.map((row) => [row.name, row])).values()];
}

// agent-default (not a user rule): 2026-12-27 — how long an approved typing may take to start in the sandbox.
const TICKET_MS = 2 * 60_000;

/** One owner's secrets, kept in `Control` beside its `agents` table. */
export class SecretStore {
  readonly #sql: Pick<SqlStorage, "exec">;

  constructor(sql: Pick<SqlStorage, "exec">) {
    this.#sql = sql;
    // GitHub's names ignore case. An empty one stands for every agent.
    sql.exec(`CREATE TABLE IF NOT EXISTS secrets (
      repo TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, how TEXT NOT NULL, value TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY (repo, name))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS typed_tickets (
      ticket TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, part TEXT, until INTEGER NOT NULL)`);
  }

  all(): Array<SecretSummary> {
    return this.#sql
      .exec<SummaryRow>("SELECT repo, name, how, updated_at FROM secrets ORDER BY repo, name")
      .toArray()
      .map(summaryOf);
  }

  /** What an agent in `repo` gets: a project's own secret replaces the one for every agent with the same name. */
  forRepo(repo: string | undefined): Array<SecretSummary> {
    const rows = this.#sql
      .exec<SummaryRow>(
        "SELECT repo, name, how, updated_at FROM secrets WHERE repo IN ('', ?) ORDER BY name, repo",
        repo ?? "",
      )
      .toArray();
    return byName(rows).map(summaryOf);
  }

  /** Nothing for an agent that is not one of this owner's. */
  forAgent(agentId: string): Array<SecretSummary> {
    const agent = this.#agent(agentId);
    return agent === undefined ? [] : this.forRepo(agent.repo ?? undefined);
  }

  /** The same with their values. */
  valuesForAgent(agentId: string): Array<StoredSecret> {
    const agent = this.#agent(agentId);
    if (agent === undefined) {
      return [];
    }
    const rows = this.#sql
      .exec<SecretRow>(
        "SELECT * FROM secrets WHERE repo IN ('', ?) ORDER BY name, repo",
        agent.repo ?? "",
      )
      .toArray();
    return byName(rows).map((row) => ({ ...summaryOf(row), value: row.value }));
  }

  /** The agent's secrets that are typed into pages, with their values. */
  typedForAgent(agentId: string): Array<TypedSecret> {
    return typedSecrets(this.valuesForAgent(agentId));
  }

  /**
   * A ticket the agent's sandbox trades once, soon, for the typed secret `name`, or for one `part` of that card. The
   * value itself never passes through the `Agent`. Throws an Error when the agent has no such secret or part.
   */
  typedTicket(agentId: string, name: string, part: CardPart | undefined, now: number): string {
    this.#sql.exec("DELETE FROM typed_tickets WHERE until <= ?", now);
    const secret = this.typedForAgent(agentId).find((one) => one.name === name);
    if (secret === undefined) {
      throw new Error(`no secret ${name} is typed into pages`);
    }
    toType(secret, part);
    const ticket = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO typed_tickets (ticket, agent_id, name, part, until) VALUES (?, ?, ?, ?, ?)",
      ticket,
      agentId,
      name,
      part ?? null,
      now + TICKET_MS,
    );
    return ticket;
  }

  /** What a ticket was for, the first time it is asked for in time by the agent it was given to. */
  redeemTyped(agentId: string, ticket: string, now: number): ToType | undefined {
    const [row] = this.#sql
      .exec<{ name: string; part: CardPart | null }>(
        "DELETE FROM typed_tickets WHERE ticket = ? AND agent_id = ? AND until > ? RETURNING name, part",
        ticket,
        agentId,
        now,
      )
      .toArray();
    const secret = this.typedForAgent(agentId).find((one) => one.name === row?.name);
    return row === undefined || secret === undefined
      ? undefined
      : toType(secret, row.part ?? undefined);
  }

  /** Throws an Error saying what is missing or wrong. */
  set(change: SecretChange): SecretSummary {
    const { name } = change;
    const repo = change.repo ?? "";
    const [row] = this.#sql
      .exec<SecretRow>("SELECT * FROM secrets WHERE repo = ? AND name = ?", repo, name)
      .toArray();
    if (change.createOnly && row !== undefined) {
      throw new Error(`${name} already exists here. Use “Replace the value” to change it.`);
    }
    const { use, value } = changedSecret(
      change,
      row === undefined ? undefined : { use: summaryOf(row).use, value: row.value },
    );
    const how = JSON.stringify(use);
    const updated_at = Date.now();
    this.#sql.exec(
      `INSERT INTO secrets (repo, name, how, value, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (repo, name) DO UPDATE SET repo = excluded.repo, how = excluded.how, value = excluded.value,
         updated_at = excluded.updated_at`,
      repo,
      name,
      how,
      value,
      updated_at,
    );
    return summaryOf({ repo, name, how, updated_at });
  }

  remove(name: string, repo: string | undefined): boolean {
    return (
      this.#sql.exec("DELETE FROM secrets WHERE repo = ? AND name = ?", repo ?? "", name)
        .rowsWritten > 0
    );
  }

  /** An agent whose repository could not be cloned does not work in it. */
  #agent(id: string): { repo: string | null } | undefined {
    return this.#sql
      .exec<{ repo: string | null }>(
        "SELECT CASE WHEN checkout_failed = 1 THEN NULL ELSE repo END AS repo FROM agents WHERE id = ?",
        id,
      )
      .toArray()[0];
  }
}
