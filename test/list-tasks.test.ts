import { expect, it } from "vite-plus/test";
import { compactTask } from "../clients/pi-roam/shared/task-preview.ts";
import { Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";

it("keeps short and already shortened rows intact and notices changes beyond the prefix", () => {
  const short = { task: "small" };
  expect(compactTask(short)).toBe(short);
  const prefix = "a".repeat(299) + "🌿";
  const first = compactTask({ task: prefix + "early" });
  expect(first.task).toBe(prefix);
  expect(compactTask(first)).toBe(first);
  expect(compactTask({ task: prefix + "later" }).taskVersion).not.toBe(first.taskVersion);
});

it("shortens long tasks on compact lists and searches visible rows, keeping full tasks for previous pages, Pi and the CLI", async () => {
  const env = fake<Env>({
    OWNER: "ada",
    TIME_ZONE: "UTC",
    API_TOKEN: "token",
    DOMAIN: "",
    PORTAL_DOMAIN: "",
  });
  const get = async (path: string) => {
    const response = await worker.fetch(
      new Request(`https://worker.test${path}`, { headers: { authorization: "Bearer token" } }),
      env,
      fake<ExecutionContext>({}),
    );
    expect(response.status).toBe(200);
    return response.json<{ cursor: string; agents: Array<{ id: string }> }>();
  };
  const directory = new Directory(nodeState("directory"), env);
  const ada = new Control(nodeState("control"), env);
  const bob = new Control(nodeState("owner:bob"), env);
  objects.Control.getByName.mockImplementation((name) => (name === "control" ? ada : bob));
  objects.Directory.getByName.mockReturnValue(directory);
  directory.upsertUser({ owner: "bob" });
  directory.addSharer("bob");
  const task = "A lengthy start. ".repeat(100) + "Only at the end: Marigold";
  for (const [id, owner, control] of [
    ["own", "ada", ada],
    ["private", "bob", bob],
    ["shared", "bob", bob],
  ] as const) {
    control.spawnAgent({
      id,
      owner,
      requester: owner,
      name: "garden",
      task,
      model: "test",
      status: "idle",
      workspaceSharing: id === "shared" ? "view" : "private",
    });
  }
  const compact = await get("/list?tasks=preview");
  expect(compact.agents.map((row) => row.id)).toEqual(["own", "shared"]);
  for (const row of compact.agents) {
    expect(row).toMatchObject({ task: task.slice(0, 300), taskVersion: expect.any(Number) });
  }
  expect(await get("/search?q=garden+MARIGOLD&tasks=only")).toEqual({
    found: [],
    ids: ["own", "shared"],
  });
  expect((await get("/list")).agents).toMatchObject([{ task }, { task }]);
  expect((await get("/agents?all=1&changes=1")).agents).toMatchObject([{ task }]);
  expect(await get("/agents?all=1&shared=1")).toMatchObject([{ task }, { task }]);
  ada.nameAgent("ada", "own", "garden", task.replace("Marigold", "Snowdrop"));
  const renamed = await get(`/list?tasks=preview&since=${encodeURIComponent(compact.cursor)}`);
  expect(renamed.agents).toMatchObject([{ id: "own", name: "garden", task: task.slice(0, 300) }]);
  expect(renamed.agents[0]).not.toEqual(compact.agents[0]);
  expect(await get("/search?q=snowdrop&tasks=only")).toEqual({ found: [], ids: ["own"] });
  ada.nameAgent("ada", "own", "changed", "Different task");
  bob.shareAgentTree("bob", "shared", "private");
  expect(await get("/search?q=marigold&tasks=only")).toEqual({ found: [], ids: [] });
  const update = await get(`/list?tasks=preview&since=${encodeURIComponent(compact.cursor)}`);
  expect(update).toMatchObject({
    delta: true,
    agents: [{ id: "own", name: "changed" }],
    removed: ["shared"],
  });
  expect(update.agents[0]).toMatchObject({ task: "Different task" });
  expect((await get(`/list?since=${encodeURIComponent(compact.cursor)}`)).agents).toMatchObject([
    { task: "Different task" },
  ]);
});
