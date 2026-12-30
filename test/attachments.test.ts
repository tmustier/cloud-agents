import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it, vi } from "vite-plus/test";
import { attachmentPath, Attachments, attachmentsIn, saveFile } from "../src/attachments.ts";
import { formatDeliveredMessage, withoutFileList } from "../src/protocol.ts";

const id = "61e739e5-4e41-44ba-9163-39fac91bbd4b";
const other = "e58f6f6f-3cee-40f7-87c3-e4ff1ef70723";
const PART = 16_000_000;

const bytesOf = (content: string | Uint8Array): Uint8Array =>
  typeof content === "string" ? new TextEncoder().encode(content) : content;

function fakeBucket(parts: unknown): Pick<R2Bucket, "get"> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as R2Bucket;
}

function bucket(bytes: Uint8Array): Pick<R2Bucket, "get"> {
  const get = async (_key: string, options?: { range?: { offset: number; length: number } }) => {
    const { offset, length } = options?.range ?? { offset: 0, length: bytes.length };
    return { arrayBuffer: async () => bytes.slice(offset, offset + length).buffer };
  };
  return fakeBucket({ get });
}

function machine() {
  const files = new Map<string, Uint8Array>();
  const ok = { ok: true as const, value: undefined };
  return {
    files,
    exists: async (path: string) => ({ ok: true as const, value: files.has(path) }),
    createDir: async () => ok,
    writeFile: vi.fn(async (path: string, content: string | Uint8Array) => {
      files.set(path, bytesOf(content));
      return ok;
    }),
    appendFile: vi.fn(async (path: string, content: string | Uint8Array) => {
      files.set(path, Buffer.concat([files.get(path) ?? new Uint8Array(), bytesOf(content)]));
      return ok;
    }),
    renameFile: async (from: string, to: string) => {
      const file = files.get(from);
      if (file !== undefined) {
        files.set(to, file);
        files.delete(from);
      }
      return ok;
    },
  };
}

it("tells an agent in a sandbox where its files are, and finds them again in what it runs", () => {
  const files = [{ id, name: "film one.mp4", contentType: "video/mp4", size: 39_000_000 }];
  const text = formatDeliveredMessage(
    { owner: "ada", requester: "ada", author: "ada", source: "user", text: "Look", files },
    "sandbox",
  );
  const path = `/cloud/attachments/${id}/film one.mp4`;
  expect(text).toContain(`- ${path} (video/mp4, 39000000 bytes)`);
  expect(withoutFileList(text)).toBe("Look");
  expect(attachmentPath({ id, name: "../a/b" })).toBe(`/cloud/attachments/${id}/.._a_b`);
  const command = JSON.stringify({ command: `ffprobe "${path}"; ls /cloud/attachments/${other}` });
  expect(attachmentsIn(command)).toEqual([id, other]);
  expect(attachmentsIn("ls /cloud/agents")).toEqual([]);
});

it.each([0, 5, PART, 2 * PART + 7])("writes a file of %i bytes whole", async (size) => {
  const bytes = new Uint8Array(size).map((_, at) => at % 251);
  const to = machine();
  const file = { id, name: "film.mp4", size, r2Key: "key" };
  expect(await saveFile(bucket(bytes), file, "/x", to, BACKGROUND_CONTEXT)).toBeUndefined();
  expect(Buffer.from(to.files.get("/x") ?? [1]).equals(bytes)).toBe(true);
});

it("copies an attached file once, and leaves alone what the agent made of it", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const file = { id, name: "a.csv", size: 3, r2Key: "key" };
  const attachments = new Attachments();
  const to = machine();
  const bring = () => attachments.bring(bucket(bytes), file, to, BACKGROUND_CONTEXT);
  expect(await Promise.all([bring(), bring()])).toEqual([undefined, undefined]);
  expect(to.writeFile).toHaveBeenCalledTimes(1);
  expect([...to.files]).toEqual([[attachmentPath(file), bytes]]);
  to.files.set(attachmentPath(file), new Uint8Array([9]));
  await bring();
  expect(to.files.get(attachmentPath(file))).toEqual(new Uint8Array([9]));
  to.files.clear();
  await bring();
  expect(to.files.get(attachmentPath(file))).toEqual(bytes);
});
