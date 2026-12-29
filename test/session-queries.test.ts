import { expect, it } from "vite-plus/test";
import { SessionQueries } from "../src/session-queries";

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
