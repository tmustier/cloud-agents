import type { ProjectImage } from "./project-image";
import type { SandboxProvider } from "./sandbox-provider";
import type { Sql } from "./sql";

/** A project image, and what it is the workspace of. */
export type KeptProjectImage = ProjectImage & {
  repo: string;
  branch: string;
  /** Machines of another may have other versions of what setup uses. */
  provider: SandboxProvider;
  /** When the first setup in it ran on a clean checkout; later ones on top of that keep it. */
  begunAt: number;
  savedAt: number;
};

export type ProjectImages = { generation: number; image?: KeptProjectImage };

// agent-default (not a user rule): 2026-12-26 — as in Amp: after this long a repository is set up from scratch.
const MAX_AGE_MS = 72 * 60 * 60_000;

/** The images of repositories agents were started on, and which agents need which. */
export class ProjectImageStore {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    for (const table of [
      "DROP TABLE IF EXISTS project_snapshots",
      `CREATE TABLE IF NOT EXISTS project_images (
         id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, provider TEXT NOT NULL, begun_at INTEGER NOT NULL,
         saved_at INTEGER NOT NULL, is_forgotten INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS project_image_uses (
         image_id TEXT NOT NULL, agent_id TEXT NOT NULL, used_at INTEGER NOT NULL, PRIMARY KEY (agent_id, image_id))`,
      // Counts how often each repository's setups were forgotten; '' is for all of them.
      `CREATE TABLE IF NOT EXISTS project_setup_resets (
         repo TEXT PRIMARY KEY COLLATE NOCASE, count INTEGER NOT NULL)`,
    ]) {
      this.#sql.exec(table);
    }
  }

  /** Those that new agents start from: the latest of each branch on each provider. */
  list(): Array<KeptProjectImage> {
    return this.#sql
      .exec<{ image: string }>(
        `SELECT image FROM project_images AS one WHERE begun_at > ? AND is_forgotten = 0 AND NOT EXISTS (
           SELECT 1 FROM project_images AS later WHERE later.repo = one.repo AND later.branch = one.branch
             AND later.provider = one.provider AND later.is_forgotten = 0 AND later.rowid > one.rowid)
         ORDER BY rowid DESC`,
        Date.now() - MAX_AGE_MS,
      )
      .toArray()
      .map(({ image }): KeptProjectImage => {
        // oxlint-disable-next-line typescript/no-unsafe-return -- Written by `keep` alone.
        return JSON.parse(image);
      });
  }

  /**
   * What a new agent starts from, which is then kept for it: its branch's image, or the repository's latest. Ask
   * before its workspace is prepared, as `keep` wants to know which generation that is of.
   */
  take(agentId: string, repo: string, branch: string, provider: SandboxProvider): ProjectImages {
    const generation = this.#generation(repo);
    const images = this.list().filter((one) => one.repo === repo && one.provider === provider);
    const image = images.find((one) => one.branch === branch) ?? images[0];
    if (image === undefined) {
      return { generation };
    }
    this.#use(image.id, agentId);
    return { generation, image };
  }

  /** False, and nothing kept, when the repository's setups were forgotten since `generation`. */
  keep(agentId: string, image: KeptProjectImage, generation: number): boolean {
    if (this.#generation(image.repo) !== generation) {
      return false;
    }
    this.#sql.exec(
      "INSERT INTO project_images (id, repo, branch, provider, begun_at, saved_at, image) VALUES (?, ?, ?, ?, ?, ?, ?)",
      image.id,
      image.repo,
      image.branch,
      image.provider,
      image.begunAt,
      image.savedAt,
      JSON.stringify(image),
    );
    this.#use(image.id, agentId);
    return true;
  }

  /** The agent's backups from before `at`, which may have needed an image, are gone. */
  release(agentId: string, at: number): void {
    this.#sql.exec(
      "DELETE FROM project_image_uses WHERE agent_id = ? AND used_at < ?",
      agentId,
      at,
    );
  }

  /** Those that no agent needs and none will start from. */
  unused(): Array<string> {
    const current = new Set(this.list().map(({ id }) => id));
    return this.#sql
      .exec<{ id: string }>(
        "SELECT id FROM project_images WHERE id NOT IN (SELECT image_id FROM project_image_uses)",
      )
      .toArray()
      .flatMap(({ id }) => (current.has(id) ? [] : [id]));
  }

  drop(ids: ReadonlyArray<string>): void {
    for (const id of ids) {
      this.#sql.exec("DELETE FROM project_images WHERE id = ?", id);
    }
  }

  #use(imageId: string, agentId: string): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO project_image_uses (image_id, agent_id, used_at) VALUES (?, ?, ?)",
      imageId,
      agentId,
      Date.now(),
    );
  }

  #generation(repo: string): number {
    return this.#sql
      .exec<{ count: number }>("SELECT count FROM project_setup_resets WHERE repo IN ('', ?)", repo)
      .toArray()
      .reduce((sum, { count }) => sum + count, 0);
  }

  /** Has the repository, or every one, set up from scratch next time, whatever is being set up now; how many images that forgets. */
  forget(repo?: string): number {
    this.#sql.exec(
      `INSERT INTO project_setup_resets (repo, count) VALUES (?, 1)
       ON CONFLICT (repo) DO UPDATE SET count = count + 1`,
      repo ?? "",
    );
    const forgotten = this.list().filter(
      (one) => repo === undefined || one.repo.toLowerCase() === repo.toLowerCase(),
    ).length;
    this.#sql.exec(
      "UPDATE project_images SET is_forgotten = 1 WHERE ? = '' OR repo = ? COLLATE NOCASE",
      repo ?? "",
      repo ?? "",
    );
    return forgotten;
  }
}
