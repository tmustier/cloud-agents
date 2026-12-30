import { expect, it } from "vite-plus/test";
import { MOST_PARTS } from "../src/upload-parts";
import { PART_BYTES, uploadArchive } from "../src/workspace-upload";
import { fc } from "./property";
import { fake } from "./sandbox-fixture";
import { wholeStream } from "./sandbox-piece-fixture";

// Vitest’s .rejects hooks can hold each exception stack, including a 16 MiB part, until the test ends.
function reason(error: unknown): string {
  if (!(error instanceof Error)) {
    throw error;
  }
  return error.message;
}

it("publishes exactly the verified bytes across arbitrary cuts and abandons failed multipart uploads", async () => {
  const archive = Buffer.alloc(PART_BYTES + 512, Buffer.from("portable workspace"));
  const size = fc.oneof(fc.nat(128), fc.integer({ min: PART_BYTES - 2, max: PART_BYTES + 128 }));
  await fc.assert(
    fc.asyncProperty(
      size,
      fc.array(fc.nat(), { maxLength: 8 }),
      fc.boolean(),
      fc.constantFrom("sent", "short", "write", "commit"),
      async (bytes, cuts, whole, result) => {
        const source = archive.subarray(cuts.length, cuts.length + bytes);
        const stream = whole
          ? wholeStream(source)
          : new ReadableStream<Uint8Array>({
              start(controller) {
                let at = 0;
                for (const end of cuts.map((n) => n % (bytes + 1)).toSorted((a, b) => a - b)) {
                  controller.enqueue(source.subarray(at, end));
                  at = end;
                }
                controller.enqueue(source.subarray(at));
                controller.close();
              },
            });
        const events: Array<string> = [];
        let offset = 0;
        let exact = true;
        const write = (part: Uint8Array) => {
          events.push("write");
          if (result === "write") {
            throw new Error("write failed");
          }
          exact &&= source.subarray(offset, offset + PART_BYTES).equals(part);
          offset += part.byteLength;
        };
        const commit = () => {
          if (result === "commit") {
            throw new Error("commit failed");
          }
          events.push("committed");
        };
        const files = fake<R2Bucket>({
          put: async (_: string, part: Uint8Array) => {
            write(part);
            commit();
          },
          createMultipartUpload: async () => ({
            uploadId: "attempt",
            uploadPart: async (partNumber: number, part: Uint8Array) => {
              write(part);
              return { partNumber, etag: `part ${partNumber}` };
            },
            complete: async (parts: Array<R2UploadedPart>) => {
              expect(parts).toEqual(
                Array.from({ length: Math.ceil(bytes / PART_BYTES) }, (_, i) => ({
                  partNumber: i + 1,
                  etag: `part ${i + 1}`,
                })),
              );
              commit();
            },
            abort: async () => {
              events.push("abort");
            },
          }),
        });
        const saved = uploadArchive(
          files,
          "backup",
          "ada",
          "one",
          stream,
          Promise.resolve(result === "short" ? bytes + 1 : bytes),
          (id) => events.push(id),
        );
        if (result === "sent" && bytes > 0) {
          expect(await saved).toBe(bytes);
          expect(offset).toBe(bytes);
          expect(events.filter((e) => e === "committed")).toHaveLength(1);
          expect(events).not.toContain("abort");
        } else {
          expect(await saved.catch(reason)).toBe(
            bytes === 0
              ? "Empty workspace archive"
              : result === "short"
                ? `Workspace archive size mismatch: received ${bytes} bytes, expected ${bytes + 1}`
                : `${result} failed`,
          );
          expect(events).not.toContain("committed");
          expect(events.filter((e) => e === "abort")).toHaveLength(
            events.includes("attempt") ? 1 : 0,
          );
        }
        expect(exact).toBe(true);
        if (events.includes("attempt")) {
          expect(events[0]).toBe("attempt");
        }
        expect(stream.locked).toBe(false);
      },
    ),
  );
});

it("allows exactly R2's last full part but never starts an extra one", async () => {
  const limit = PART_BYTES * MOST_PARTS;
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: PART_BYTES - 1 }), async (tail) => {
      for (const size of [limit, limit - tail, limit + tail]) {
        let left = size;
        let largest = 0;
        let completed = false;
        const stream = fake<ReadableStream<Uint8Array>>({
          getReader: () => ({
            readAtLeast: async (_least: number, view: Uint8Array) => {
              const count = Math.min(left, view.byteLength);
              left -= count;
              return { value: view.subarray(0, count), done: count === 0 };
            },
            cancel: async () => {},
            releaseLock: () => {},
          }),
        });
        const files = fake<R2Bucket>({
          createMultipartUpload: async () => ({
            uploadId: "attempt",
            uploadPart: async (partNumber: number) => {
              largest = Math.max(largest, partNumber);
              return { partNumber, etag: "ok" };
            },
            complete: async () => {
              completed = true;
            },
            abort: async () => {},
          }),
        });
        const saved = uploadArchive(
          files,
          "backup",
          "ada",
          "one",
          stream,
          Promise.resolve(size),
          () => {},
        );
        if (size <= limit) {
          expect(await saved).toBe(size);
        } else {
          expect(await saved.catch(reason)).toContain("part limit");
        }
        expect(largest).toBe(MOST_PARTS);
        expect(completed).toBe(size <= limit);
      }
    }),
    { numRuns: 3 },
  );
});
