/** A machine as it was right after a repository's setup, before any agent worked on it. */
export type ProjectSnapshot = {
  repo: string;
  branch: string;
  /** The sandbox image it was made from, the only one it can start with. */
  image: string;
  /** What was set up. */
  commit: string;
  snapshotId: string;
  /** When its first setup ran on a clean machine; later ones on top of that keep it. */
  begunAt: number;
  savedAt: number;
};

// agent-default (not a user rule): 2026-12-26 — as in Amp: after this long a repository is set up on a clean machine.
const MAX_AGE_MS = 72 * 60 * 60_000;

const isFresh = ({ begunAt }: ProjectSnapshot) => Date.now() - begunAt < MAX_AGE_MS;

/** One snapshot for each branch of a repository agents were started on. */
export class ProjectSnapshots {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
    this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS project_snapshots (
         repo TEXT NOT NULL, branch TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY (repo, branch))`,
    );
  }

  list(): Array<ProjectSnapshot> {
    return this.#read("ORDER BY repo, branch");
  }

  find(repo: string, branch: string, image: string): ProjectSnapshot | undefined {
    const [kept] = this.#read("WHERE repo = ? AND branch = ?", repo, branch);
    return kept?.image === image ? kept : undefined;
  }

  keep(snapshot: ProjectSnapshot): void {
    for (const { repo, branch } of this.#rows("").filter((one) => !isFresh(one))) {
      this.#sql.exec("DELETE FROM project_snapshots WHERE repo = ? AND branch = ?", repo, branch);
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO project_snapshots (repo, branch, snapshot) VALUES (?, ?, ?)",
      snapshot.repo,
      snapshot.branch,
      JSON.stringify(snapshot),
    );
  }

  #read(which: string, ...values: Array<string>): Array<ProjectSnapshot> {
    return this.#rows(which, ...values).filter(isFresh);
  }

  #rows(which: string, ...values: Array<string>): Array<ProjectSnapshot> {
    return this.#sql
      .exec<{ snapshot: string }>(`SELECT snapshot FROM project_snapshots ${which}`, ...values)
      .toArray()
      .map(({ snapshot }): ProjectSnapshot => {
        // oxlint-disable-next-line typescript/no-unsafe-return -- Written by `keep` alone.
        return JSON.parse(snapshot);
      });
  }

  /** Has the repository, or every one, set up on a clean machine next time; how many snapshots that forgets. */
  forget(repo?: string): number {
    return this.#sql.exec(
      "DELETE FROM project_snapshots WHERE ? = '' OR repo = ? COLLATE NOCASE",
      repo ?? "",
      repo ?? "",
    ).rowsWritten;
  }
}
