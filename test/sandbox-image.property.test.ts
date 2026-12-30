import { rejects } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import { SqlImageStore } from "../src/images.ts";
import type { ColdImages, ChunkKey } from "../src/images.ts";
import { chunkStorage, gather } from "./image-storage.ts";
import { fc } from "./property.ts";

const image = fc
  .tuple(fc.uint8Array({ minLength: 1, maxLength: 120 }), fc.constantFrom("", "", "QQ", "\n", "-_"))
  .map(([bytes, end]) => Buffer.from(bytes).toString("base64") + end);
const all = { count: 0, size: 0 };

function bucket(width: number) {
  const objects = new Map<string, Buffer>();
  const cold: ColdImages = {
    key: () => String(objects.size),
    async put(key, length, body) {
      const data = Buffer.concat(await gather(body));
      expect(data.length).toBe(length);
      objects.set(key, data);
    },
    async get(key, start, length) {
      const bytes = objects.get(key)?.subarray(start, start + length);
      if (!bytes) {
        return undefined;
      }
      return new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += width) {
            controller.enqueue(bytes.subarray(i, i + width));
          }
          controller.close();
        },
      });
    },
  };
  return cold;
}

async function read(store: SqlImageStore, id: string) {
  return (await gather(store.read(id))).join("");
}

it("packs old text across lost cursors, then reads every image unchanged from R2 and back locally", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(image, { minLength: 1, maxLength: 10 }),
      fc.integer({ min: 1, max: 5 }),
      fc.array(fc.boolean()),
      fc.integer({ min: 1, max: 50 }),
      async (images, limit, lose, width) => {
        const { database, storage } = chunkStorage();
        try {
          const cold = bucket(width);
          let store = new SqlImageStore(storage, cold);
          for (const [n, data] of images.entries()) {
            storage.sql.exec("INSERT INTO image_chunks VALUES (?,0,?)", String(n), data);
          }
          let after: ChunkKey | undefined;
          for (let i = 0; ; i++) {
            expect(i).toBeLessThanOrEqual(lose.length + images.length);
            const next = store.pack(limit, after);
            if (!next) {
              break;
            }
            if (lose[i]) {
              store = new SqlImageStore(storage, cold);
            } else {
              after = next;
            }
          }
          expect(
            database
              .prepare(
                "SELECT image_id FROM image_chunks WHERE typeof(data)='text' ORDER BY image_id",
              )
              .all(),
          ).toEqual(
            images.flatMap((data, n) =>
              Buffer.from(data, "base64").toString("base64") === data
                ? []
                : [{ image_id: String(n) }],
            ),
          );
          await store.register(
            (async function* () {
              yield* [];
            })(),
            all,
          );
          await store.cool(all, true);
          expect(store.holdsAny()).toBe(false);
          store = new SqlImageStore(storage, cold);
          for (const [n, data] of images.entries()) {
            expect(await read(store, String(n))).toBe(data);
          }
          await store.warm(images.map((_, n) => String(n)).reverse());
          const local = new SqlImageStore(storage);
          for (const [n, data] of images.entries()) {
            expect(await read(local, String(n))).toBe(data);
          }
        } finally {
          database.close();
        }
      },
    ),
  );
});

it("does not evict images saved or carried while a cold upload finishes, even if its first attempt failed", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(image, fc.constantFrom("save", "carry", "none")), {
        minLength: 1,
        maxLength: 8,
      }),
      fc.boolean(),
      async (rows, fail) => {
        const { database, storage } = chunkStorage();
        try {
          const cold = bucket(11);
          const store = new SqlImageStore(storage, cold);
          for (const [n, [data]] of rows.entries()) {
            store.save(String(n), data);
          }
          const put = cold.put;
          cold.put = async (...args) => {
            await put(...args);
            if (fail) {
              fail = false;
              throw new Error("lost reply");
            }
            for (const [n, [data, action]] of rows.entries()) {
              if (action === "save") {
                store.save(String(n), data);
              }
            }
            store.carried(
              rows.flatMap(([, action], n) => (action === "carry" ? [String(n)] : [])),
              false,
            );
          };
          if (fail) {
            await rejects(store.cool(all, true), /lost reply/);
          }
          await store.cool(all, true);
          expect(
            database.prepare("SELECT image_id FROM image_chunks ORDER BY image_id").all(),
          ).toEqual(
            rows.flatMap(([, action], n) => (action === "none" ? [] : [{ image_id: String(n) }])),
          );
          for (const [n, [data]] of rows.entries()) {
            expect(await read(store, String(n))).toBe(data);
          }
        } finally {
          database.close();
        }
      },
    ),
  );
});

it("a successful warm leaves a complete local image even when overlapping requests lose their R2 read", async () => {
  await fc.assert(
    fc.asyncProperty(
      image,
      fc.integer({ min: 1, max: 4 }),
      fc.boolean(),
      fc.boolean(),
      async (data, overlaps, missing, resave) => {
        const { database, storage } = chunkStorage();
        try {
          const cold = bucket(13);
          const store = new SqlImageStore(storage, cold);
          store.save("a", data);
          await store.cool(all, true);
          const get = cold.get;
          const interrupted = async () =>
            missing
              ? undefined
              : new ReadableStream<Uint8Array>({
                  start(c) {
                    c.close();
                  },
                });
          cold.get = interrupted;
          await rejects(store.warm(["a"]), missing ? /R2 lacks/ : /R2 gave/);
          cold.get = get;
          const pending: Array<Promise<unknown>> = [];
          const exec = storage.sql.exec;
          storage.sql.exec = (query, ...values) => {
            const result = exec(query, ...values);
            if (query.includes("INSERT OR REPLACE INTO image_chunks") && pending.length === 0) {
              queueMicrotask(() => {
                cold.get = interrupted;
                for (let i = 0; i < overlaps; i++) {
                  pending.push(store.warm(["a"]));
                }
                if (resave) {
                  pending.push(store.cool(all, true));
                  store.save("a", data);
                }
              });
            }
            return result;
          };
          await store.warm(["a"]);
          expect(pending.length).toBe(overlaps + Number(resave));
          await Promise.all(pending);
          expect(await read(new SqlImageStore(storage), "a")).toBe(data);
        } finally {
          database.close();
        }
      },
    ),
  );
});
