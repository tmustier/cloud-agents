import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { api } from "../web/api.ts";
import type { Item } from "../web/focus.ts";
import { openFile } from "../web/open-file.ts";
import { cardsAhead, handOver, picturesOn, readAhead, readCards } from "../web/cards-ahead.ts";
import { fetchAhead } from "../web/kept.ts";
import { readMedia, stillUrl } from "../web/media.ts";

vi.mock("../web/kept.ts", async (original) => ({
  ...(await original<object>()),
  fetchAhead: vi.fn(async () => {}),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const file = (id: string, contentType: string, size = 1000) => ({ id, contentType, size });

it("asks for no still of a recording that was only just picked on this device", () => {
  expect(stillUrl("/api/files/film")).toBe("/api/files/film?as=still");
  expect(stillUrl("blob:https://agents.example/1")).toBeUndefined();
});

function card(id: string, options = [id]): Item {
  const agent: AgentRow = {
    id,
    name: id,
    task: id,
    model: "m",
    status: "idle",
    pendingApprovals: 0,
    usageCost: 0,
    updatedAt: 1,
    createdAt: 1,
    asks: [
      {
        id,
        question: "Which?",
        pick: options.at(-1),
        options: options.map((label) => ({
          label,
          shows: { ...file(label, label === "film" ? "video/mp4" : "image/png"), name: label },
        })),
      },
    ],
  };
  return { key: id, agent, head: agent, kind: "questions" };
}

it("keeps the first card ready from Threads, the current and next ones in Focus, and none under another screen", () => {
  const items = [card("a"), card("b"), card("c"), card("d"), card("e")];
  expect(cardsAhead(items, "threads", "b")).toEqual(items.slice(0, 1));
  expect(cardsAhead(items, "focus", "b")).toEqual(items.slice(1, 4));
  expect(cardsAhead(items, "focus", "removed")).toEqual(items.slice(0, 3));
  for (const place of [undefined, "scheduled", "archive"] as const) {
    expect(cardsAhead(items, place, "a")).toEqual([]);
  }
});

it("reads summaries in order, warming one chat but no pictures or recordings", async () => {
  const chat = vi.mocked(fetchAhead);
  const first = Promise.withResolvers<{ before: []; sent: [] }>();
  const brief = vi
    .spyOn(api, "sinceAsked")
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ before: [], sent: [] });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const work = readCards(
    [card("one", ["left", "pick"]), card("two")],
    true,
    new AbortController().signal,
  );
  expect(brief.mock.calls).toEqual([["one"]]);
  first.resolve({ before: [], sent: [] });
  await work;
  expect(brief.mock.calls).toEqual([["one"], ["two"]]);
  expect(chat.mock.calls.map(([id]) => id)).toEqual(["one"]);
  await readCards([card("two")], true, new AbortController().signal);
  expect(chat.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
  expect(brief).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
});

it("shares pending and decoded originals while one of the views is still visible", async () => {
  const response = Promise.withResolvers<Response>();
  const fetch = vi.fn((_url: string, _options: RequestInit) => response.promise);
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1200;
      naturalHeight = 1300;
      decode() {
        return Promise.resolve();
      }
    },
  );
  const src = "/api/files/same";
  const first = new AbortController();
  const second = new AbortController();
  const a = readMedia(src, first.signal);
  const b = readMedia(src, second.signal);
  first.abort();
  await Promise.resolve();
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(false);
  response.resolve(new Response(new Uint8Array(404_820)));
  const picture = await b;
  expect(picture?.size).toEqual({ width: 1200, height: 1300 });
  expect(await a).toBe(picture);
  expect(await readMedia(src)).toBe(picture);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("aborts a read after the last view leaves and allows a new visit to try again", async () => {
  const fetch = vi.fn(
    (_url: string, options: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new Error("left")));
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const src = "/api/files/covered";
  for (const visit of [1, 2]) {
    const stop = new AbortController();
    const pending = readMedia(src, stop.signal);
    stop.abort();
    expect(await pending).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(visit);
    expect(fetch.mock.calls[visit - 1]?.[1].signal?.aborted).toBe(true);
  }
});

it("releases a blob when its picture cannot be decoded", async () => {
  vi.stubGlobal("fetch", async () => new Response("bad picture"));
  vi.stubGlobal(
    "Image",
    class {
      decode() {
        return Promise.reject(new Error("not an image"));
      }
    },
  );
  const release = vi.spyOn(URL, "revokeObjectURL");
  expect(await readMedia("/api/files/broken")).toBeUndefined();
  expect(release).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^blob:/));
});

