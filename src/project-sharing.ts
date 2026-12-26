import { parseSharing } from "./sharing.ts";
import type { ProjectSharing, Sharing } from "./sharing.ts";
import type { Sql } from "./sql.ts";

/** How one member shares the agents of single repositories, kept in their `Control` beside its `agents` table. */
export class ProjectSharings {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    // GitHub's names ignore case.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS project_sharing (repo TEXT PRIMARY KEY COLLATE NOCASE, sharing TEXT NOT NULL)",
    );
  }

  all(): Array<ProjectSharing> {
    return this.#sql
      .exec<{ repo: string; sharing: string }>(
        "SELECT repo, sharing FROM project_sharing ORDER BY repo",
      )
      .toArray()
      .flatMap(({ repo, sharing }) => {
        const parsed = parseSharing(sharing);
        return parsed === undefined ? [] : [{ repo, sharing: parsed }];
      });
  }

  /** How a new agent in `repo` is shared; undefined when it follows the workspace. */
  of(repo: string): Sharing | undefined {
    return this.all().find((one) => one.repo.toLowerCase() === repo.toLowerCase())?.sharing;
  }

  /** Without `sharing` the repository follows the workspace again. */
  set(repo: string, sharing: Sharing | undefined): void {
    if (sharing === undefined) {
      this.#sql.exec("DELETE FROM project_sharing WHERE repo = ?", repo);
      return;
    }
    this.#sql.exec(
      `INSERT INTO project_sharing (repo, sharing) VALUES (?, ?)
       ON CONFLICT (repo) DO UPDATE SET sharing = excluded.sharing`,
      repo,
      sharing,
    );
  }

  /** The agents of `owner` that started in `repo`. */
  startedIn(owner: string, repo: string): Array<string> {
    return this.#sql
      .exec<{ id: string }>(
        "SELECT id FROM agents WHERE owner = ? AND repo = ? COLLATE NOCASE",
        owner,
        repo,
      )
      .toArray()
      .map(({ id }) => id);
  }
}
