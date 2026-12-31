import type { LifecycleJobContext } from "agents/lifecycle";
import { expect, it, vi } from "vite-plus/test";
import { RunnerWatches } from "../src/runner-watches.ts";
import { nodeSql } from "./node-sql.ts";

const jobs = vi.hoisted(() => new Set<string>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycle = { jobs: { push: async ({ id }: { id: string }) => void jobs.add(id) } };
  },
}));

const due = (id: string): LifecycleJobContext => ({
  job: {
    id,
    capability: "runner-watches",
    fn: "wake",
    time: 0,
    payload: null,
    retry: undefined,
    singleflight: true,
    exclusive: false,
    recoveryLoop: false,
    createdAt: 0,
  },
  attempt: 1,
});

it("sleeps offline without polling, then retries a lost receipt with the same message id", async () => {
  jobs.clear();
  const sql = nodeSql();
  const heard = vi.fn(async (_agent: string, _id: string, _message: string) => {});
  const before = new RunnerWatches(sql, async () => false, heard);
  await before.add("ada", "mac", "first", "write");
  await before.add("ada", "mac", "again", "read");
  expect([...jobs]).toEqual(["first"]);
  jobs.clear();
  expect(await before.onJob(due("first"))).toBeUndefined();
  expect(heard).not.toHaveBeenCalled();
  const after = new RunnerWatches(sql, async () => true, heard);
  await after.check("other");
  expect(jobs.size).toBe(0);
  await after.check("mac");
  expect([...jobs]).toEqual(["first"]);
  heard.mockRejectedValueOnce(new Error("lost receipt"));
  await expect(after.onJob(due("first"))).rejects.toThrow("lost receipt");
  await after.onJob(due("first"));
  await after.onJob(due("first"));
  const wake = ["ada", "first", "Runner mac is online and its helper answers.\nread"];
  expect(heard.mock.calls).toEqual([wake, wake]);
  expect(after.all()).toEqual([]);
});

it("ignores a cancelled watch even if a new one is set while checking the socket", async () => {
  const probe = Promise.withResolvers<boolean>();
  const heard = vi.fn(async () => {});
  const book = new RunnerWatches(nodeSql(), () => probe.promise, heard);
  await book.add("ada", "mac", "old", "write");
  const checking = book.onJob(due("old"));
  book.remove("ada", "runner:mac");
  await book.add("ada", "mac", "new", "read");
  probe.resolve(true);
  await checking;
  expect(heard).not.toHaveBeenCalled();
  expect(book.all()).toMatchObject([{ id: "new" }]);
});
