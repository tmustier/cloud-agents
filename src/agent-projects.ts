import { projectNamed, unitOf } from "./cost-sources.ts";
import type { CostSource, SourceHome } from "./cost-sources.ts";
import { parseSharing } from "./sharing.ts";
import type { Sharing } from "./sharing.ts";
import type { Sql } from "./sql.ts";
import { isSizeChoice } from "./sandbox-size.ts";
import type { SizeChoice } from "./sandbox-size.ts";

export type AgentProject = {
  id: string;
  name: string;
  repo?: string;
  sharing?: Sharing;
  sandboxSize?: SizeChoice;
};

export type AffectedAgent = { name: string; child: boolean; archived: boolean };

export type ProjectChange = {
  name?: string;
  repo?: string | null;
  sharing?: Sharing | null;
  sandboxSize?: SizeChoice | null;
};

// agent-default (not a user rule): 2026-12-26 — a name has to fit a heading of the list.
const MAX_NAME = 60;

type Row = {
  id: string;
  name: string;
  repo: string | null;
  sharing: string | null;
  sandbox_size: string | null;
};

function projectOf({ id, name, repo, sharing, sandbox_size: size }: Row): AgentProject {
  const parsed = parseSharing(sharing);
  return {
    id,
    name,
    ...(repo !== null && { repo }),
    ...(parsed !== undefined && { sharing: parsed }),
    ...(isSizeChoice(size) && { sandboxSize: size }),
  };
}

export function projectName(given: unknown): string {
  const name = typeof given === "string" ? given.trim().replaceAll(/\s+/g, " ") : "";
  if (name === "" || name.length > MAX_NAME) {
    throw new Error(`A project's name has 1 to ${MAX_NAME} characters.`);
  }
  return name;
}

