// The patch of pi-durable in patches/pi-durable-partial-flag-indexes.ts: it applies to the installed version, the tests
// load it, a database with the full indexes gets partial ones when it next opens, and the scans of a set flag use them.
// pi-durable's storage conformance cases run with it in test/pi-durable-narrow-upsert.test.ts.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { patchMigrations } from "../patches/pi-durable-partial-flag-indexes";

const installedMigrations = join(
  dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-durable")),
  "storage/sqlite/migrations.js",
);
const FLAGS = { tasks_by_abort_requested: "abort_requested", tasks_by_background: "background" };

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "partial-flag-indexes-"));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

function flagIndexes(file: string): Record<string, string> {
  const db = new DatabaseSync(file);
  try {
    const rows = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name IN (?, ?)")
      .all(...Object.keys(FLAGS));
    return Object.fromEntries(rows.map((row) => [String(row["name"]), String(row["sql"])]));
  } finally {
    db.close();
  }
}

async function open(file: string): Promise<void> {
  const storage = await openNodeSqliteStorage(file);
  await storage.close(context);
}

describe("pi-durable's partial task flag indexes", () => {
  it("applies to the installed pi-durable", async () => {
    const patched = patchMigrations(await readFile(installedMigrations, "utf8"));
    expect(patched).toContain("await partialFlagIndexes(database, schema);");
  });

  it("is what the tests load, and turns the full indexes of an existing database into partial ones", async () => {
    const file = join(folder, "existing.sqlite");
    await open(file);
    for (const [index, column] of Object.entries(FLAGS)) {
      expect(flagIndexes(file)[index]).toMatch(new RegExp(`WHERE ${column} = 1$`));
    }
    const db = new DatabaseSync(file);
    for (const [index, column] of Object.entries(FLAGS)) {
      db.exec(`DROP INDEX ${index}`);
      db.exec(`CREATE INDEX ${index} ON tasks (${column}, id)`);
    }
    db.close();
    expect(Object.values(flagIndexes(file)).some((sql) => sql.includes("WHERE"))).toBe(false);
    await open(file);
    const partial = flagIndexes(file);
    for (const [index, column] of Object.entries(FLAGS)) {
      expect(partial[index]).toBe(
        `CREATE INDEX ${index} ON tasks (${column}, id) WHERE ${column} = 1`,
      );
    }
    await open(file);
    expect(flagIndexes(file)).toEqual(partial);
  });

  it("serves scans of a set flag, and scans of a clear one find the same tasks as before", async () => {
    const file = join(folder, "scans.sqlite");
    await open(file);
    const db = new DatabaseSync(file);
    try {
      const insert = db.prepare(
        "INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (?, 1, 'tool', 'terminal', ?, ?, '{}')",
      );
      for (let id = 1; id <= 40; id += 1) {
        insert.run(id, id % 10 === 0 ? 1 : 0, id % 4 === 0 ? 1 : 0);
      }
      for (const [index, column] of Object.entries(FLAGS)) {
        const scan = `SELECT record FROM tasks WHERE id > ? AND status = ? AND ${column} = ? ORDER BY id ASC LIMIT ?`;
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${scan}`)
          .all(0, "terminal", 1, 10)
          .map((row) => String(row["detail"]));
        expect(plan.join("\n")).toContain(`USING INDEX ${index}`);
        expect(db.prepare(scan).all(0, "terminal", 1, 100)).toHaveLength(
          column === "background" ? 10 : 4,
        );
        expect(db.prepare(scan).all(0, "terminal", 0, 100)).toHaveLength(
          column === "background" ? 30 : 36,
        );
      }
    } finally {
      db.close();
    }
  });
});
