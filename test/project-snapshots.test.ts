import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { ProjectSnapshots } from "../src/project-snapshots.ts";
import type { ProjectSnapshot } from "../src/project-snapshots.ts";

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for the object's database.
  return parts as T;
}

function setUp() {
  const database = new DatabaseSync(":memory:");
  const sql = {
    exec: (query: string, ...values: Array<string>) => {
      const rows = database.prepare(query).all(...values);
      const { changes } = database.prepare("SELECT changes() AS changes").get() ?? {};
      return { toArray: () => rows, rowsWritten: Number(changes) };
    },
  };
  const snapshots = new ProjectSnapshots(fake(sql));
  const rows = () => database.prepare("SELECT repo FROM project_snapshots").all().length;
  return { snapshots, rows };
}

const hours = (count: number) => Date.now() - count * 60 * 60_000;
const of = (repo: string, branch: string, begunAt: number): ProjectSnapshot => ({
  repo,
  branch,
  image: "image",
  commit: "abc",
  snapshotId: `${repo}@${branch}`,
  begunAt,
  savedAt: begunAt,
});

it("finds the snapshot of one branch, for its image and for 72 hours", () => {
  const { snapshots, rows } = setUp();
  snapshots.keep(of("me/shop", "main", hours(71)));
  snapshots.keep(of("me/shop", "fix", hours(73)));
  expect(snapshots.find("me/shop", "main", "image")?.snapshotId).toBe("me/shop@main");
  expect(snapshots.find("me/shop", "main", "newer image")).toBeUndefined();
  expect(snapshots.find("me/shop", "fix", "image")).toBeUndefined();
  expect(snapshots.list()).toHaveLength(1);

  snapshots.keep(of("me/other", "main", hours(0)));
  expect(rows()).toBe(2);
  expect(snapshots.forget("Me/Shop")).toBe(1);
  expect(snapshots.list()).toHaveLength(1);
  expect(snapshots.forget()).toBe(1);
  expect(snapshots.list()).toEqual([]);
});
