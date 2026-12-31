import { describe, expect, it } from "vite-plus/test";
import { AgentProjects } from "../src/agent-projects.ts";
import { nodeSql } from "./node-sql.ts";

type Kept = [id: string, repo: string | null, parent?: string | null, project?: string | null];

function setUp(agents: ReadonlyArray<Kept> = []) {
  const sql = nodeSql();
  sql.exec(
    "CREATE TABLE agents (id TEXT PRIMARY KEY, repo TEXT, parent_id TEXT, project TEXT, created_at INTEGER, archived_at INTEGER)",
  );
  agents.forEach(([id, repo, parent = null, project = null], at) => {
    sql.exec("INSERT INTO agents VALUES (?, ?, ?, ?, ?, NULL)", id, repo, parent, project, at);
  });
  const where = () =>
    Object.fromEntries(
      sql
        .exec<{ id: string; name: string | null }>(
          "SELECT agents.id, (SELECT name FROM projects WHERE id = agents.project) AS name FROM agents",
        )
        .toArray()
        .map(({ id, name }) => [id, name]),
    );
  return { sql, projects: new AgentProjects(sql), where };
}

describe("projects", () => {
  it("made before a size could be picked keep working", () => {
    const { sql } = setUp();
    sql.exec("ALTER TABLE projects DROP COLUMN sandbox_size");
    sql.exec("INSERT INTO projects VALUES ('old', 'Old', NULL, NULL, 1)");
    const projects = new AgentProjects(sql);
    expect(projects.get("old")).toEqual({ id: "old", name: "Old" });
    expect(projects.change("old", { sandboxSize: "8gb" })?.sandboxSize).toBe("8gb");
  });

  it("have a name of their own, with or without a repository", () => {
    const { projects } = setUp();
    const trip = projects.add({ name: "  Australia   2026 " });
    expect(trip).toEqual({ id: trip.id, name: "Australia 2026" });
    expect(() => projects.add({ name: "australia 2026" })).toThrow("already");
    expect(() => projects.add({ name: " " })).toThrow("1 to 60");
    expect(() => projects.add({ name: "x".repeat(61) })).toThrow("1 to 60");
    const site = projects.add({ name: "Site", repo: "ada/website", sharing: "view" });
    expect(projects.all()).toEqual([
      { ...trip, agents: 0 },
      { ...site, agents: 0 },
    ]);
  });

  it("change their name, repository and sharing one at a time, and keep the rest", () => {
    const { projects } = setUp();
    const { id } = projects.add({ name: "Site", repo: "ada/website", sharing: "view" });
    projects.add({ name: "Trip" });
    expect(projects.change(id, { name: "Website" })).toEqual({
      id,
      name: "Website",
      repo: "ada/website",
      sharing: "view",
    });
    expect(projects.change(id, { name: "WEBSITE", sharing: null })?.name).toBe("WEBSITE");
    expect(projects.change(id, { sandboxSize: "16gb" })?.sandboxSize).toBe("16gb");
    expect(projects.change(id, { repo: null })).toEqual({
      id,
      name: "WEBSITE",
      sandboxSize: "16gb",
    });
    expect(projects.change(id, { sandboxSize: null })).toEqual({ id, name: "WEBSITE" });
    expect(() => projects.change(id, { name: "trip" })).toThrow("already");
    expect(projects.change("none", { name: "x" })).toBeUndefined();
  });

  it("give a repository's agents one project, named after it, however its name is written", () => {
    const { projects } = setUp();
    const first = projects.ofRepo("ada/website");
    expect(first.name).toBe("website");
    expect(projects.ofRepo("Ada/Website")).toEqual(first);
    expect(projects.ofRepo("grace/website").name).toBe("grace/website");
    projects.change(first.id, { name: "Our site" });
    expect(projects.ofRepo("ada/website").name).toBe("Our site");
  });

  it("names every agent removal or sharing affects, not just active family heads", () => {
    const { projects, sql, where } = setUp([
      ["parent", null],
      ["child", null, "parent"],
      ["old", null],
      ["other", null],
    ]);
    sql.exec("ALTER TABLE agents ADD COLUMN name TEXT");
    sql.exec("UPDATE agents SET name = upper(id)");
    sql.exec("UPDATE agents SET archived_at = 5 WHERE id = 'old'");
    const trip = projects.add({ name: "Trip" });
    expect(projects.affected(trip.id)).toEqual([]);
    projects.put(["parent", "child", "old"], trip.id);
    expect(projects.all()).toEqual([{ ...trip, agents: 1 }]);
    expect(projects.affected(trip.id)).toEqual([
      { name: "PARENT", archived: false, child: false },
      { name: "CHILD", archived: false, child: true },
      { name: "OLD", archived: true, child: false },
    ]);
    projects.remove(trip.id);
    expect(projects.affected(trip.id)).toBeUndefined();
    expect(where()).toEqual({ parent: null, child: null, old: null, other: null });
  });

  it("hold the agents put in them and let them go when removed", () => {
    const { projects, where } = setUp([
      ["a", null],
      ["b", null, "a"],
      ["c", "ada/app"],
    ]);
    const trip = projects.add({ name: "Trip" });
    projects.put(["a", "b"], trip.id);
    expect(projects.agents(trip.id).toSorted()).toEqual(["a", "b"]);
    expect(projects.all()).toEqual([{ ...trip, agents: 1 }]);
    projects.put(["b"], undefined);
    expect(where()).toEqual({ a: "Trip", b: null, c: null });
    expect(projects.remove(trip.id)).toBe(true);
    expect(projects.remove(trip.id)).toBe(false);
    expect(where()).toEqual({ a: null, b: null, c: null });
  });
});