it("keeps the first megabyte of an opened picture, reading only the remaining original bytes", async () => {
  const original = new Uint8Array(1_000_017);
  original[0] = 1;
  original[1_000_016] = 2;
  const ranges: Array<string | null> = [];
  const localFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (_src: string, { headers }: RequestInit) => {
    const range = new Headers(headers).get("range");
    ranges.push(range);
    const start = ranges.length === 1 ? 0 : 1_000_000;
    const bytes = original.slice(start, start + 1_000_000);
    return Promise.resolve(
      new Response(bytes, {
        status: 206,
        headers: {
          "content-type": "image/png",
          "content-range": `bytes ${start}-${start + bytes.length - 1}/${original.length}`,
          "content-disposition": "attachment; filename*=UTF-8''chart.png",
        },
      }),
    );
  });
  expect(await openFile("chart", undefined, new AbortController().signal)).toMatchObject({
    kind: "picture",
    name: "chart.png",
    size: original.length,
  });
  const file = await readMedia("/api/files/chart");
  const bytes = await (await localFetch(file?.url ?? "")).arrayBuffer();
  expect(Buffer.from(bytes).equals(original)).toBe(true);
  expect(ranges).toEqual(["bytes=0-999999", "bytes=1000000-"]);
});

it("reads the next card's pictures one at a time once nothing in view loads or plays, and hands over one on its way", async () => {
  vi.useFakeTimers();
  const video = { paused: false };
  const page = Object.assign(new EventTarget(), { querySelectorAll: () => [video] });
  vi.stubGlobal("document", page);
  const asked: Array<{ src: string; signal: AbortSignal | null | undefined }> = [];
  vi.stubGlobal(
    "fetch",
    (src: string, { signal }: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        asked.push({ src, signal });
        signal?.addEventListener("abort", () => reject(new Error("left")));
      }),
  );
  const next = card("next", ["film", "other", "pick"]);
  const pictures = picturesOn(next);
  expect(pictures).toEqual(["/api/files/pick", "/api/files/film?as=still", "/api/files/other"]);

  const stop = new AbortController();
  const work = readAhead(pictures, stop.signal);
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked).toEqual([]);
  video.paused = true;
  page.dispatchEvent(new Event("pause"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked.map(({ src }) => src)).toEqual(["/api/files/pick"]);

  video.paused = false;
  page.dispatchEvent(new Event("play"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked.map(({ signal }) => signal?.aborted)).toEqual([true]);
  video.paused = true;
  page.dispatchEvent(new Event("ended"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked.map(({ src }) => src)).toEqual(["/api/files/pick", "/api/files/pick"]);

  handOver(pictures);
  const shown = new AbortController();
  void readMedia("/api/files/pick", shown.signal);
  stop.abort();
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked[1]?.signal?.aborted).toBe(false);
  shown.abort();
  await work;
  expect(asked[1]?.signal?.aborted).toBe(true);
  expect(asked).toHaveLength(2);
});

it("ends the picture read ahead when Focus is left", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { querySelectorAll: () => [] }));
  const signals: Array<AbortSignal | null | undefined> = [];
  vi.stubGlobal(
    "fetch",
    (_src: string, { signal }: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signals.push(signal);
        signal?.addEventListener("abort", () => reject(new Error("left")));
      }),
  );
  const stop = new AbortController();
  const work = readAhead(["/api/files/a", "/api/files/b"], stop.signal);
  await vi.advanceTimersByTimeAsync(1000);
  stop.abort();
  handOver([]);
  await work;
  await vi.advanceTimersByTimeAsync(1000);
  expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
});
