import { rejects } from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { SqlImageStore, storedBlock, expandBody } from "../src/images";
import type { ColdImages } from "../src/images";
import { nodeSql } from "./node-sql";
import { fc } from "./property";

it("streams exactly the original bytes after saving, moving to R2, interrupted reads, warming and reopening", async () => {
  const data = fc
    .uint8Array({ minLength: 1, maxLength: 256 })
    .map((value) => Buffer.from(value).toString("base64"));
  const move = fc.record({
    kind: fc.constantFrom("carry", "save", "warm", "reopen", "cool"),
    which: fc.nat(),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(data, { minLength: 1, maxLength: 8 }),
      fc.array(move),
      fc.integer({ min: 1, max: 50 }),
      async (images, actions, chunk) => {
        const db = new DatabaseSync(":memory:");
        const storage = { sql: nodeSql(db), transactionSync: <T>(f: () => T) => f() };
        const objects = new Map<string, Buffer>();
        let short = false;
        const cold: ColdImages = {
          key: () => `pebble/${objects.size}`,
          async put(key, length, body) {
            const pieces: Array<Uint8Array> = [];
            for await (const piece of body) {
              pieces.push(piece);
            }
            const bytes = Buffer.concat(pieces);
            expect(bytes.length).toBe(length);
            objects.set(key, bytes);
          },
          async get(key, start, length) {
            const bytes = objects.get(key)?.subarray(start, start + length - Number(short));
            if (!bytes) {
              return undefined;
            }
            return new ReadableStream({
              start(controller) {
                for (let i = 0; i < bytes.length; i += chunk) {
                  controller.enqueue(bytes.subarray(i, i + chunk));
                }
                controller.close();
              },
            });
          },
        };
        try {
          const open = () => new SqlImageStore(storage, cold);
          let store = open();
          const originals = images.map((data) => ({
            type: "image" as const,
            mimeType: "image/png",
            data,
          }));
          const refs = originals.map((image) => storedBlock(image, store));
          const ids = refs.map((ref) => ref.data.split(":")[1] ?? "");
          const request = async () => {
            const { chunks, length } = expandBody(JSON.stringify(["🐚", ...refs]), store);
            const pieces: Array<Uint8Array> = [];
            for await (const piece of chunks) {
              pieces.push(piece);
            }
            return { body: Buffer.concat(pieces), length };
          };
          const verify = async () => {
            const { body, length } = await request();
            expect(body.length).toBe(length);
            expect(body.toString()).toBe(JSON.stringify(["🐚", ...originals]));
          };
          await store.cool({ count: 0, size: 0 }, true);
          short = true;
          await rejects(request());
          await rejects(store.warm(ids.slice(0, 1)));
          short = false;
          await verify();
          for (const { kind, which } of actions) {
            const i = which % images.length;
            switch (kind) {
              case "save":
                store.save(ids[i] ?? "", images[i] ?? "");
                break;
              case "carry":
                store.carried(ids.slice(i));
                break;
              case "warm":
                await store.warm(ids.slice(i));
                break;
              case "reopen":
                store = open();
                break;
              case "cool":
                await store.cool({ count: i, size: which }, true);
                break;
            }
            await verify();
          }
        } finally {
          db.close();
        }
      },
    ),
  );
});
