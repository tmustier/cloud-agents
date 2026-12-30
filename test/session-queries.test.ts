import { expect, it, vi } from "vite-plus/test";
import { fake, nodeState } from "./node-worker.ts";
import { Sessions } from "../src/sessions-db.ts";
import { SessionQueries, queryDuringRollout } from "../src/session-queries";

const result = { columns: ["n"], rows: [[1]], truncated: false };

it("keeps waiting reads out of a reset database, sharing copies but not broken stubs", async () => {
  const queue = new SessionQueries();
  const events: Array<string> = [];
  const started = Promise.withResolvers<void>();
  const reset = Promise.withResolvers<typeof result>();
  let generation = 0;
  const run = (query: string) =>
    queue.run("ada", query, () => {
      const current = generation;
      return {
        copy(owner) {
          events.push(`copy ${owner}`);
          return Promise.resolve([`missing ${current}`]);
        },
        read(sql) {
          events.push(`read ${current} ${sql}`);
          if (sql === "expensive") {
            started.resolve();
            return reset.promise;
          }
          return Promise.resolve(result);
        },
      };
    });
  const heavy = run("expensive");
  const waiting = run("waiting");
  await started.promise;
  const later = run("later");
  expect(events).toEqual(["copy ada", "read 0 expensive"]);
  generation++;
  reset.reject(new Error("Durable Object exceeded its CPU time limit and was reset."));
  await expect(heavy).rejects.toThrow(/Narrow the time range.*agent_id/);
  await expect(waiting).resolves.toEqual({ ...result, notCopied: ["missing 0"] });
  await expect(later).resolves.toEqual({ ...result, notCopied: ["missing 1"] });
  expect(events).toEqual([
    "copy ada",
    "read 0 expensive",
    "read 1 waiting",
    "copy ada",
    "read 1 later",
  ]);
});

it("reports a failed copy to its batch without reading stale rows, then copies again", async () => {
  const queue = new SessionQueries();
  let copies = 0;
  let reads = 0;
  const run = () =>
    queue.run("ada", "select 1", () => ({
      copy() {
        copies++;
        return copies === 1 ? Promise.reject(new Error("copy failed")) : Promise.resolve([]);
      },
      read() {
        reads++;
        return Promise.resolve(result);
      },
    }));
  await Promise.all([
    expect(run()).rejects.toThrow("copy failed"),
    expect(run()).rejects.toThrow("copy failed"),
  ]);
  expect(reads).toBe(0);
  await expect(run()).resolves.toEqual({ ...result, notCopied: [] });
  expect(copies).toBe(2);
});

const missing = (method: string) =>
  new Error(`The RPC receiver does not implement the method "${method}".`);

it.each(["querySessions", "copy", "read"])(
  "uses the original Sessions RPC if %s is missing",
  async (method) => {
    const control = { querySessions: () => Promise.reject(missing(method)) };
    const answer = { ...result, notCopied: ["busy"] };
    await expect(
      queryDuringRollout("ada", "select 1", control, () => ({
        query(owner, query) {
          expect([owner, query]).toEqual(["ada", "select 1"]);
          return Promise.resolve(answer);
        },
        copy() {
          throw new Error("unexpected copy");
        },
        read() {
          throw new Error("unexpected read");
        },
      })),
    ).resolves.toEqual(answer);
  },
);

it("reads the split Sessions API directly while Control and Sessions are on different releases", async () => {
  const control = { querySessions: () => Promise.reject(missing("querySessions")) };
  const calls: Array<string> = [];
  const answer = await queryDuringRollout("ada", "select 1", control, () => ({
    query: () => Promise.reject(missing("query")),
    copy(owner) {
      calls.push(owner);
      return Promise.resolve(["busy"]);
    },
    read(query) {
      calls.push(query);
      return Promise.resolve(result);
    },
  }));
  expect(calls).toEqual(["ada", "select 1"]);
  expect(answer).toEqual({ ...result, notCopied: ["busy"] });
});

it.each([
  missing("sessionRows"),
  new Error("SQLITE_ERROR"),
  new Error("The sessions query exceeded its CPU time limit."),
])("does not repeat queries after other errors", async (error) => {
  await expect(
    queryDuringRollout("ada", "select 1", { querySessions: () => Promise.reject(error) }, () => {
      throw new Error("unexpected retry");
    }),
  ).rejects.toBe(error);
});

it("says how to sort less when a query runs out of memory", async () => {
  const sorted = new SessionQueries().run("ada", "sorted", () => ({
    copy: async () => [],
    read: async () => {
      throw new Error("out of memory: SQLITE_NOMEM");
    },
  }));
  await expect(sorted).rejects.toThrow(/MATERIALIZED CTE/);
});

it("accepts the RPC sent by an agent still running the pre-queue Worker", async () => {
  const sessions = new Sessions(nodeState("ada"), fake<Env>({}));
  const copy = vi.spyOn(sessions, "copy").mockResolvedValue(["busy"]);
  const read = vi.spyOn(sessions, "read").mockResolvedValue(result);
  expect(await sessions.query("ada", "select 1")).toEqual({ ...result, notCopied: ["busy"] });
  expect(copy).toHaveBeenCalledWith("ada");
  expect(read).toHaveBeenCalledWith("select 1");
});
