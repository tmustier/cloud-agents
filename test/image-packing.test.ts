import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vite-plus/test";
import { ImagePacking } from "../src/image-packing.ts";
import { SqlImageStore } from "../src/images.ts";
import type { ChunkKey } from "../src/images.ts";
import { nodeSql } from "./node-sql.ts";

vi.mock("agents/lifecycle", () => ({ LifecycleCapability: class {} }));

type Value = string | number | null | Uint8Array;

/** Node's SQLite with blobs, as a Durable Object's storage offers it to the image store. */
function chunkStorage() {
  const database = new DatabaseSync(":memory:");
  return {
    database,
    storage: {
      sql: {
        exec(query: string, ...bindings: Array<Value | ArrayBuffer>) {
          const values = bindings.map((value) =>
            typeof value === "object" && value !== null && !ArrayBuffer.isView(value)
              ? new Uint8Array(value)
              : value,
          );
          const statement = database.prepare(query);
          if (statement.columns().length === 0) {
            statement.run(...values);
            return { toArray: () => [] };
          }
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- node:sqlite answers rows of these values.
          const rows = statement.all(...values) as Array<Record<string, Value>>;
          return { toArray: () => rows };
        },
      },
      transactionSync: <T>(closure: () => T): T => closure(),
    },
  };
}

/** Base64 of `size` bytes that differ from piece to piece. */
function base64Of(size: number, seed: number): string {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    bytes[i] = (i * 31 + seed) % 256;
  }
  return Buffer.from(bytes).toString("base64");
}

const types = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT typeof(data) AS type, count(*) AS n FROM image_chunks GROUP BY type ORDER BY type",
    )
    .all();

describe("SqlImageStore", () => {
  it("keeps new images as bytes and gives back the same base64", () => {
    const { database, storage } = chunkStorage();
    const store = new SqlImageStore(storage);
    const data = base64Of(2_000_000, 1);
    store.save("a", data);
    expect([...store.read("a")].join("")).toBe(data);
    expect(types(database)).toEqual([{ type: "blob", n: 3 }]);
  });

  it("keeps base64 that its bytes would not give back as text", () => {
    const { database, storage } = chunkStorage();
    const store = new SqlImageStore(storage);
    store.save("odd", "QQ");
    expect([...store.read("odd")].join("")).toBe("QQ");
    expect(types(database)).toEqual([{ type: "text", n: 1 }]);
  });

  it("packs pieces kept as text before, a batch at a time, and reads them the same", () => {
    const { database, storage } = chunkStorage();
    const store = new SqlImageStore(storage);
    const images = new Map([0, 1, 2].map((n) => [`old${n}`, base64Of(1_600_000, n)]));
    for (const [id, data] of images) {
      for (let seq = 0; seq * 1_000_000 < data.length; seq++) {
        storage.sql.exec(
          "INSERT INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
          id,
          seq,
          data.slice(seq * 1_000_000, (seq + 1) * 1_000_000),
        );
      }
    }
    storage.sql.exec("INSERT INTO image_chunks (image_id, seq, data) VALUES ('odd', 0, 'QQ')");
    expect(types(database)).toEqual([{ type: "text", n: 10 }]);

    const cursors: Array<ChunkKey | undefined> = [];
    let after: ChunkKey | undefined;
    do {
      after = store.pack(4, after);
      cursors.push(after);
    } while (after !== undefined);

    expect(cursors).toEqual([{ imageId: "old0", seq: 2 }, { imageId: "old2", seq: 0 }, undefined]);
    expect(types(database)).toEqual([
      { type: "blob", n: 9 },
      { type: "text", n: 1 },
    ]);
    for (const [id, data] of images) {
      expect([...store.read(id)].join("")).toBe(data);
    }
    expect([...store.read("odd")].join("")).toBe("QQ");
  });
});

describe("ImagePacking", () => {
  it("goes through every agent once, past one that fails", async () => {
    const sql = nodeSql();
    sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY)");
    for (const id of ["c", "a", "b"]) {
      sql.exec("INSERT INTO agents (id) VALUES (?)", id);
    }
    const kept = new Map<string, unknown>();
    const kv = {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
      get: <T>(key: string) => kept.get(key) as T | undefined,
      put: (key: string, value: unknown) => {
        kept.set(key, value);
      },
    };
    const calls: Array<string> = [];
    const packing = new ImagePacking(sql, kv, {
      pack: async (agentId, _limit, after) => {
        calls.push(`${agentId}:${after?.seq ?? "-"}`);
        if (agentId === "b") {
          throw new Error("gone");
        }
        return agentId === "a" && after === null ? { imageId: "x", seq: 5 } : null;
      },
    });

    const outcomes = [];
    for (let outcome = await packing.onJob(); ; outcome = await packing.onJob()) {
      outcomes.push(outcome);
      if (outcome === undefined) {
        break;
      }
    }

    expect(calls).toEqual(["a:-", "a:5", "b:-", "c:-"]);
    expect(outcomes).toEqual(["yield", "yield", "yield", undefined]);
    expect(kept.get("imagePacking")).toBe("done");
    expect(await packing.onJob()).toBeUndefined();
    expect(calls).toHaveLength(4);
  });
});
