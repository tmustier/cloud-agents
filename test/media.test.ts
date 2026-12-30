import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { api } from "../web/api.ts";
import type { Item } from "../web/focus.ts";
import { aheadOf, cardsAhead, readCards, readMedia, stillUrl } from "../web/media.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const file = (id: string, contentType: string, size = 1000) => ({ id, contentType, size });

it("reads what is seen first ahead: pictures and stills, then small recordings", () => {
  expect(
    aheadOf(
      [
        file("film", "video/mp4"),
        file("photo", "image/png"),
        file("long-film", "video/mp4", 50_000_000),
        file("large-photo", "image/png", 50_000_000),
        file("notes", "text/plain"),
      ],
      "agent",
    ),
  ).toEqual([
    "/api/files/film?agent=agent&as=still",
    "/api/files/photo?agent=agent",
    "/api/files/long-film?agent=agent&as=still",
    "/api/files/film?agent=agent",
  ]);
});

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
          shows: { ...file(label, "image/png"), name: label },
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

it("finishes the current card first, starting with the pick, and warms only its chat", async () => {
  const chat = vi.spyOn(api, "snapshot").mockRejectedValue(new Error("offline"));
  const brief = vi.spyOn(api, "sinceAsked").mockResolvedValue({ before: [], sent: [] });
  const first = Promise.withResolvers<Response>();
  const reads: Array<string> = [];
  vi.stubGlobal("fetch", async (src: string) => {
    reads.push(src);
    return src.endsWith("/pick") ? first.promise : new Response(null, { status: 404 });
  });
  const work = readCards(
    [card("one", ["left", "pick"]), card("two")],
    true,
    new AbortController().signal,
  );
  expect(reads).toEqual(["/api/files/pick", "/api/files/left"]);
  expect(brief.mock.calls).toEqual([["one"]]);
  first.resolve(new Response(null, { status: 404 }));
  await work;
  expect(reads).toEqual(["/api/files/pick", "/api/files/left", "/api/files/two"]);
  expect(brief.mock.calls).toEqual([["one"], ["two"]]);
  expect(chat.mock.calls.map(([id]) => id)).toEqual(["one"]);
  await readCards([card("two")], true, new AbortController().signal);
  expect(chat.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
  expect(brief).toHaveBeenCalledTimes(2);
});

it("drops queued work on leaving, letting reads that started finish", async () => {
  const chat = vi.spyOn(api, "snapshot").mockRejectedValue(new Error("offline"));
  vi.spyOn(api, "sinceAsked").mockResolvedValue({ before: [], sent: [] });
  const stop = new AbortController();
  const loading = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => loading.promise);
  vi.stubGlobal("fetch", fetch);
  const work = readCards([card("many", ["a", "b", "c", "d"]), card("later")], false, stop.signal);
  expect(fetch).toHaveBeenCalledTimes(3);
  stop.abort();
  loading.resolve(new Response(null, { status: 404 }));
  await work;
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(chat).not.toHaveBeenCalled();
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
