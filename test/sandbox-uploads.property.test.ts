import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseJsonObject } from "../src/parse";
import type { FileRecord } from "../src/protocol";
import { uploadInParts, uploadWhole } from "../src/uploads";
import { fc } from "./property";
import { fake } from "./sandbox-fixture";

const endpoint = "https://files.example/files";
const me = { owner: "ada", to: undefined };
const id = "00000000-0000-0000-0000-000000000000";

beforeEach(() => {
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream {
      constructor(_size: number) {
        super();
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function destination() {
  const registered = new Map<string, FileRecord>();
  const stored = new Map<string, Buffer>();
  const sent = new Map<number, Buffer>();
  let metadata: R2MultipartOptions = {};
  const files = fake<R2Bucket>({
    put: async (key: string, body: BodyInit) =>
      stored.set(key, Buffer.from(await new Response(body).arrayBuffer())),
    createMultipartUpload: async (_key: string, about: R2MultipartOptions) => {
      metadata = about;
      return { uploadId: "up/1" };
    },
    resumeMultipartUpload: (key: string) => ({
      uploadPart: async (partNumber: number, stream: ReadableStream<Uint8Array>) => {
        sent.set(partNumber, Buffer.from(await new Response(stream).arrayBuffer()));
        return { partNumber, etag: `e${partNumber}` };
      },
      complete: async (parts: Array<R2UploadedPart>) => {
        if (stored.has(key)) {
          throw new Error("already completed");
        }
        stored.set(
          key,
          Buffer.concat(
            parts.map(({ partNumber, etag }) => {
              const bytes = sent.get(partNumber);
              if (etag !== `e${partNumber}` || !bytes) {
                throw new Error("missing part");
              }
              return bytes;
            }),
          ),
        );
      },
    }),
    head: async (key: string) => {
      const bytes = stored.get(key);
      return bytes === undefined ? null : { ...metadata, size: bytes.byteLength };
    },
    delete: async (key: string) => stored.delete(key),
  });
  return {
    stored,
    sent,
    registered,
    files,
    register: async (owner: string, record: FileRecord) => {
      expect(owner).toBe(record.owner);
      registered.set(record.id, record);
    },
  };
}

const filename = fc.oneof(
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 10 }),
  fc.integer({ min: 195, max: 201 }).map((n) => `${"x".repeat(n)}🦊.txt`),
  fc.constantFrom("a\0b/c\\d", "\n", "__proto__", "عربي"),
);
const part = fc.record({
  bytes: fc.uint8Array({ minLength: 1, maxLength: 64 }),
  order: fc.nat(10),
  retry: fc.boolean(),
});

it("records the same file in one go or in retried parts, even when completion's answer gets lost", async () => {
  await fc.assert(
    fc.asyncProperty(
      filename,
      fc.array(part, { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      async (name, parts, shared) => {
        const host = destination();
        const by = shared ? { owner: "ada", to: { owner: "ben", id: "shared" } } : me;
        const owner = by.to?.owner ?? by.owner;
        const bytes = Buffer.concat(parts.map((p) => p.bytes));
        const url = new URL(endpoint);
        url.searchParams.set("name", name);
        url.searchParams.set("size", String(bytes.length));
        const headers = { "content-length": String(bytes.length), "content-type": "text/plain" };
        const single = await uploadWhole(
          new Request(url, { method: "POST", body: bytes, headers }),
          url,
          by,
          host,
        );
        const file = parseJsonObject(await single.text());
        expect(single.status).toBe(201);
        const savedName = String(file["name"]);
        const clean = name.replaceAll(/[\p{Cc}/\\]/gu, "_");
        expect(savedName.isWellFormed()).toBe(true);
        expect(clean.startsWith(savedName)).toBe(true);
        expect(savedName.length).toBeLessThanOrEqual(200);
        expect(savedName.length).toBeGreaterThanOrEqual(Math.min(clean.length, 199));
        const begin = await uploadInParts(
          new Request(url, { method: "POST", headers: { "content-type": "text/plain" } }),
          url,
          ["parts"],
          by,
          host,
        );
        const started = parseJsonObject((await begin?.text()) ?? "");
        const token = String(started["id"]);
        url.searchParams.set("upload", String(started["upload"]));
        const receipts: Array<ReturnType<typeof parseJsonObject>> = [];
        for (const [index, item] of [...parts.entries()].sort((a, b) => a[1].order - b[1].order)) {
          const put = () =>
            uploadInParts(
              new Request(url, {
                method: "PUT",
                body: new Uint8Array(item.bytes),
                headers: { "content-length": String(item.bytes.length) },
              }),
              url,
              [token, "parts", String(index + 1)],
              by,
              host,
            );
          if (item.retry) {
            await put();
          }
          receipts.push(parseJsonObject((await (await put())?.text()) ?? ""));
        }
        const complete = (listed = receipts) =>
          uploadInParts(
            new Request(url, { method: "POST", body: JSON.stringify({ parts: listed }) }),
            url,
            [token, "whole"],
            by,
            host,
          );
        expect((await complete([...receipts, ...receipts]))?.status).toBe(400);
        expect((await complete())?.status).toBe(201);
        expect(await (await complete())?.json()).toEqual({ ...file, id: token });
        expect(host.registered.size).toBe(2);
        for (const record of host.registered.values()) {
          expect(record).toMatchObject({
            owner,
            requester: by.owner,
            name: savedName,
            size: bytes.length,
            r2Key: `files/${owner}/${record.id}`,
          });
          expect(record.targetAgentId).toBe(by.to?.id);
          expect(host.stored.get(record.r2Key)).toEqual(bytes);
        }
      },
    ),
  );
});

it("never registers a partial file merely because the store assembled every part it was given", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 2, max: 10_000 }), fc.boolean(), async (size, longer) => {
      const host = destination();
      const url = new URL(`${endpoint}/parts?name=one&size=${size}`);
      const begin = await uploadInParts(
        new Request(url, { method: "POST" }),
        url,
        ["parts"],
        me,
        host,
      );
      const started = parseJsonObject((await begin?.text()) ?? "");
      const token = String(started["id"]);
      url.searchParams.set("upload", String(started["upload"]));
      host.sent.set(1, Buffer.alloc(size + (longer ? 1 : -1)));
      const complete = new Request(url, {
        method: "POST",
        body: JSON.stringify({ parts: [{ part: 1, etag: "e1" }] }),
      });
      expect((await uploadInParts(complete, url, [token, "whole"], me, host))?.status).toBe(409);
      expect(host.registered.size).toBe(0);
      expect(host.stored.size).toBe(0);
    }),
  );
});

