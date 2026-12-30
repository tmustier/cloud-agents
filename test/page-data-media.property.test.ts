import { rejects } from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { fileAnswer } from "../src/downloads.ts";
import type { TimelineFile } from "../src/timeline.ts";
import type { FileChip } from "../web/draft.ts";
import { fc } from "./property.ts";

function storage() {
  const here = new Map<string, string>();
  return {
    get length() {
      return here.size;
    },
    key: (i: number) => [...here.keys()][i] ?? null,
    setItem: (key: string, value: string) => void here.set(key, value),
    getItem: (key: string) => here.get(key) ?? null,
    removeItem: (key: string) => void here.delete(key),
  };
}

function reset() {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

afterEach(reset);

async function page() {
  reset();
  vi.resetModules();
  const device = storage();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", storage());
  const owner = await import("../web/owner.ts");
  owner.reserveSession("river");
  const { api, fileUrl } = await import("../web/api.ts");
  const draft = await import("../web/draft.ts");
  const media = await import("../web/media.ts");
  const uploads = await import("../web/uploads.ts");
  const live = new Map<string, Blob>();
  const repeated: Array<string> = [];
  let serial = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = `blob:${++serial}`;
    live.set(url, blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    if (!live.delete(url)) {
      repeated.push(url);
    }
  });
  return {
    ...media,
    ...uploads,
    api,
    draft,
    fileUrl,
    live,
    signOut: owner.forgetAll,
    replace: () => device.removeItem(owner.SESSION),
    close() {
      owner.forgetAll();
      expect([...live.keys()]).toEqual([]);
      expect(repeated).toEqual([]);
    },
  };
}

const name = fc.oneof(
  fc.constantFrom("صورة 🖼️.png", "a;%2F'b.png", "__proto__"),
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }),
);
const image = (id: string, label: string, size: number): TimelineFile => ({
  id,
  name: label,
  size,
  contentType: "image/png",
});

it("shares a read through handovers, not past the last reader or the sign-in", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
      fc.boolean(),
      fc.constantFrom("arrive", "broken", "sign out", "replace", "bad header"),
      name,
      fc.uint8Array({ minLength: 1 }),
      async (leaves, handOver, end, label, bytes) => {
        const tab = await page();
        const src = "/api/files/frame";
        const decodes: Array<PromiseWithResolvers<void>> = [];
        vi.stubGlobal(
          "Image",
          class {
            naturalWidth = 20;
            naturalHeight = 30;
            decode() {
              const one = Promise.withResolvers<void>();
              decodes.push(one);
              return one.promise;
            }
          },
        );
        const signals: Array<AbortSignal> = [];
        vi.stubGlobal("fetch", async (_url: string, { signal }: { signal: AbortSignal }) => {
          signals.push(signal);
          const response = fileAnswer(Uint8Array.from(bytes), image("frame", label, bytes.length));
          if (end === "bad header") {
            response.headers.set("content-disposition", "attachment; filename*=UTF-8''bad%ZZ");
          }
          return response;
        });
        const readers = leaves.map(() => new AbortController());
        const first = readers.map((one) => tab.readMedia(src, one.signal));
        await nextTurn();
        expect(decodes).toHaveLength(1);
        readers.forEach((one, at) => {
          if (leaves[at]) {
            one.abort();
          }
        });
        if (handOver) {
          first.push(tab.readMedia(src));
        }
        await nextTurn();
        const abandoned = leaves.every(Boolean) && !handOver;
        expect(signals[0]?.aborted).toBe(abandoned);
        expect(tab.live.size).toBe(abandoned ? 0 : 1);
        const current = tab.readMedia(src);
        if (abandoned) {
          decodes[0]?.resolve();
          expect(await Promise.all(first)).toEqual(first.map(() => undefined));
        }
        const joined = tab.readMedia(src);
        await nextTurn();
        expect(signals).toHaveLength(abandoned ? 2 : 1);
        if (end === "sign out") {
          tab.signOut();
          expect(tab.live.size).toBe(0);
        }
        if (end === "replace") {
          tab.replace();
        }
        if (end === "broken") {
          decodes.at(-1)?.reject(new Error("not a picture"));
        } else {
          decodes.at(-1)?.resolve();
        }
        const result = await current;
        expect(await joined).toBe(result);
        if (!abandoned) {
          expect(await Promise.all(first)).toEqual(first.map(() => result));
        }
        expect(tab.mediaNow(src)).toBe(result);
        if (end === "arrive" || end === "bad header") {
          expect(result?.size).toEqual({ width: 20, height: 30 });
          expect(await tab.readMedia(src)).toBe(result);
          expect(await tab.blobNow(src)?.bytes()).toEqual(bytes);
          expect(tab.keptPicture(src)).toEqual(
            end === "bad header"
              ? undefined
              : { name: label, size: bytes.length, contentType: "image/png" },
          );
        } else {
          expect(result).toBeUndefined();
          expect(tab.live.size).toBe(0);
        }
        tab.close();
      },
    ),
  );
});

