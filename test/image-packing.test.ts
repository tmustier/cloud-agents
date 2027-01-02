import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vite-plus/test";
import { ImageCooling } from "../src/image-cooling.ts";
import { ImagePacking } from "../src/image-packing.ts";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { expandBody, SqlImageStore, storedBlock, withoutRange } from "../src/images.ts";
import type { ChunkKey, ColdImages } from "../src/images.ts";
import { chunkStorage, gather } from "./image-storage.ts";
import { nodeSql } from "./node-sql.ts";

vi.mock("agents/lifecycle", () => ({ LifecycleCapability: class {} }));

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
  it("keeps new images as bytes and gives back the same base64", async () => {
    const { database, storage } = chunkStorage();
    const store = new SqlImageStore(storage);
    const data = base64Of(2_000_000, 1);
    store.save("a", data);
    expect((await gather(store.read("a"))).join("")).toBe(data);
    expect(types(database)).toEqual([{ type: "blob", n: 3 }]);
  });

  it("keeps base64 that its bytes would not give back as text", async () => {
    const { database, storage } = chunkStorage();
    const store = new SqlImageStore(storage);
    store.save("odd", "QQ");
    expect((await gather(store.read("odd"))).join("")).toBe("QQ");
    expect(types(database)).toEqual([{ type: "text", n: 1 }]);
  });

  it("packs pieces kept as text before, a batch at a time, and reads them the same", async () => {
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
      expect((await gather(store.read(id))).join("")).toBe(data);
    }
    expect((await gather(store.read("odd"))).join("")).toBe("QQ");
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

/** R2 as `ColdImages` sees it, with the objects and the reads it was asked for. */
function coldBucket() {
  const objects = new Map<string, Uint8Array>();
  const reads: Array<string> = [];
  let made = 0;
  const cold: ColdImages = {
    key: () => `images/agent/${made++}`,
    async put(key, length, body) {
      const parts: Array<Uint8Array> = [];
      for await (const part of body) {
        parts.push(part);
      }
      const bytes = Buffer.concat(parts);
      expect(bytes.length).toBe(length);
      objects.set(key, new Uint8Array(bytes));
    },
    async erase(key, start, length) {
      const bytes = objects.get(key);
      if (bytes) {
        const body = await this.get(key, 0, bytes.length);
        if (body) {
          await this.put(key, bytes.length, withoutRange(body, start, length));
        }
      }
    },
    async get(key, start, length) {
      reads.push(`${key}@${start}+${length}`);
      const bytes = objects.get(key)?.subarray(start, start + length);
      if (bytes === undefined) {
        return undefined;
      }
      // R2 answers in parts of its own sizes.
      return new ReadableStream({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 300_001) {
            controller.enqueue(bytes.subarray(at, at + 300_001));
          }
          controller.close();
        },
      });
    },
  };
  return { cold, objects, reads };
}

const whole = async (store: SqlImageStore, id: string) => (await gather(store.read(id))).join("");
const hot = (database: DatabaseSync) =>
  database
    .prepare("SELECT DISTINCT image_id AS id FROM image_chunks ORDER BY image_id")
    .all()
    .map(({ id }) => id);

