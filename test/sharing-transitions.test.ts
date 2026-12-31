import { expect, it, vi } from "vite-plus/test";
import { Control, Directory, fake, nodeState } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });

it.each(["private", "view", "prompt"] as const)(
  "a move from any branch resets the whole family to %s, even across an archive and a restart",
  (sharing) => {
    const state = nodeState("control");
    let control = new Control(state, env);
    const project = control.addProject({ name: "Trip", sharing });
    if ("error" in project) {
      throw new Error(project.error);
    }
    const spawn = (id: string, parentId?: string) =>
      control.spawnAgent({
        id,
        owner,
        requester: owner,
        name: id,
        task: "plan",
        model: "test",
        parentId,
        status: "idle",
        workspaceSharing: "view",
      });
    const visible = () =>
      Object.fromEntries(control.sharedAgents(owner).map(({ id, sharing: how }) => [id, how]));
    spawn("top");
    spawn("west", "top");
    spawn("east", "top");
    spawn("other");
    control.shareAgentTree(owner, "west", "prompt");
    spawn("below", "west");
    expect(visible()).toEqual({
      top: "view",
      east: "view",
      west: "prompt",
      below: "prompt",
      other: "view",
    });
    control.archiveAgentTree(owner, "west");
    expect(visible()).toEqual({ top: "view", east: "view", other: "view" });
    control.moveAgent(owner, "east", project.id, "view");
    control = new Control(state, env);
    control.restoreAgents(owner, ["west", "below"]);
    spawn("later", "below");
    expect(visible()).toEqual(
      sharing === "private"
        ? { other: "view" }
        : {
            other: "view",
            top: sharing,
            west: sharing,
            east: sharing,
            below: sharing,
            later: sharing,
          },
    );
    control.changeProject(project.id, { sharing: "private" });
    expect(visible()).toEqual({ other: "view" });
  },
);

it("routes each sign-in callback once, to its own member, even across restarts", () => {
  const state = nodeState("directory");
  const open = () => new Directory(state, env);
  const directory = open();
  directory.registerOAuthState("one", "ada");
  directory.registerOAuthState("two", "bob");
  directory.registerOAuthState("late", "bob");
  const again = open();
  expect(again.consumeOAuthState("two")).toBe("bob");
  expect(again.consumeOAuthState("one")).toBe("ada");
  expect(open().consumeOAuthState("one")).toBeUndefined();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(open().consumeOAuthState("late")).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("uses keyed family reads even among hundreds of archived and unrelated agents", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const { sql } = state.storage;
  sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<906)
    INSERT INTO agents(id,parent_id,owner,name,model,task,created_at,archived_at,plan)
    SELECT i, CASE WHEN i BETWEEN 2 AND 4 THEN '1' WHEN i=5 THEN '2' END,
      CASE WHEN i=4 THEN 'other' ELSE 'ada' END,i,'test','plan',i,CASE WHEN i=3 THEN i END,
      CASE WHEN i>5 THEN 'not family JSON' END FROM n`);
  sql.exec("INSERT INTO worker_watches VALUES('3','worker')");
  sql.exec("INSERT INTO runner_watches VALUES('wake','5','mac','hello')");
  sql.exec(
    "INSERT INTO github_watches(agent_id, url, repo, kind, number, sha, created_at) VALUES('2','https://example.org','repo','issue',42,NULL,1)",
  );
  const observed = vi.spyOn(sql, "exec");
  const plan = control.archivePlan(owner, "1");
  expect(plan.members.map(({ id }) => id)).toEqual(["3", "5", "2", "1"]);
  expect(plan.waiting).toEqual(["5", "3", "2"]);
  expect(plan.ends).toContain("watch:2:https://example.org");
  expect(control.waitingIn(owner, "3")).toEqual(["3"]);
  expect(control.agentTree(owner, "900")).toEqual(["900"]);
  control.markSeen(owner, "1", 1);
  const calls = [...observed.mock.calls];
  observed.mockRestore();
  for (const [query, ...params] of calls) {
    const details = sql
      .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params)
      .toArray()
      .map((row) => row.detail);
    expect(details.join("; ")).not.toMatch(/SCAN (?:agents\b|a\b|\w+_watches\b)/);
  }
});

it("reads the watches for a large family in as few queries as for a single agent", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const { sql } = state.storage;
  sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1200)
    INSERT INTO agents(id,parent_id,owner,name,model,task,created_at)
    SELECT i, CASE WHEN i BETWEEN 2 AND 445 THEN '1' END, 'ada', i, 'test', 'plan', i FROM n`);
  const observed = vi.spyOn(sql, "exec");
  expect(control.archivePlan(owner, "1200").members).toHaveLength(1);
  const single = observed.mock.calls.length;
  observed.mockClear();
  expect(control.archivePlan(owner, "1").members).toHaveLength(445);
  const calls = observed.mock.calls.length;
  observed.mockRestore();
  expect(calls).toBe(single);
});

it("leaves a pinned and scheduled restored grandchild active across an archived parent", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const state = nodeState("control");
    const control = new Control(state, env);
    const spawn = (id: string, parentId?: string) =>
      control.spawnAgent({
        id,
        owner,
        requester: owner,
        name: id,
        task: "plan",
        model: "test",
        parentId,
        status: "idle",
        workspaceSharing: "private",
      });
    spawn("a");
    spawn("b", "a");
    spawn("c", "b");
    expect(control.archiveAgentTree(owner, "b").archived).toEqual(["c", "b"]);
    vi.setSystemTime(Date.now() + 10 * 86_400_000);
    control.restoreAgents(owner, ["c"]);
    control.pinAgent(owner, "c", true);
    const nextAt = Date.now() + 5000;
    control.setSchedules(owner, "c", [
      { id: "daily", message: "run", nextAt, time: { once: nextAt } },
    ]);
    expect(await control.archiveQuiet(owner)).toEqual(["a"]);
    expect(control.listAgents(owner)).toMatchObject([
      { id: "c", pinned: true, schedules: [{ id: "daily" }] },
    ]);
    expect(control.archivePlan(owner, "a").ends).toEqual(["schedule:c:daily"]);
  } finally {
    vi.useRealTimers();
  }
});
