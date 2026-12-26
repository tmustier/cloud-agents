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
  snapshots.keep(of("me/shop", "main", hours(71)), 0);
  snapshots.keep(of("me/shop", "fix", hours(73)), 0);
  expect(snapshots.find("me/shop", "main", "image").snapshot?.snapshotId).toBe("me/shop@main");
  expect(snapshots.find("me/shop", "main", "newer image")).toEqual({ generation: 0 });
  expect(snapshots.find("me/shop", "fix", "image")).toEqual({ generation: 0 });
  expect(snapshots.list()).toHaveLength(1);

  snapshots.keep(of("me/other", "main", hours(0)), 0);
  expect(rows()).toBe(2);
  expect(snapshots.forget("Me/Shop")).toBe(1);
  expect(snapshots.list()).toHaveLength(1);
  expect(snapshots.forget()).toBe(1);
  expect(snapshots.list()).toEqual([]);
});

it("does not keep what was being set up when its repository was forgotten", () => {
  const { snapshots } = setUp();
  const { generation } = snapshots.find("me/shop", "main", "image");
  const { generation: other } = snapshots.find("me/other", "main", "image");
  snapshots.forget("Me/Shop");
  expect(snapshots.keep(of("me/shop", "main", hours(0)), generation)).toBe(false);
  expect(snapshots.keep(of("me/other", "main", hours(0)), other)).toBe(true);
  snapshots.forget();
  expect(snapshots.keep(of("me/other", "main", hours(0)), other)).toBe(false);
  expect(snapshots.list()).toEqual([]);

  const now = snapshots.find("me/shop", "main", "image").generation;
  expect(snapshots.keep(of("me/shop", "main", hours(0)), now)).toBe(true);
  snapshots.drop({ ...of("me/shop", "main", hours(0)), snapshotId: "one before" });
  expect(snapshots.list()).toHaveLength(1);
  snapshots.drop(of("me/shop", "main", hours(0)));
  expect(snapshots.list()).toEqual([]);
  expect(snapshots.keep(of("me/shop", "main", hours(0)), now)).toBe(true);
});
