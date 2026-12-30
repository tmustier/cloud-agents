import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { FileError } from "@earendil-works/pi-durable/env";
import { posix } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { attachmentPath, Attachments, attachmentsIn, saveFile } from "../src/attachments";
import { fc } from "./property";
import { fake } from "./sandbox-fixture";

const name = fc.oneof(
  fc.constantFrom(".", "..", ".unfinished", "a/b\n", "\ud800", "__proto__", "🔎".repeat(64)),
  fc.string({ unit: "grapheme", maxLength: 10 }),
);
const ok = { ok: true as const, value: undefined };
const failed = { ok: false as const, error: new FileError("unknown", "interrupted") };

it("gives every attachment one usable Linux name in its own directory", async () => {
  await fc.assert(
    fc.property(fc.uuid(), name, (id, input) => {
      const path = attachmentPath({ id, name: input });
      expect(posix.normalize(path)).toBe(path);
      expect(posix.dirname(path)).toBe(`/cloud/attachments/${id}`);
      expect(Buffer.byteLength(posix.basename(path))).toBeLessThanOrEqual(255);
      expect(path.isWellFormed()).toBe(true);
      expect(attachmentsIn(`${path} ${path}`)).toEqual([id]);
    }),
  );
});

it("publishes only complete attachments, shares overlapping retries and preserves edits", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.constantFrom(".unfinished", "photo.png", "work.txt"),
      fc.uint8Array({ minLength: 1, maxLength: 100 }),
      fc.constantFrom("short", "long", "write", "rename", "exists", "mkdir"),
      async (id, filename, bytes, failure) => {
        const copies = new Attachments();
        const file = { id, name: filename, r2Key: "one", size: bytes.length };
        const final = attachmentPath(file);
        const local = new Map<string, Buffer>();
        let fault = true;
        let published = 0;
        const bucket = fake<R2Bucket>({
          get: async () => ({
            arrayBuffer: async () => {
              if (fault && failure === "short") {
                return bytes.slice(1).buffer;
              }
              if (fault && failure === "long") {
                return new Uint8Array([...bytes, 0]).buffer;
              }
              return bytes.slice().buffer;
            },
          }),
        });
        const machine = {
          exists: async (path: string) =>
            fault && failure === "exists" ? failed : { ok: true as const, value: local.has(path) },
          createDir: async () => (fault && failure === "mkdir" ? failed : ok),
          writeFile: async (path: string, data: string | Uint8Array) => {
            const content = Buffer.from(
              typeof data === "string" ? new TextEncoder().encode(data) : data,
            );
            if (fault && failure === "write") {
              local.set(path, content.subarray(1));
              return failed;
            }
            local.set(path, content);
            return ok;
          },
          appendFile: async () => failed,
          renameFile: async (from: string, to: string) => {
            const content = local.get(from);
            if (!content || (fault && failure === "rename")) {
              return failed;
            }
            local.delete(from);
            local.set(to, content);
            published++;
            return ok;
          },
        };
        const bring = () => copies.bring(bucket, file, machine, BACKGROUND_CONTEXT);
        const failures = await Promise.all([bring(), bring()]);
        expect(failures.every(Boolean)).toBe(true);
        expect(local.has(final)).toBe(false);
        fault = false;
        expect(await Promise.all([bring(), bring()])).toEqual([undefined, undefined]);
        expect(local.get(final)).toEqual(Buffer.from(bytes));
        local.set(final, Buffer.from("edited"));
        expect(await bring()).toBeUndefined();
        expect(local.get(final)?.toString()).toBe("edited");
        expect(published).toBe(1);
      },
    ),
  );
});

it("settles a write before a failed prefetch can release the destination for retry", async () => {
  const first = new ArrayBuffer(16_000_000);
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 1000 }), fc.boolean(), async (tail, firstFails) => {
      const file = { id: "one", name: "work", size: first.byteLength + tail, r2Key: "one" };
      const start = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const bucket = fake<R2Bucket>({
        get: async (_key: string, { range }: { range: { offset: number } }) => {
          if (range.offset) {
            throw new Error("read interrupted");
          }
          return { arrayBuffer: async () => first };
        },
      });
      let done = false;
      const ended = saveFile(
        bucket,
        file,
        "/work",
        {
          writeFile: async () => {
            start.resolve();
            await release.promise;
            return firstFails ? failed : ok;
          },
          appendFile: async () => failed,
        },
        BACKGROUND_CONTEXT,
      )
        .catch((error: unknown) => error)
        .finally(() => {
          done = true;
        });
      await start.promise;
      await setImmediate();
      const raced = done;
      release.resolve();
      expect(await ended).toBeDefined();
      expect(raced).toBe(false);
    }),
  );
});