describe("images no request will send again", () => {
  const keepTwo = { count: 2, size: 100_000_000 };

  it("erases a picture from both stores, even across several pieces in a bundle, leaving its neighbours intact", async () => {
    const { database, storage } = chunkStorage();
    const { cold, objects } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const data = base64Of(950_000, 8);
    store.save("first", "YQ==");
    store.save("target", data);
    store.save("last", "Yw==");
    await store.cool({ count: 0, size: 0 }, true);
    await store.warm(["target"]);
    expect(hot(database)).toEqual(["target"]);
    await store.remove("target", "note");
    const reopened = new SqlImageStore(storage, cold);
    reopened.save("target", data);
    expect(reopened.removal("target")).toBe("note");
    expect(hot(database)).toEqual([]);
    expect(await whole(reopened, "target")).toBe("");
    expect(await whole(reopened, "first")).toBe("YQ==");
    expect(await whole(reopened, "last")).toBe("Yw==");
    const bytes = [...objects.values()][0];
    expect(bytes?.subarray(1, -1).every((value) => value === 0)).toBe(true);
  });

  it("go to R2 together, read back the same, and leave only the newest in SQLite", async () => {
    const { database, storage } = chunkStorage();
    const { cold, objects } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const images = new Map([0, 1, 2, 3, 4].map((n) => [`i${n}`, base64Of(1_100_000 + n, n)]));
    for (const [id, data] of images) {
      store.save(id, data);
    }
    store.save("i0", images.get("i0") ?? "");

    expect(await store.cool(keepTwo, false)).toBe(false);
    expect(objects.size).toBe(0);
    expect(await store.cool(keepTwo, true)).toBe(false);

    expect(hot(database)).toEqual(["i0", "i4"]);
    expect([...objects.values()].map(({ length }) => length)).toEqual([3_300_006]);
    for (const [id, data] of images) {
      expect(await whole(store, id)).toBe(data);
    }
    expect(await store.cool({ count: 0, size: 0 }, true)).toBe(false);
    expect(hot(database)).toEqual([]);
    expect(objects.size).toBe(2);
    for (const [id, data] of images) {
      expect(await whole(store, id)).toBe(data);
    }
  });

  it("go once a request has left out 16 MB of them, a batch at a time, and all when asked", async () => {
    const { database, storage } = chunkStorage();
    const { cold, objects } = coldBucket();
    const work: Array<Promise<unknown>> = [];
    const store = new SqlImageStore(storage, cold, (done) => work.push(done));
    const ids = Array.from({ length: 30 }, (_, n) => `i${String(n).padStart(2, "0")}`);
    for (const [n, id] of ids.entries()) {
      store.save(id, base64Of(1_500_000, n));
    }
    await Promise.all(work);
    expect(objects.size).toBe(0);

    store.carried(ids.slice(-2));
    store.save("after", base64Of(10, 99));
    await Promise.all(work);
    expect([...objects.values()].map(({ length }) => length / 1_500_000)).toEqual([8, 8, 8]);
    expect(hot(database)).toEqual(["after", "i24", "i25", "i26", "i27", "i28", "i29"]);

    store.carried(["after"]);
    await Promise.all(work);
    expect(objects.size).toBe(3);
    expect(await store.cool({ count: 600, size: 90_000_000 }, true)).toBe(false);
    expect(hot(database)).toEqual(["after"]);
    expect([...objects.values()].map(({ length }) => length / 1_500_000)).toEqual([8, 8, 8, 6]);
    expect(await whole(store, "i00")).toBe(base64Of(1_500_000, 0));
    expect(await whole(store, "i29")).toBe(base64Of(1_500_000, 29));
  });

  it("come back for a request, and stay while it is among the newest", async () => {
    const { database, storage } = chunkStorage();
    const { cold, reads } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const data = ["a", "b", "c"].map((id, n) => [id, base64Of(2_000_000, n)] as const);
    for (const [id, image] of data) {
      store.save(id, image);
    }
    await store.cool({ count: 1, size: 100_000_000 }, true);
    expect(hot(database)).toEqual(["c"]);

    await store.warm(["a", "c", "a"]);
    expect(reads).toEqual(["images/agent/0@0+2000000"]);
    expect(hot(database)).toEqual(["a", "c"]);
    expect(types(database)).toEqual([{ type: "blob", n: 6 }]);
    reads.length = 0;
    expect(await whole(store, "a")).toBe(data[0]?.[1]);
    expect(reads).toEqual([]);

    await store.cool({ count: 1, size: 100_000_000 }, true);
    expect(hot(database)).toEqual(["a"]);
    expect(reads).toEqual([]);
  });

  it("fail, and stay in R2 alone, when R2 lost them or gives too little", async () => {
    const { database, storage } = chunkStorage();
    const { cold, objects } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const data = base64Of(2_600_000, 3);
    store.save("a", data);
    store.save("b", base64Of(10, 4));
    await store.cool({ count: 1, size: 100_000_000 }, true);
    const [key] = objects.keys();
    const stored = key === undefined ? undefined : objects.get(key);
    if (key === undefined || stored === undefined) {
      throw new Error("nothing went to R2");
    }
    // A piece left by an earlier attempt that was cut off.
    storage.sql.exec(
      "INSERT INTO image_chunks (image_id, seq, data) VALUES ('a', 3, ?)",
      new Uint8Array(10),
    );

    objects.set(key, stored.subarray(0, 2_400_000));
    await expect(store.warm(["a"])).rejects.toThrow("R2 gave 2400000 of 2600000 bytes");
    expect(hot(database)).toEqual(["b"]);
    await expect(whole(store, "a")).rejects.toThrow("R2 gave");

    objects.delete(key);
    await expect(store.warm(["a"])).rejects.toThrow(`R2 lacks object ${key}`);
    expect(hot(database)).toEqual(["b"]);

    objects.set(key, stored);
    await store.warm(["a"]);
    expect(hot(database)).toEqual(["a", "b"]);
    expect(await whole(store, "a")).toBe(data);
  });

  it("fail to come back for a request that names an image never stored, before it is sent", async () => {
    const { storage } = chunkStorage();
    const store = new SqlImageStore(storage, coldBucket().cold);
    store.save("a", base64Of(30, 1));
    await store.warm(["a"]);
    await expect(store.warm(["a", "f".repeat(16)])).rejects.toThrow(
      `No stored image ${"f".repeat(16)}`,
    );
  });

  it("are read on from R2 when they go there while being read", async () => {
    const { storage } = chunkStorage();
    const { cold } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const data = base64Of(2_600_000, 3);
    store.save("a", data);
    store.save("b", base64Of(10, 4));
    const pieces = store.read("a")[Symbol.asyncIterator]();
    const first = await pieces.next();
    await store.cool({ count: 1, size: 100_000_000 }, true);
    const rest: Array<string> = [];
    for (let next = await pieces.next(); next.done !== true; next = await pieces.next()) {
      rest.push(next.value);
    }
    expect([first.value, ...rest].join("")).toBe(data);
    expect(rest.every((piece) => piece.length <= 1_000_000)).toBe(true);
  });

  it("keep base64 that its bytes would not give back as that text", async () => {
    const { storage } = chunkStorage();
    const { cold, objects } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const odd = `${base64Of(1_500_000, 5)}QQ`;
    store.save("odd", odd);
    store.save("new", base64Of(10, 6));
    await store.cool({ count: 1, size: 100_000_000 }, true);
    expect([...objects.values()].map(({ length }) => length)).toEqual([odd.length]);
    expect(await whole(store, "odd")).toBe(odd);
    await store.warm(["odd"]);
    expect(await whole(store, "odd")).toBe(odd);
  });

  it("from before are put in the order the transcript last showed them", async () => {
    const { database, storage } = chunkStorage();
    const { cold } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const old = new Map(["a", "b", "c", "d"].map((id, n) => [id.repeat(16), base64Of(800_000, n)]));
    for (const [id, data] of old) {
      for (let seq = 0; seq * 1_000_000 < data.length; seq++) {
        storage.sql.exec(
          "INSERT INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
          id,
          seq,
          data.slice(seq * 1_000_000, (seq + 1) * 1_000_000),
        );
      }
    }
    const ref = (id: string) => ({
      type: "image" as const,
      mimeType: "image/png",
      data: `stored:${id.repeat(16)}:${old.get(id.repeat(16))?.length}`,
    });
    const entry = (...ids: Array<string>) => ({
      model: [{ role: "user" as const, content: ids.map(ref), timestamp: 0 }],
    });
    // Newest first: "a" was shown again last, after "c" and "d".
    async function* recent() {
      yield entry("a");
      yield entry("c", "d");
      yield entry("a", "b");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the store reads only `model`.
    const entries = recent() as AsyncIterable<EntryRecord>;
    expect(await store.register(entries, { count: 2, size: 100_000_000 })).toBe(true);
    expect(await store.register(entries, { count: 2, size: 100_000_000 })).toBe(false);
    store.save("e".repeat(16), base64Of(10, 9));
    await store.cool({ count: 3, size: 100_000_000 }, true);
    expect(hot(database)).toEqual(["a", "d", "e"].map((id) => id.repeat(16)));
    for (const [id, data] of old) {
      expect(await whole(store, id)).toBe(data);
    }
  });
});

describe("an agent that runs the new code", () => {
  it("places the images it kept from before by itself, once it saves one", async () => {
    const { database, storage } = chunkStorage();
    const { cold } = coldBucket();
    storage.sql.exec(
      `CREATE TABLE image_chunks (
         image_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (image_id, seq)
       ) WITHOUT ROWID`,
    );
    storage.sql.exec(
      "INSERT INTO image_chunks (image_id, seq, data) VALUES (?, 0, ?)",
      "a".repeat(16),
      new Uint8Array(Buffer.from(base64Of(300, 1), "base64")),
    );
    const work: Array<Promise<unknown>> = [];
    let scans = 0;
    async function* entries(): AsyncIterable<EntryRecord> {
      scans++;
      yield* [];
    }
    const store = new SqlImageStore(storage, cold, (done) => work.push(done), entries);
    store.save("b".repeat(16), base64Of(30, 2));
    await Promise.all(work);
    store.save("c".repeat(16), base64Of(30, 3));
    await Promise.all(work);
    expect(scans).toBe(1);
    expect(
      database.prepare("SELECT image_id AS id, size FROM stored_images ORDER BY id").all(),
    ).toEqual([
      { id: "a".repeat(16), size: 400 },
      { id: "b".repeat(16), size: 40 },
      { id: "c".repeat(16), size: 40 },
    ]);
  });
});

describe("a request whose images went to R2", () => {
  it("brings them back and sends them whole", async () => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor(_length: number) {
          super();
        }
      },
    );
    const { database, storage } = chunkStorage();
    const { cold } = coldBucket();
    const store = new SqlImageStore(storage, cold);
    const image = `iVBORw0KGgo${base64Of(1_200_000, 7)}`;
    const block = storedBlock({ type: "image", mimeType: "image/png", data: image }, store);
    store.save("newer", base64Of(10, 8));
    await store.cool({ count: 1, size: 100_000_000 }, true);
    expect(hot(database)).toEqual(["newer"]);

    const body = JSON.stringify({
      source: { type: "base64", media_type: "image/png", data: block.data },
    });
    const { length, chunks, ids } = expandBody(body, store);
    await store.warm(ids);
    const sent = Buffer.concat(await gather(chunks)).toString();
    expect(sent.length).toBe(length);
    expect(sent).toContain(image);
    expect(hot(database)).toHaveLength(2);
  });
});

