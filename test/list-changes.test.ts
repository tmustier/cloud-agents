import { expect, it, vi } from "vite-plus/test";
import { ListChanges } from "../src/list-changes.ts";
import { Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";

it("keeps only the latest change per agent, including for a reader asleep since the start", () => {
  const changes = new ListChanges();
  const start = changes.since().cursor;
  for (const id of ["a", "b", "c", "d"]) {
    changes.change(id);
  }
  const middle = changes.since(start).cursor;
  for (const id of ["b", "a", "a", "b"]) {
    changes.change(id);
  }
  const latest = changes.since(middle);
  expect(latest.ids).toEqual(["b", "a"]);
  expect(changes.since(start).ids).toEqual(["b", "a", "d", "c"]);
  expect(changes.since(latest.cursor).ids).toEqual([]);
  expect(changes.since(latest.cursor + "0").ids).toBeUndefined();
  expect(new ListChanges().since(latest.cursor).ids).toBeUndefined();
});

const owner = "ada";
const env = fake<Env>({
  OWNER: owner,
  TIME_ZONE: "UTC",
  API_TOKEN: "token",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
});
const spawn = (control: Control, id: string) =>
  control.spawnAgent({
    id,
    owner,
    requester: owner,
    name: id,
    task: "plan",
    model: "test",
    status: "idle",
    workspaceSharing: "private",
  });

it("tells Sessions only about the changed agents and resynchronizes on restart", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  spawn(control, "a");
  spawn(control, "b");
  const first = control.sessionsAgents(owner);
  expect(first.full).toBe(true);
  expect(first.agents).toHaveLength(2);
  expect(control.sessionsAgents(owner, first.cursor)).toEqual({
    cursor: first.cursor,
    agents: [],
    full: false,
  });
  control.nameAgent(owner, "a", "renamed", "task");
  expect(control.sessionsAgents(owner, first.cursor)).toMatchObject({
    full: false,
    agents: [{ id: "a", name: "renamed" }],
  });
  expect(new Control(state, env).sessionsAgents(owner, first.cursor)).toMatchObject({
    full: true,
    agents: first.agents.map((row) => ({
      ...row,
      ...(row.id === "a" && { name: "renamed", task: "task" }),
    })),
  });
});

const open = () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const directory = new Directory(nodeState("directory"), env);
  objects.Control.getByName.mockReturnValue(control);
  objects.Directory.getByName.mockReturnValue(directory);
  return { control, state, directory };
};

const get = async (cursor?: string, path = "/list") => {
  const url = new URL(path, "https://worker.test");
  if (cursor !== undefined) {
    url.searchParams.set("since", cursor);
  }
  const response = await worker.fetch(
    new Request(url, { headers: { authorization: `Bearer ${env.API_TOKEN}` } }),
    env,
    fake<ExecutionContext>({}),
  );
  expect(response.status).toBe(200);
  return response.json<{
    cursor: string;
    agents: Array<{ id: string }>;
    removed?: Array<string>;
    delta?: boolean;
    approvals?: Array<unknown>;
  }>();
};

it("polls an unchanged fleet without SQL or approvals and reads just the agent that changed", async () => {
  const { control, state } = open();
  for (let i = 0; i < 900; i++) {
    spawn(control, `agent-${i}`);
  }
  const saved = vi.spyOn(state.storage.kv, "put");
  const first = await get();
  expect(first.agents).toHaveLength(900);
  expect(saved.mock.calls.length).toBeLessThan(32);
  saved.mockClear();
  expect(first.approvals).toEqual([]);
  const queried = vi.spyOn(state.storage.sql, "exec");
  const nothing = await get(first.cursor);
  expect(nothing).toEqual({ cursor: first.cursor, delta: true, agents: [] });
  expect(JSON.stringify(nothing).length).toBeLessThan(100);
  expect(queried).not.toHaveBeenCalled();
  control.pinAgent(owner, "agent-3", true);
  expect(queried).toHaveBeenCalledTimes(1);
  queried.mockClear();
  expect(saved).not.toHaveBeenCalled();
  const changed = await get(first.cursor);
  expect(saved).toHaveBeenCalledTimes(1);
  expect(changed.agents).toMatchObject([{ id: "agent-3", pinned: true }]);
  expect(JSON.stringify(changed).length).toBeLessThan(600);
  expect(queried).toHaveBeenCalledTimes(1);
  expect(queried.mock.calls[0]).toEqual([expect.stringContaining("id IN"), owner, '["agent-3"]']);
  const sql = queried.mock.calls[0];
  if (!sql) {
    throw new Error("No agent read");
  }
  expect(
    state.storage.sql.exec(`EXPLAIN QUERY PLAN ${sql[0]}`, owner, '["agent-3"]').toArray(),
  ).toContainEqual(
    expect.objectContaining({ detail: expect.stringMatching(/SEARCH agents .*id=\?/) }),
  );
  expect((await get(changed.cursor, "/agents?all=1&changes=1")).agents).toEqual([]);
  expect(await get(undefined, "/agents?all=1")).toHaveLength(900);
  saved.mockClear();
  const reopened = new Control(state, env);
  objects.Control.getByName.mockReturnValue(reopened);
  queried.mockClear();
  const restored = vi.spyOn(state.storage.kv, "list");
  const reset = await get(changed.cursor);
  expect(reset).toEqual({ cursor: changed.cursor, delta: true, agents: [] });
  expect(JSON.stringify(reset).length).toBeLessThan(100);
  expect(restored).toHaveBeenCalledTimes(1);
  const pages = restored.mock.results[0]?.value;
  expect(Array.from(pages ?? []).length).toBeLessThan(32);
  expect(queried.mock.calls.filter(([query]) => query.includes("SELECT agents.*"))).toHaveLength(1);
  expect(saved).not.toHaveBeenCalled();
  expect((await get(first.cursor)).agents).toMatchObject([{ id: "agent-3", pinned: true }]);
  for (let i = 0; i < 30; i++) {
    reopened.nameAgent(owner, "agent-4", `updated-${i}`, "task");
  }
  expect(saved).not.toHaveBeenCalled();
  objects.Control.getByName.mockReturnValue(new Control(state, env));
  const unsent = await get(changed.cursor);
  expect(unsent.agents).toMatchObject([{ id: "agent-4", name: "updated-29" }]);
  expect(JSON.stringify(unsent).length).toBeLessThan(600);
  expect(saved).toHaveBeenCalledTimes(1);
});

