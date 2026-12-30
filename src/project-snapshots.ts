import type { Sql } from "./sql";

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

export type ProjectSetups = { generation: number; snapshot?: ProjectSnapshot };

// agent-default (not a user rule): 2026-12-26 — as in Amp: after this long a repository is set up on a clean machine.
const MAX_AGE_MS = 72 * 60 * 60_000;

const isFresh = ({ begunAt }: ProjectSnapshot) => Date.now() - begunAt < MAX_AGE_MS;

/** One snapshot for each branch of a repository agents were started on. */
export class ProjectSnapshots {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS project_snapshots (
         repo TEXT NOT NULL, branch TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY (repo, branch))`,
    );
    // Counts how often each repository's setups were forgotten; '' is for all of them.
    this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS project_setup_resets (
         repo TEXT PRIMARY KEY COLLATE NOCASE, count INTEGER NOT NULL)`,
    );
  }

  list(): Array<ProjectSnapshot> {
    return this.#read("ORDER BY repo, branch");
  }

  /** Ask before a machine is prepared: `keep` wants to know which generation it is of. */
  find(repo: string, branch: string, image: string): ProjectSetups {
    const [snapshot] = this.#read("WHERE repo = ? AND branch = ?", repo, branch);
    const generation = this.#generation(repo);
    return snapshot?.image === image ? { generation, snapshot } : { generation };
  }

  /** False, and nothing kept, when the repository's setups were forgotten since `generation`. */
  keep(snapshot: ProjectSnapshot, generation: number): boolean {
    if (this.#generation(snapshot.repo) !== generation) {
      return false;
    }
    for (const stale of this.#rows("").filter((one) => !isFresh(one))) {
      this.drop(stale);
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO project_snapshots (repo, branch, snapshot) VALUES (?, ?, ?)",
      snapshot.repo,
      snapshot.branch,
      JSON.stringify(snapshot),
    );
    return true;
  }

  /** Lets go of one that can't be used, unless another took its place. */
  drop({ repo, branch, snapshotId }: ProjectSnapshot): void {
    const [kept] = this.#rows("WHERE repo = ? AND branch = ?", repo, branch);
    if (kept?.snapshotId === snapshotId) {
      this.#sql.exec("DELETE FROM project_snapshots WHERE repo = ? AND branch = ?", repo, branch);
    }
  }

  #generation(repo: string): number {
    return this.#sql
      .exec<{ count: number }>("SELECT count FROM project_setup_resets WHERE repo IN ('', ?)", repo)
      .toArray()
      .reduce((sum, { count }) => sum + count, 0);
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

  /** Has the repository, or every one, set up on a clean machine next time, whatever is being set up now; how many snapshots that forgets. */
  forget(repo?: string): number {
    this.#sql.exec(
      `INSERT INTO project_setup_resets (repo, count) VALUES (?, 1)
       ON CONFLICT (repo) DO UPDATE SET count = count + 1`,
      repo ?? "",
    );
    return this.#sql.exec(
      "DELETE FROM project_snapshots WHERE ? = '' OR repo = ? COLLATE NOCASE",
      repo ?? "",
      repo ?? "",
    ).rowsWritten;
  }
}