describe("ImagePacking after images went to R2", () => {
  it("waits until they did", async () => {
    const sql = nodeSql();
    sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY)");
    sql.exec("INSERT INTO agents (id) VALUES ('a')");
    const kept = new Map<string, unknown>();
    const kv = {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
      get: <T>(key: string) => kept.get(key) as T | undefined,
      put: (key: string, value: unknown) => {
        kept.set(key, value);
      },
    };
    let isReady = false;
    const pack = vi.fn(async () => null);
    const packing = new ImagePacking(sql, kv, { pack }, () => isReady);
    expect(await packing.onJob()).toMatchObject({ rescheduleAt: expect.any(Number) });
    expect(pack).not.toHaveBeenCalled();
    isReady = true;
    expect(await packing.onJob()).toBeUndefined();
    expect(pack).toHaveBeenCalledTimes(1);
  });
});

describe("ImageCooling", () => {
  it("goes through every agent until each has moved all it can, all of one archived long ago, and tries one that fails again later", async () => {
    const sql = nodeSql();
    sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, archived_at INTEGER)");
    const now = 100 * 24 * 3_600_000;
    for (const [id, archived] of [
      ["c", null],
      ["a", now - 1000],
      ["b", now - 8 * 24 * 3_600_000],
    ] as const) {
      sql.exec("INSERT INTO agents (id, archived_at) VALUES (?, ?)", id, archived);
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
    let batches = 2;
    const cooling = new ImageCooling(
      sql,
      kv,
      {
        cool: async (agentId, all) => {
          calls.push(`${agentId}${all ? ":all" : ""}`);
          if (agentId === "c") {
            throw new Error("gone");
          }
          return agentId === "a" && --batches > 0;
        },
      },
      () => now,
    );
    const outcomes = [];
    for (let outcome = await cooling.onJob(); ; outcome = await cooling.onJob()) {
      outcomes.push(outcome);
      if (outcome === undefined) {
        break;
      }
    }
    expect(calls).toEqual(["a", "a", "b:all", "c", "c", "c"]);
    const later = { rescheduleAt: now + 30 * 60_000 };
    expect(outcomes).toEqual(["yield", "yield", "yield", later, later, undefined]);
    expect(kept.get("imageCooling")).toBe("done");
    expect(await cooling.onJob()).toBeUndefined();
  });
});