it("keeps private changes private and removes shared agents after unsharing, a restart or disabling a member", async () => {
  const { control, directory } = open();
  const state = nodeState("owner:bob");
  let bob = new Control(state, env);
  objects.Control.getByName.mockImplementation((name) => (name === "control" ? control : bob));
  directory.upsertUser({ owner: "bob" });
  directory.addSharer("bob");
  for (const id of ["private", "shared"]) {
    bob.spawnAgent({
      id,
      owner: "bob",
      requester: "bob",
      name: id,
      task: "task",
      model: "test",
      status: "idle",
      workspaceSharing: id === "shared" ? "view" : "private",
    });
  }
  const first = await get();
  expect(first.agents).toMatchObject([{ id: "shared", access: "view" }]);
  bob.nameAgent("bob", "private", "No", "No");
  expect(await get(first.cursor)).toEqual({ cursor: first.cursor, delta: true, agents: [] });
  bob.shareAgentTree("bob", "shared", "private");
  const gone = await get(first.cursor);
  expect(gone.removed).toEqual(["shared"]);
  bob.shareAgentTree("bob", "shared", "prompt");
  const back = await get(gone.cursor);
  expect(back.agents).toMatchObject([{ id: "shared", access: "prompt" }]);
  bob.archiveAgentTree("bob", "shared");
  expect((await get(back.cursor)).removed).toEqual(["shared"]);
  bob = new Control(state, env);
  const removed = await get(back.cursor);
  expect(removed).toEqual({ cursor: removed.cursor, delta: true, removed: ["shared"], agents: [] });
  state.storage.sql.exec("UPDATE agents SET archived_at=NULL WHERE id='shared'");
  bob = new Control(state, env);
  const restored = await get(removed.cursor);
  expect(restored.agents).toMatchObject([{ id: "shared", access: "prompt" }]);
  state.storage.sql.exec("UPDATE agents SET sharing='private' WHERE id='shared'");
  bob = new Control(state, env);
  expect((await get(restored.cursor)).removed).toEqual(["shared"]);
  directory.disableUser("bob");
  expect(await get(back.cursor)).toMatchObject({ replaceShared: true, agents: [] });
});

it("expires approvals without a write, and quietly archives after two days even with a cursor", async () => {
  vi.useFakeTimers();
  try {
    const { control } = open();
    spawn(control, "a");
    spawn(control, "b");
    const first = await get();
    await control.requestApproval("b", {
      owner,
      requester: owner,
      taskId: "1",
      key: "key",
      tool: "mail",
      argumentsJson: "{}",
      until: Date.now() + 500,
    });
    const waiting = await get(first.cursor);
    expect(waiting.approvals).toHaveLength(1);
    expect((await get(waiting.cursor)).approvals).toBeUndefined();
    vi.setSystemTime(Date.now() + 1000);
    const expired = await get(waiting.cursor);
    expect(expired.approvals).toEqual([]);
    expect(expired.agents).toMatchObject([{ id: "b", pendingApprovals: 0, status: "running" }]);
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    expect((await get(expired.cursor)).agents).toMatchObject([{ id: "a", archivedAt: Date.now() }]);
  } finally {
    vi.useRealTimers();
  }
});

