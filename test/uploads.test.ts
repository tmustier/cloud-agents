import { afterEach, expect, it, vi } from "vite-plus/test";
import type { TimelineFile } from "../src/timeline.ts";
import type { FileChip } from "../web/draft.ts";

vi.mock("../web/hooks.ts", () => ({
  problemOf: (error: Error) => ({ text: error.message, signedOut: false }),
}));

const box = { draft: "chat", to: "shared" };
const source = new File(["picture"], "photo.gif", { type: "image/gif" });
const chip = (id = "local"): FileChip => ({
  kind: "file",
  id,
  label: source.name,
  type: source.type,
});
const received: TimelineFile = {
  id: "remote",
  name: source.name,
  contentType: source.type,
  size: source.size,
  width: 12,
  height: 8,
};

async function page() {
  vi.resetModules();
  vi.stubGlobal("localStorage", { length: 0 });
  vi.stubGlobal("sessionStorage", { length: 0, getItem: () => null, removeItem: () => {} });
  const { api } = await import("../web/api.ts");
  const drafts = await import("../web/draft.ts");
  const place = vi.spyOn(drafts, "placeFile");
  const { forgetAll } = await import("../web/kept.ts");
  const media = await import("../web/media.ts");
  const uploads = await import("../web/uploads.ts");
  return { api, place, forgetAll, ...media, ...uploads };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("hands the preview to the media cache, leaving receipts for undo, a reopened draft and a queued send after eviction", async () => {
  const tab = await page();
  const { sendInOrder } = await import("../web/sending.ts");
  vi.useFakeTimers();
  const upload = vi.spyOn(tab.api, "upload").mockResolvedValue(received);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const local = chip();
  const sent = tab.startUpload(local, source, box);
  const reopened = [chip()];
  expect(tab.withArrived(reopened)).toBe(reopened);
  const shown = tab.shownFile(local);
  const url = tab.attachmentUrl(shown, box.to);
  expect(url).toMatch(/^blob:/);
  const waiting = tab.arrivedIds(reopened);
  const earlier = Promise.withResolvers<void>();
  const first = sendInOrder("chat", { text: "first", key: "1" }, () => earlier.promise);
  const second = sendInOrder("chat", { text: "second", key: "2", brings: [shown] }, async () => {
    expect(await tab.arrivedIds([local])).toEqual([received.id]);
    expect(tab.withArrived(reopened)).toEqual([{ ...local, file: received }]);
  });
  await sent;
  expect(await waiting).toEqual([received.id]);
  expect(tab.place).toHaveBeenCalledWith(box.draft, local.id, received);
  expect(tab.arrivedFile(shown)).toBe(received);
  const remote = tab.attachmentUrl(tab.arrivedFile(shown), box.to);
  expect(remote).toBe("/api/files/remote?agent=shared");
  expect(tab.mediaNow(remote)).toEqual({ url, size: { width: 12, height: 8 } });
  tab.stopUpload(local);
  tab.restoreUploads([local]);
  tab.retryUpload(local);
  expect(tab.mediaNow(remote)?.url).toBe(url);
  tab.keepUpload("another", URL.createObjectURL(source), 60_000_000, received);
  expect(tab.mediaNow(remote)).toBeUndefined();
  expect(revoke).toHaveBeenCalledWith(url);
  expect(tab.attachmentUrl(tab.arrivedFile(shown), box.to)).toBe(remote);
  earlier.resolve();
  await Promise.all([first, second]);
  await vi.runAllTimersAsync();
  expect(upload).toHaveBeenCalledTimes(1);
  tab.forgetAll();
  expect(tab.withArrived([local])).toEqual([local]);
  expect(tab.arrivedFile(shown)).toBe(shown);
  expect(revoke).toHaveBeenCalledTimes(2);
});

it.each(["stopped", "failed"])(
  "allows undo and retry after removing a %s upload, ignoring its old answer",
  async (reason) => {
    const tab = await page();
    const local = chip();
    const first = Promise.withResolvers<TimelineFile>();
    const started = Promise.withResolvers<AbortSignal>();
    const upload = vi
      .spyOn(tab.api, "upload")
      .mockImplementationOnce((_file, signal) => {
        started.resolve(signal);
        return first.promise;
      })
      .mockResolvedValue(received);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const done = tab.startUpload(local, source, box);
    const signal = await started.promise;
    if (reason === "failed") {
      first.reject(new Error("Offline"));
      await expect(done).rejects.toThrow("Offline");
    }
    tab.stopUpload(local);
    expect(revoke).toHaveBeenCalledTimes(1);
    tab.restoreUploads([local]);
    await expect(tab.arrivedIds([local])).rejects.toThrow(
      reason === "failed" ? "Offline" : "stopped",
    );
    tab.retryUpload(local);
    if (reason === "stopped") {
      expect(signal.aborted).toBe(true);
      first.resolve({ ...received, id: "stale" });
      await expect(done).rejects.toMatchObject({ name: "AbortError" });
    }
    expect(await tab.arrivedIds([local])).toEqual([received.id]);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenLastCalledWith(
      source,
      expect.any(AbortSignal),
      expect.any(Function),
      box.to,
    );
    expect(tab.place).toHaveBeenCalledTimes(1);
    expect(tab.place).toHaveBeenCalledWith(box.draft, local.id, received);
    expect(tab.mediaNow("/api/files/stale?agent=shared")).toBeUndefined();
    tab.forgetAll();
    expect(revoke).toHaveBeenCalledTimes(2);
  },
);

it("forgets pending, failed, removed and finished pictures before aborting an upload that still answers", async () => {
  const tab = await page();
  const first = Promise.withResolvers<TimelineFile>();
  const started = Promise.withResolvers<AbortSignal>();
  const upload = vi
    .spyOn(tab.api, "upload")
    .mockResolvedValueOnce(received)
    .mockRejectedValueOnce(new Error("Failed"))
    .mockRejectedValueOnce(new Error("Removed"))
    .mockImplementation((_file, signal, progress) => {
      started.resolve(signal);
      signal.addEventListener("abort", () => progress(0.8));
      return first.promise;
    });
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const failed = chip("failed");
  const removed = chip("removed");
  const going = chip("pending");
  await tab.startUpload(chip(), source, box);
  await expect(tab.startUpload(failed, source, box)).rejects.toThrow("Failed");
  await expect(tab.startUpload(removed, source, box)).rejects.toThrow("Removed");
  tab.stopUpload(removed);
  const done = tab.startUpload(going, source, box);
  const signal = await started.promise;
  tab.forgetAll();
  expect(signal.aborted).toBe(true);
  first.resolve({ ...received, id: "late" });
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  tab.restoreUploads([removed]);
  tab.retryUpload(removed);
  tab.retryUpload(failed);
  await expect(tab.arrivedIds([going])).rejects.toThrow("didn’t upload");
  expect(upload).toHaveBeenCalledTimes(4);
  expect(tab.place).toHaveBeenCalledTimes(1);
  expect(tab.mediaNow("/api/files/late?agent=shared")).toBeUndefined();
  expect(tab.mediaNow("/api/files/remote?agent=shared")).toBeUndefined();
  expect(new Set(revoke.mock.calls.map(([url]) => url)).size).toBe(4);
});

it("does not post a picture that finished decoding after sign-out", async () => {
  const tab = await page();
  const close = vi.fn();
  const decoded = Promise.withResolvers<{ width: number; height: number; close: typeof close }>();
  const decoding = Promise.withResolvers<void>();
  vi.stubGlobal("createImageBitmap", () => {
    decoding.resolve();
    return decoded.promise;
  });
  const upload = vi.spyOn(tab.api, "upload");
  const done = tab.startUpload(chip(), new File(["."], "a.png", { type: "image/png" }), box);
  await decoding.promise;
  tab.forgetAll();
  decoded.resolve({ width: 4000, height: 3000, close });
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  expect(close).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
});

it.each(["load", "error", "abort"])(
  "unhooks upload progress and cancellation after XHR %s",
  async (how) => {
    const tab = await page();
    const abort = vi.fn();
    class Request extends EventTarget {
      upload = new EventTarget();
      status = 200;
      responseText = JSON.stringify(received);
      open() {}
      setRequestHeader() {}
      send() {
        started.resolve(this);
      }
      abort = abort;
    }
    const started = Promise.withResolvers<Request>();
    vi.stubGlobal("XMLHttpRequest", Request);
    vi.stubGlobal("fetch", async () => new Response("{}"));
    const way = new AbortController();
    const progress = vi.fn();
    const post = tab.api.upload(source, way.signal, progress);
    const request = await started.promise;
    const tick = () =>
      request.upload.dispatchEvent(
        Object.assign(new Event("progress"), { lengthComputable: true, loaded: 1, total: 2 }),
      );
    tick();
    expect(progress).toHaveBeenCalledWith(0.5);
    if (how === "abort") {
      way.abort();
      await expect(post).rejects.toMatchObject({ name: "AbortError" });
    } else if (how === "error") {
      request.dispatchEvent(new Event("error"));
      await expect(post).rejects.toThrow("cut off");
    } else {
      request.dispatchEvent(new Event("load"));
      await expect(post).resolves.toEqual(received);
    }
    tick();
    way.abort();
    expect(progress).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(how === "abort" ? 1 : 0);
  },
);

it("refuses a delayed attachment before it can create a preview after the owner leaves", async () => {
  const tab = await page();
  const preview = vi.spyOn(URL, "createObjectURL");
  const upload = vi.spyOn(tab.api, "upload").mockResolvedValue(received);
  tab.forgetAll();
  await expect(tab.startUpload(chip(), source, box)).rejects.toMatchObject({ name: "SignedOut" });
  expect(preview).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("sends a large file in parts, and after a connection that stayed away only those that are missing", async () => {
  const tab = await page();
  vi.useFakeTimers();
  const asked: Array<string> = [];
  let isConnected = true;
  class Request extends EventTarget {
    upload = new EventTarget();
    status = 200;
    responseText = "";
    #part = "";
    open(method: string, url: string) {
      this.#part = /parts\/(\d+)\?upload=u%2F1&agent=shared$/.exec(url)?.[1] ?? "";
      asked.push(`${method} ${this.#part}`);
    }
    setRequestHeader() {}
    abort() {}
    send(body: Blob) {
      if (!isConnected && this.#part !== "1") {
        queueMicrotask(() => this.dispatchEvent(new Event("error")));
        return;
      }
      this.responseText = JSON.stringify({ part: Number(this.#part), etag: `e${body.size}` });
      queueMicrotask(() => this.dispatchEvent(new Event("load")));
    }
  }
  vi.stubGlobal("XMLHttpRequest", Request);
  const posted: Array<[string, string]> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/files")) {
      posted.push([`${init?.method} ${url}`, await new Response(init?.body ?? "").text()]);
    }
    return url.startsWith("/api/files/parts")
      ? Response.json({ id: "one", upload: "u/1", partSize: 8_000_000 })
      : url.startsWith("/api/files/one/whole")
        ? Response.json(received)
        : Response.json({ owner: "ada" });
  });
  const film = new File([new Uint8Array(20_000_000)], "film.mp4", { type: "video/mp4" });
  const way = new AbortController();
  isConnected = false;
  const first = tab.api.upload(film, way.signal, () => {}, "shared");
  const failed = expect(first).rejects.toThrow("cut off");
  await vi.advanceTimersByTimeAsync(61_000);
  await failed;
  expect(new Set(asked)).toEqual(new Set(["PUT 1", "PUT 2", "PUT 3"]));

  isConnected = true;
  asked.length = 0;
  const shares: Array<number> = [];
  await expect(
    tab.api.upload(film, way.signal, (share) => shares.push(share), "shared"),
  ).resolves.toEqual(received);
  expect(asked).toEqual(["PUT 2", "PUT 3"]);
  expect(shares.at(-1)).toBe(1);
  expect(posted.map(([call]) => call)).toEqual([
    "POST /api/files/parts?name=film.mp4&size=20000000&agent=shared",
    "POST /api/files/one/whole?upload=u%2F1&agent=shared",
  ]);
  expect(JSON.parse(posted[1]?.[1] ?? "")).toEqual({
    parts: [
      { part: 1, etag: "e8000000" },
      { part: 2, etag: "e8000000" },
      { part: 3, etag: "e4000000" },
    ],
  });
});