it("keeps the most recently used originals that fit, always keeping the newest even alone over budget", async () => {
  const entry = fc.record({
    id: fc.constantFrom("a", "b", "c", "d"),
    read: fc.boolean(),
    size: fc.oneof(fc.constantFrom(0, 1, 60_000_000, 60_000_001), fc.nat(45_000_000)),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(entry, { minLength: 2, maxLength: 24 }), async (operations) => {
      const tab = await page();
      let recent: Array<{ id: string; url: string; size: number }> = [];
      for (const { id, read, size } of operations) {
        const kept = recent.find((one) => one.id === id);
        if (kept && read) {
          expect((await tab.readMedia(id))?.url).toBe(kept.url);
          recent = [kept, ...recent.filter((one) => one !== kept)];
        } else {
          const url = URL.createObjectURL(new Blob());
          tab.keepUpload(id, url, size, image(id, id, size));
          if (!kept) {
            recent.unshift({ id, url, size });
            let remaining = 60_000_000;
            recent = recent.filter((one, i) => {
              remaining -= one.size;
              return i === 0 || remaining >= 0;
            });
          }
        }
        expect(new Set(tab.live.keys())).toEqual(new Set(recent.map((one) => one.url)));
        expect(tab.mediaNow(id)?.url).toBe(recent.find((one) => one.id === id)?.url);
      }
      tab.close();
    }),
  );
});

const chipOf = (file: File, id: string): FileChip => ({
  kind: "file",
  id,
  label: file.name,
  type: file.type,
});
const received = (file: File, id: string): TimelineFile => ({
  id,
  name: file.name,
  contentType: file.type,
  size: file.size,
});
const box = { draft: "chat", to: "shared" };

it("keeps exactly the sent chips in order through retry, undo, late answers and sign-out", async () => {
  const attachment = fc.record({
    label: name,
    bytes: fc.uint8Array(),
    type: fc.constantFrom("image/gif", "audio/wav", "text/plain", "image/svg+xml"),
    first: fc.constantFrom("remove", "fail", "direct"),
    rank: fc.nat(),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(attachment, { minLength: 1, maxLength: 5 }),
      fc.constantFrom("finish", "sign out", "replace"),
      async (files, end) => {
        const tab = await page();
        const posts: Array<{
          source: File;
          signal: AbortSignal;
          to?: string;
          answer: PromiseWithResolvers<TimelineFile>;
        }> = [];
        vi.spyOn(tab.api, "upload").mockImplementation((source, signal, _sent, to) => {
          const answer = Promise.withResolvers<TimelineFile>();
          posts.push({ source, signal, to, answer });
          return answer.promise;
        });
        const picked = files.map(({ label, bytes, type, first, rank }, i) => {
          const source = new File([Uint8Array.from(bytes)], label, { type });
          const chip = chipOf(source, `local${i}`);
          const done = tab.startUpload(chip, source, box).catch(() => undefined);
          return { source, chip, first, rank, done, file: received(source, `file${i}`) };
        });
        await nextTurn();
        expect(posts).toHaveLength(picked.length);
        for (const { first, chip, source, done } of picked) {
          if (first === "direct") {
            continue;
          }
          const original = posts.find((post) => post.source === source);
          if (!original) {
            throw new Error("Missing original");
          }
          if (first === "fail") {
            original.answer.reject(new Error("offline"));
            expect(await done).toBeUndefined();
          } else {
            tab.stopUpload(chip);
            expect(original.signal.aborted).toBe(true);
            tab.restoreUploads([chip]);
          }
          await rejects(tab.arrivedIds([chip]), first === "fail" ? /offline/ : /stopped/);
          tab.retryUpload(chip);
          tab.retryUpload(chip);
        }
        await nextTurn();
        expect(posts).toHaveLength(
          picked.length + picked.filter(({ first }) => first !== "direct").length,
        );
        const reopened = picked.map(({ chip }) => ({ ...chip }));
        const sent = reopened.map(tab.shownFile);
        const waiting = tab.arrivedIds(["before", ...reopened, "after"]).catch(() => undefined);
        const settle = tab.draft.keepWhileSent(box.draft, reopened, "message");
        for (const chip of reopened) {
          tab.stopUpload(chip);
        }
        for (const post of posts.filter(({ signal }) => signal.aborted)) {
          post.answer.resolve(received(post.source, "late"));
        }
        await nextTurn();
        expect(tab.mediaNow(tab.fileUrl("late", box.to))).toBeUndefined();
        const order = picked.toSorted((a, b) => a.rank - b.rank);
        for (const { file, source } of order) {
          const post = posts.findLast((one) => one.source === source);
          if (!post) {
            throw new Error("Missing source");
          }
          expect(post.to).toBe(box.to);
          expect(post.signal.aborted).toBe(false);
          if (file === order.at(-1)?.file) {
            if (end === "sign out") {
              tab.signOut();
            }
            if (end === "replace") {
              tab.replace();
            }
          }
          post.answer.resolve(file);
          await nextTurn();
        }
        if (end === "finish") {
          const expected = picked.map(({ file }) => file);
          expect(await waiting).toEqual(expected.map(({ id }) => id));
          expect(sent.map(tab.arrivedFile)).toEqual(expected);
          const attached = picked.map(({ chip, file }) => ({ ...chip, file }));
          expect(tab.withArrived(reopened)).toEqual(attached);
          expect(tab.draft.pendingMessage(box.draft, "message")).toEqual(attached);
          expect(tab.withArrived(attached)).toBe(attached);
        } else {
          expect(await waiting).toBeUndefined();
          expect(sent.map(tab.arrivedFile)).toEqual(sent);
          expect(tab.live.size).toBe(0);
        }
        settle();
        tab.close();
      },
    ),
  );
});