it("updates project names, watches and branch labels even without a status report", async () => {
  const { control } = open();
  spawn(control, "a");
  const project = control.addProject({ name: "New" });
  if ("error" in project) {
    throw new Error(project.error);
  }
  control.moveAgent(owner, "a", project.id, "private");
  const before = await get();
  control.changeProject(project.id, { name: "Renamed" });
  control.putCredential(owner, "cloudflare-alerts", { type: "api_key", key: "test" });
  expect(control.watchWorker("a", "weather")).toBe(true);
  const after = await get(before.cursor);
  expect(after.agents).toMatchObject([
    { project: { name: "Renamed" }, watches: [expect.any(String)] },
  ]);
  control.removeProject(project.id);
  await control.reportBranches("a", [
    { branch: "a", repo: "ada/first", head: "abc", pushed: false },
  ]);
  const branches = await get(after.cursor);
  expect(branches.agents).toMatchObject([{ landings: [{ stage: "unpushed" }] }]);
  expect(branches.agents[0]).not.toHaveProperty("project");
  await control.reportBranches("a", []);
  expect((await get(branches.cursor)).agents[0]).not.toHaveProperty("landings");
});

it("reconciles unversioned writes by an older release, including hard deletion and approvals", async () => {
  const { control, state } = open();
  spawn(control, "a");
  spawn(control, "b");
  await control.requestApproval("b", {
    owner,
    requester: owner,
    taskId: "1",
    key: "key",
    tool: "mail",
    argumentsJson: "{}",
    until: Date.now() + 60_000,
  });
  const first = await get();
  state.storage.sql.exec("UPDATE agents SET task='older release' WHERE id='a'");
  state.storage.sql.exec("UPDATE approvals SET arguments=?", JSON.stringify({ body: "changed" }));
  objects.Control.getByName.mockReturnValue(new Control(state, env));
  const back = await get(first.cursor);
  expect(back.delta).toBe(true);
  expect(back.agents).toMatchObject([{ id: "a", task: "older release" }]);
  expect(back.approvals).toMatchObject([{ arguments: { body: "changed" } }]);
  objects.Control.getByName.mockReturnValue(new Control(state, env));
  expect(await get(back.cursor)).toEqual({ cursor: back.cursor, delta: true, agents: [] });
  state.storage.sql.exec("DELETE FROM agents WHERE id='a'");
  state.storage.sql.exec("DELETE FROM approvals");
  objects.Control.getByName.mockReturnValue(new Control(state, env));
  const after = await get(back.cursor);
  expect(after.delta).toBeUndefined();
  expect(after.agents).toMatchObject([{ id: "b" }]);
  expect(after.approvals).toEqual([]);
  expect((await get(first.cursor)).delta).toBeUndefined();
  expect((await get(after.cursor)).agents).toEqual([]);
});

it("does not publish an uncommitted revision or accept a different owner's cursor", async () => {
  const { control, state } = open();
  spawn(control, "a");
  const first = await control.pageList(owner);
  expect((await control.pageList("bob", true, first.cursor)).delta).toBe(false);
  control.nameAgent(owner, "a", "updated", "task");
  const fail = vi.spyOn(state.storage, "transactionSync").mockImplementationOnce(() => {
    throw new Error("not committed");
  });
  await expect(control.pageList(owner, true, first.cursor)).rejects.toThrow("not committed");
  fail.mockRestore();
  const next = await control.pageList(owner, true, first.cursor);
  expect(next.agents).toMatchObject([{ id: "a", name: "updated" }]);
  expect((await new Control(state, env).pageList(owner, true, next.cursor)).agents).toEqual([]);
});

it("puts a newly pinned agent at the top, keeps the order its owner gives, and forgets it on unpinning", async () => {
  const { control } = open();
  for (const id of ["a", "b", "c"]) {
    spawn(control, id);
  }
  control.pinAgent(owner, "a", true);
  control.pinAgent(owner, "b", true);
  control.pinAgent(owner, "b", true);
  const placeOf = async () =>
    Object.fromEntries(
      (await get()).agents.map((row) => [
        row.id,
        "pinOrder" in row && typeof row.pinOrder === "number" ? row.pinOrder : undefined,
      ]),
    );
  const pinned = await placeOf();
  expect(pinned["b"]).toBeLessThan(pinned["a"] ?? -Infinity);
  expect(pinned["c"]).toBeUndefined();
  const first = await get();
  control.orderPins(owner, ["a", "b"]);
  const changed = await get(first.cursor);
  expect(changed.agents.toSorted((x, y) => x.id.localeCompare(y.id))).toMatchObject([
    { id: "a", pinOrder: 0 },
    { id: "b", pinOrder: 1 },
  ]);
  control.pinAgent(owner, "a", false);
  expect(await placeOf()).toEqual({ a: undefined, b: 1, c: undefined });
});
