import { expect, it, vi } from "vite-plus/test";
import { Control, fake, nodeState } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC" });

it("checks columns once per table on restart and does not re-read billing tables on every report", async () => {
  const state = nodeState("control");
  new Control(state, env);
  const { sql } = state.storage;
  const calls = vi.spyOn(sql, "exec");
  const control = new Control(state, env);
  expect(calls.mock.calls.filter(([query]) => query.includes("table_info(agents)"))).toHaveLength(
    1,
  );
  const work: Array<Promise<unknown>> = [];
  vi.spyOn(state, "waitUntil").mockImplementation((task) => {
    work.push(task);
  });
  const report = () =>
    control.reportAgentState(owner, "one", {
      status: "idle",
      pendingApprovals: 0,
      sandbox: false,
      usageCost: 0,
      usageInput: 0,
      usageOutput: 0,
      updatedAt: 100,
    });
  report();
  await Promise.all(work);
  calls.mockClear();
  report();
  expect(
    calls.mock.calls.filter(([query]) => /credentials|github_reads|cloudflare_reads/.test(query)),
  ).toEqual([]);
  control.putCredential(owner, "github", { type: "api_key", key: "test" });
  calls.mockClear();
  report();
  await Promise.all(work);
  expect(calls.mock.calls.some(([query]) => query.includes("github_reads"))).toBe(true);
});

it("checks route access from the latest record without decoding or sending the rest of the chat", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const { sql } = state.storage;
  sql.exec(
    `INSERT INTO agents(id, owner, name, model, task, created_at, sharing, asks, target,status) VALUES('one','ada','Example','test','A task',1,'prompt','[]','runner:mac','running')`,
  );
  const route = control.agentForRoute(owner, "one");
  expect(route).toMatchObject({
    id: "one",
    owner,
    sharing: "prompt",
    needsYou: "question",
    target: "runner:mac",
  });
  expect(control.agent(owner, "one")).toMatchObject(route ?? {});
  expect(route).not.toHaveProperty("task");
  expect(control.agentForRoute("bob", "one")).toBeUndefined();
  sql.exec(
    "UPDATE agents SET sharing = NULL, asks = NULL, plan = 'not route data', archived_at = 9",
  );
  const archived = control.agentForRoute(owner, "one");
  expect(archived).not.toHaveProperty("sharing");
  expect(archived).not.toHaveProperty("needsYou");
  expect(archived?.archivedAt).toBe(9);
  expect(control.agentForRoute(owner, "one", true)?.noImageCache).toBeUndefined();
  control.disableImageCache("one");
  expect(new Control(state, env).agentForRoute(owner, "one", true)?.noImageCache).toBe(true);
  expect(control.agentForRoute(owner, "one")).toEqual(archived);
});
