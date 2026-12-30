import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Agent } from "./node-worker.ts";
import { Control, fake, nodeState, objects } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", PORTAL_DOMAIN: "" });
const DAY = 86_400_000;

beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

function setUp() {
  const state = nodeState("control");
  const work: Array<Promise<unknown>> = [];
  vi.spyOn(state, "waitUntil").mockImplementation((task) => void work.push(task));
  const control = new Control(state, env);
  const { sql } = state.storage;
  const add = (id: string, quietDays: number, isArchived = false) => {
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
    const worked = Date.now() - quietDays * DAY;
    sql.exec(
      "UPDATE agents SET parent_id = 'root', updated_at = ?, seen_at = ?, archived_at = ? WHERE id = ?",
      worked,
      Date.now(),
      isArchived ? worked : null,
      id,
    );
  };
  const calls: Array<string> = [];
  const during = new Map<string, () => boolean>();
  objects.Agent.getByName.mockImplementation((id) =>
    fake<Agent>({
      coolImages: async () => {
        calls.push(`cool ${id}`);
        return false;
      },
      deleteBackups: async () => {
        calls.push(`delete ${id}`);
        return during.get(id)?.() ?? true;
      },
      keepLatestBackup: async () => true,
    }),
  );
  const look = async () => {
    calls.length = 0;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await control.pageList(owner);
    await Promise.all(work);
    return [...calls];
  };
  return { add, during, look, sql };
}

it("deletes quiet helpers' backups once, and cools the images of those archived", async () => {
  const { add, look, sql } = setUp();
  add("listed", 5);
  add("archived", 4, true);
  add("recent", 2);
  expect(await look()).toEqual(["delete listed", "cool archived", "delete archived"]);
  expect(await look()).toEqual([]);
  sql.exec("UPDATE agents SET archived_at = ? WHERE id = 'listed'", Date.now());
  expect(await look()).toEqual([]);
  sql.exec("UPDATE agents SET archived_at = ?", Date.now() - 8 * DAY);
  sql.exec("UPDATE agents SET backups_deleted_at = ?", Date.now() - 9 * DAY);
  sql.exec("UPDATE agents SET updated_at = ?", Date.now() - 10 * DAY);
  expect((await look()).filter((call) => call.startsWith("cool"))).toHaveLength(3);
});

it("passes over a helper given work meanwhile, and one that fails holds up none", async () => {
  const { add, during, look, sql } = setUp();
  add("fails", 6);
  add("first", 5);
  add("busy", 4);
  add("last", 3.5);
  during.set("fails", () => {
    throw new Error("R2 is down");
  });
  during.set("first", () => {
    sql.exec("UPDATE agents SET updated_at = ? WHERE id = 'busy'", Date.now());
    return true;
  });
  expect(await look()).toEqual(["delete fails", "delete first", "delete last"]);
  during.set("fails", () => false);
  expect(await look()).toEqual(["delete fails"]);
  during.delete("fails");
  expect(await look()).toEqual(["delete fails"]);
  expect(await look()).toEqual([]);
});
