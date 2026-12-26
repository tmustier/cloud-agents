import { changedSecret, parseSecretUse } from "./secrets";
import type { SecretChange, SecretSummary } from "./secrets";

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

/** One owner's secrets, kept in `Control` beside its `agents` table. */
export class SecretStore {
  readonly #sql: Pick<SqlStorage, "exec">;

  constructor(sql: Pick<SqlStorage, "exec">) {
    this.#sql = sql;
    // GitHub's names ignore case. An empty one stands for every agent.
    sql.exec(`CREATE TABLE IF NOT EXISTS secrets (
      repo TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, how TEXT NOT NULL, value TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY (repo, name))`);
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

  /** Throws an Error saying what is missing or wrong. */
  set(change: SecretChange): SecretSummary {
    const { name } = change;
    const repo = change.repo ?? "";
    const [row] = this.#sql
      .exec<SecretRow>("SELECT * FROM secrets WHERE repo = ? AND name = ?", repo, name)
      .toArray();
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