describe("the repositories that agents started in before projects had names", () => {
  it("each become a project, with what its owner had shared and the agents started from there", () => {
    const { sql, projects, where } = setUp([
      ["app-1", "ada/app"],
      ["app-2", "Ada/App"],
      ["app-child", null, "app-1"],
      ["app-child-elsewhere", "ada/tools", "app-1"],
      ["app-grandchild", null, "app-child"],
      ["loose", null],
      ["loose-child", "ada/tools", "loose"],
      ["orphan", "ada/site", "gone"],
    ]);
    sql.exec("CREATE TABLE project_sharing (repo TEXT PRIMARY KEY COLLATE NOCASE, sharing TEXT)");
    sql.exec("INSERT INTO project_sharing VALUES ('ADA/app', 'view'), ('ada/trip', 'prompt')");
    projects.adoptRepositories();
    expect(where()).toEqual({
      "app-1": "app",
      "app-2": "app",
      "app-child": "app",
      "app-child-elsewhere": "app",
      "app-grandchild": "app",
      loose: null,
      "loose-child": null,
      orphan: "site",
    });
    expect(projects.all().map(({ id: _id, ...rest }) => rest)).toEqual([
      { name: "app", repo: "ada/app", sharing: "view", agents: 2 },
      { name: "site", repo: "ada/site", agents: 0 },
      { name: "trip", repo: "ada/trip", sharing: "prompt", agents: 0 },
    ]);
    expect(
      sql.exec("SELECT name FROM sqlite_master WHERE name = 'project_sharing'").toArray(),
    ).toEqual([]);
  });

  it("leave alone what is in a project already", () => {
    const { projects, where } = setUp([["a", "ada/app"]]);
    const mine = projects.add({ name: "Mine" });
    projects.put(["a"], mine.id);
    projects.adoptRepositories();
    expect(where()).toEqual({ a: "Mine" });
    expect(projects.all().map((project) => project.name)).toEqual(["Mine"]);
  });

  it("have costs that no agent had: those named after them, and those their owner puts there", () => {
    const { projects } = setUp();
    const app = projects.add({ name: "App", repo: "ada/app-site" });
    const media = projects.add({ name: "app-media" });
    const homes = (...sources: Array<string>) =>
      projects.homesOf(sources).map(({ project, isChosen }) => [project, isChosen]);
    expect(
      homes(
        "worker:app",
        "r2:app-media-backup",
        "repo:ada/app-site",
        "worker:apple",
        "job:nightly",
      ),
    ).toEqual([
      [app.id, false],
      [media.id, false],
      [app.id, false],
      [undefined, false],
      [undefined, false],
    ]);
    expect(projects.chooseHome("jobs", media.id)).toBe(true);
    expect(projects.chooseHome("job:nightly", app.id)).toBe(true);
    expect(projects.chooseHome("worker:app", media.id)).toBe(true);
    expect(projects.chooseHome("worker:app", "gone")).toBe(false);
    expect(homes("job:weekly", "job:nightly", "worker:app")).toEqual([
      [media.id, true],
      [app.id, true],
      [media.id, true],
    ]);
    projects.chooseHome("worker:app", undefined);
    projects.remove(media.id);
    expect(homes("worker:app", "job:weekly")).toEqual([
      [app.id, false],
      [undefined, false],
    ]);
  });
});