it("sends the original or a drawn, non-empty image and keeps the exact submitted bytes for saving", async () => {
  const side = fc.oneof(
    fc.constantFrom(1, 1999, 2000, 2001, 4001),
    fc.integer({ min: 1, max: 16_000 }),
  );
  await fc.assert(
    fc.asyncProperty(
      side,
      side,
      fc.constantFrom("image/png", "image/webp", "image/heic"),
      fc.constantFrom("works", "no context", "no jpeg", "no decoder"),
      name,
      async (width, height, type, support, label) => {
        const tab = await page();
        const source = new File(["original"], label, { type });
        const close = vi.fn();
        const picture = { width, height, close };
        vi.stubGlobal("createImageBitmap", async () => {
          if (support === "no decoder") {
            throw new Error("unsupported");
          }
          return picture;
        });
        const drawImage = vi.fn();
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => (support === "no context" ? null : { drawImage }),
          toBlob: (take: (blob: Blob | null) => void) =>
            take(
              support === "no jpeg"
                ? null
                : new Blob([drawImage.mock.calls.length ? "drawn" : "blank"]),
            ),
        };
        vi.stubGlobal("document", { createElement: () => canvas });
        const upload = vi
          .spyOn(tab.api, "upload")
          .mockImplementation(async (file) => received(file, "uploaded"));
        const file = await tab.startUpload(chipOf(source, "local"), source, box);
        const posted = upload.mock.calls[0]?.[0];
        expect(close).toHaveBeenCalledTimes(support === "no decoder" ? 0 : 1);
        if (support !== "works" || (type !== "image/heic" && Math.max(width, height) <= 2000)) {
          expect(posted).toBe(source);
        } else {
          expect(await posted?.text()).toBe("drawn");
          expect(posted?.type).toBe("image/jpeg");
          expect(posted?.name.endsWith(".jpg")).toBe(true);
          expect(drawImage).toHaveBeenCalledExactlyOnceWith(
            picture,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          expect(Math.min(canvas.width, canvas.height)).toBeGreaterThan(0);
          expect(Math.max(canvas.width, canvas.height)).toBe(
            Math.min(2000, Math.max(width, height)),
          );
        }
        const remote = tab.attachmentUrl(file, box.to);
        expect(tab.live.get(tab.mediaNow(remote)?.url ?? "")).toBe(posted);
        expect(tab.blobNow(remote)).toBe(posted);
        tab.close();
      },
    ),
  );
});
