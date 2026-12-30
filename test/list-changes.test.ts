import { expect, it } from "vite-plus/test";
import { ListChanges } from "../src/list-changes.ts";
import { Control, fake, nodeState } from "./node-worker.ts";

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
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });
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