export class AgentProjects {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    // GitHub's names ignore case.
    sql.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, repo TEXT COLLATE NOCASE, sharing TEXT,
      created_at INTEGER NOT NULL)`);
    const columns = sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('projects')");
    if (!columns.toArray().some(({ name }) => name === "sandbox_size")) {
      sql.exec("ALTER TABLE projects ADD COLUMN sandbox_size TEXT");
    }
    sql.exec(
      "CREATE TABLE IF NOT EXISTS cost_projects (source TEXT PRIMARY KEY, project TEXT NOT NULL) WITHOUT ROWID",
    );
  }

  catalog(): Array<AgentProject> {
    return this.#sql
      .exec<Row>("SELECT id, name, repo, sharing, sandbox_size FROM projects ORDER BY name")
      .toArray()
      .map(projectOf);
  }

  all(): Array<AgentProject & { agents: number }> {
    return this.#sql
      .exec<Row & { agents: number }>(
        `SELECT id, name, repo, sharing, sandbox_size, COALESCE(roots,0) AS agents FROM projects
         LEFT JOIN (SELECT project, COUNT(*) AS roots FROM agents
           WHERE parent_id IS NULL AND archived_at IS NULL GROUP BY project)
         ON project = projects.id ORDER BY name`,
      )
      .toArray()
      .map((row) => ({ ...projectOf(row), agents: row.agents }));
  }

  get(id: string): AgentProject | undefined {
    const [row] = this.#sql
      .exec<Row>("SELECT id, name, repo, sharing, sandbox_size FROM projects WHERE id = ?", id)
      .toArray();
    return row === undefined ? undefined : projectOf(row);
  }

  ofRepo(repo: string): AgentProject {
    const [row] = this.#sql
      .exec<Row>(
        "SELECT id, name, repo, sharing, sandbox_size FROM projects WHERE repo = ? ORDER BY created_at, id LIMIT 1",
        repo,
      )
      .toArray();
    if (row !== undefined) {
      return projectOf(row);
    }
    const short = repo.slice(repo.indexOf("/") + 1);
    const free = [short, repo, ...Array.from({ length: 50 }, (_, n) => `${repo} ${n + 2}`)].find(
      (name) => !this.#isTaken(name),
    );
    return this.add({ name: free ?? `${repo} ${crypto.randomUUID()}`, repo });
  }

  add({ name: given, repo, sharing, sandboxSize }: Omit<AgentProject, "id">): AgentProject {
    const name = projectName(given);
    if (this.#isTaken(name)) {
      throw new Error(`There is a project ${name} already.`);
    }
    const id = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO projects (id, name, repo, sharing, sandbox_size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      name,
      repo ?? null,
      sharing ?? null,
      sandboxSize ?? null,
      Date.now(),
    );
    return {
      id,
      name,
      ...(repo !== undefined && { repo }),
      ...(sharing !== undefined && { sharing }),
      ...(sandboxSize !== undefined && { sandboxSize }),
    };
  }

  change(id: string, change: ProjectChange): AgentProject | undefined {
    const before = this.get(id);
    if (before === undefined) {
      return undefined;
    }
    const name = change.name === undefined ? before.name : projectName(change.name);
    if (name.toLowerCase() !== before.name.toLowerCase() && this.#isTaken(name)) {
      throw new Error(`There is a project ${name} already.`);
    }
    const repo = change.repo === undefined ? before.repo : (change.repo ?? undefined);
    const sharing = change.sharing === undefined ? before.sharing : (change.sharing ?? undefined);
    const size = change.sandboxSize === undefined ? before.sandboxSize : change.sandboxSize;
    this.#sql.exec(
      "UPDATE projects SET name = ?, repo = ?, sharing = ?, sandbox_size = ? WHERE id = ?",
      name,
      repo ?? null,
      sharing ?? null,
      size ?? null,
      id,
    );
    return this.get(id);
  }

  remove(id: string): boolean {
    if (this.get(id) === undefined) {
      return false;
    }
    this.#sql.exec("UPDATE agents SET project = NULL WHERE project = ?", id);
    this.#sql.exec("DELETE FROM cost_projects WHERE project = ?", id);
    this.#sql.exec("DELETE FROM projects WHERE id = ?", id);
    return true;
  }

  affected(id: string): Array<AffectedAgent> | undefined {
    if (this.get(id) === undefined) {
      return undefined;
    }
    return this.#sql
      .exec<{ name: string; child: number; archived: number }>(
        `SELECT name, parent_id IS NOT NULL AS child, archived_at IS NOT NULL AS archived
           FROM agents WHERE project = ? ORDER BY archived, created_at, id`,
        id,
      )
      .toArray()
      .map(({ name, child, archived }) => ({ name, child: child === 1, archived: archived === 1 }));
  }

  agents(id: string): Array<string> {
    return this.#sql
      .exec<{ id: string }>("SELECT id FROM agents WHERE project = ?", id)
      .toArray()
      .map((row) => row.id);
  }

  put(agents: ReadonlyArray<string>, id: string | undefined): void {
    for (const agent of agents) {
      this.#sql.exec("UPDATE agents SET project = ? WHERE id = ?", id ?? null, agent);
    }
  }

  homesOf(sources: Iterable<CostSource>): Array<SourceHome> {
    const projects = this.catalog();
    const chosen = new Map(
      this.#sql
        .exec<{ source: string; project: string }>("SELECT source, project FROM cost_projects")
        .toArray()
        .map((row) => [row.source, row.project]),
    );
    return [...new Set(sources)].map((source) => {
      const named = projectNamed(source, projects);
      const picked =
        chosen.get(source) ?? (named === undefined ? chosen.get(unitOf(source)) : undefined);
      const project = picked ?? named;
      return { source, isChosen: picked !== undefined, ...(project !== undefined && { project }) };
    });
  }

  chooseHome(source: CostSource, project: string | undefined): boolean {
    if (project === undefined) {
      this.#sql.exec("DELETE FROM cost_projects WHERE source = ?", source);
      return true;
    }
    if (this.get(project) === undefined) {
      return false;
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO cost_projects (source, project) VALUES (?, ?)",
      source,
      project,
    );
    return true;
  }

  adoptRepositories(): void {
    const had =
      this.#sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project_sharing'")
        .toArray().length > 0;
    const shared = had
      ? this.#sql
          .exec<{ repo: string; sharing: string }>("SELECT repo, sharing FROM project_sharing")
          .toArray()
      : [];
    const started = this.#sql
      .exec<{ repo: string }>(
        `SELECT repo FROM agents WHERE repo IS NOT NULL AND project IS NULL
           AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM agents))
         GROUP BY repo COLLATE NOCASE ORDER BY MIN(created_at)`,
      )
      .toArray();
    for (const { repo } of [...started, ...shared]) {
      const { id } = this.ofRepo(repo);
      this.#sql.exec(
        `UPDATE agents SET project = ? WHERE repo = ? COLLATE NOCASE AND project IS NULL
           AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM agents))`,
        id,
        repo,
      );
    }
    for (const { repo, sharing } of shared) {
      this.change(this.ofRepo(repo).id, { sharing: parseSharing(sharing) ?? null });
    }
    const below = `project IS NULL AND parent_id IN (SELECT id FROM agents WHERE project IS NOT NULL)`;
    while (this.#sql.exec(`SELECT id FROM agents WHERE ${below} LIMIT 1`).toArray().length > 0) {
      this.#sql.exec(
        `UPDATE agents SET project = (SELECT above.project FROM agents AS above WHERE above.id = agents.parent_id)
         WHERE ${below}`,
      );
    }
    this.#sql.exec("DROP TABLE IF EXISTS project_sharing");
  }

  #isTaken(name: string): boolean {
    return this.#sql.exec("SELECT id FROM projects WHERE name = ?", name).toArray().length > 0;
  }
}