it("refuses malformed lengths or absent nonempty bodies before storing bytes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("-1", "", "0.5", "1e1", "0x10", "NaN", "+1", "9007199254740992", "1"),
      async (value) => {
        const host = destination();
        const url = new URL(`${endpoint}?name=one&upload=up`);
        const init = { headers: { "content-length": value }, body: value === "1" ? null : "a" };
        const whole = await uploadWhole(
          new Request(url, { ...init, method: "POST" }),
          url,
          me,
          host,
        );
        expect([400, 411]).toContain(whole.status);
        const answer = await uploadInParts(
          new Request(url, { ...init, method: "PUT" }),
          url,
          [id, "parts", "1"],
          me,
          host,
        );
        expect(answer?.status).toBe(400);
        expect(host.sent.size + host.stored.size + host.registered.size).toBe(0);
      },
    ),
  );
});

it("rejects impossible R2 part numbers on both upload and completion", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.integer({ max: 0 }),
        fc.integer({ min: 10_001, max: 99_999 }),
        fc.nat(100).map((n) => n + 0.5),
      ),
      async (n) => {
        const host = destination();
        const url = new URL(`${endpoint}/${id}/parts/${n}?upload=up`);
        const put = new Request(url, {
          method: "PUT",
          headers: { "content-length": "1" },
          body: "a",
        });
        const sent = await uploadInParts(put, url, [id, "parts", String(n)], me, host);
        expect(sent?.status).toBe(400);
        expect(host.sent.size).toBe(0);
        const complete = new Request(url, {
          method: "POST",
          body: JSON.stringify({ parts: [{ part: n, etag: "etag" }] }),
        });
        expect((await uploadInParts(complete, url, [id, "whole"], me, host))?.status).toBe(400);
      },
    ),
  );
});
