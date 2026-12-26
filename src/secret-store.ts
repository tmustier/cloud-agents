import { changedSecret, parseSecretUse, secretsFor } from "./secrets";
import type { SecretChange, SecretSummary } from "./secrets";

export type StoredSecret = SecretSummary & { value: string };

type SecretRow = {
  repo: string;
  name: string;
  how: string;
  value: string;
  updated_at: number;
};

/** One owner's secrets, kept in `Control`. */
export class SecretStore {
  readonly #sql: Pick<SqlStorage, "exec">;

  constructor(sql: Pick<SqlStorage, "exec">) {
    this.#sql = sql;
    // GitHub's names ignore case. An empty one stands for every project.
    sql.exec(`CREATE TABLE IF NOT EXISTS secrets (
      repo TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, how TEXT NOT NULL, value TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY (repo, name))`);
  }

  all(): Array<StoredSecret> {
    return this.#sql
      .exec<SecretRow>("SELECT * FROM secrets ORDER BY repo, name")
      .toArray()
      .map(({ repo, name, how, value, updated_at }) => ({
        name,
        ...(repo !== "" && { repo }),
        use: parseSecretUse(JSON.parse(how)),
        value,
        updatedAt: updated_at,
      }));
  }

  /** What an agent in `repo` gets. */
  forRepo(repo: string | undefined): Array<StoredSecret> {
    return secretsFor(this.all(), repo);
  }

  /** Throws an Error saying what is missing or wrong. */
  set(change: SecretChange): StoredSecret {
    const { name, repo } = change;
    const existing = this.all().find(
      (one) => one.name === name && one.repo?.toLowerCase() === repo?.toLowerCase(),
    );
    const { use, value } = changedSecret(change, existing);
    const updatedAt = Date.now();
    this.#sql.exec(
      `INSERT INTO secrets (repo, name, how, value, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (repo, name) DO UPDATE SET repo = excluded.repo, how = excluded.how, value = excluded.value,
         updated_at = excluded.updated_at`,
      repo ?? "",
      name,
      JSON.stringify(use),
      value,
      updatedAt,
    );
    return { name, ...(repo !== undefined && { repo }), use, value, updatedAt };
  }

  remove(name: string, repo: string | undefined): boolean {
    return (
      this.#sql.exec("DELETE FROM secrets WHERE repo = ? AND name = ?", repo ?? "", name)
        .rowsWritten > 0
    );
  }
}
