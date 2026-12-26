import { describe, expect, it } from "vite-plus/test";
import { ProjectSharings } from "../src/project-sharing.ts";
import { nodeSql } from "./node-sql.ts";

function projects(agents: ReadonlyArray<[id: string, owner: string, repo: string | null]> = []) {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT NOT NULL, repo TEXT)");
  for (const agent of agents) {
    sql.exec("INSERT INTO agents VALUES (?, ?, ?)", ...agent);
  }
  return new ProjectSharings(sql);
}

describe("how a repository's agents are shared", () => {
  it("is as its owner said, whatever the case of its name, until they take it back", () => {
    const kept = projects();
    expect(kept.of("ada/trip")).toBeUndefined();
    kept.set("ada/trip", "view");
    kept.set("ada/notes", "private");
    expect(kept.of("Ada/Trip")).toBe("view");
    kept.set("ADA/trip", "prompt");
    expect(kept.all()).toEqual([
      { repo: "ada/notes", sharing: "private" },
      { repo: "ada/trip", sharing: "prompt" },
    ]);
    kept.set("ada/trip", undefined);
    expect(kept.of("ada/trip")).toBeUndefined();
    expect(kept.of("ada/notes")).toBe("private");
  });

  it("finds its owner's agents that started there, and no others", () => {
    const kept = projects([
      ["a1", "ada", "ada/trip"],
      ["a2", "ada", "Ada/Trip"],
      ["a3", "ada", "ada/notes"],
      ["a4", "ada", null],
      ["b1", "bob", "ada/trip"],
    ]);
    expect(kept.startedIn("ada", "ada/trip")).toEqual(["a1", "a2"]);
    expect(kept.startedIn("ada", "ada/none")).toEqual([]);
  });
});
