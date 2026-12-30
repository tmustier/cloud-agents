// @vitest-environment jsdom
import { act as reactAct, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/agent-row.ts";
import { fc } from "../property.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
import { ListWrites, listWrites } from "../../web/list-writes.ts";
import { api } from "../../web/api.ts";
import { HeldPresses, useHeld } from "../../web/held.tsx";
import { useBringBack, useWithoutAway } from "../../web/away.ts";
import { useEndings } from "../../web/endings.ts";

const act = (work: () => void | Promise<void>) => reactAct<void>(work);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const agent = (id: string, parentId?: string): AgentRow => ({
  id,
  parentId,
  name: "Look",
  task: "Look",
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  createdAt: 1,
  updatedAt: 1,
  usageCost: 0,
});
const initial = [agent("parent"), agent("child", "parent"), agent("other")];
const refresh = () => Promise.resolve();

function useList(rows: ReadonlyArray<AgentRow>) {
  const held = useHeld();
  const shown = useWithoutAway(rows) ?? [];
  const back = useBringBack(shown);
  const endings = useEndings("parent");
  return { held, shown, back, endings };
}

async function mount() {
  const root = createRoot(document.createElement("div"));
  const writes = listWrites(() => {});
  let current: ReturnType<typeof useList> | undefined;
  function List({ rows }: { rows: ReadonlyArray<AgentRow> }) {
    const list = useList(rows);
    useLayoutEffect(() => {
      current = list;
    });
    return null;
  }
  const render = async (rows: ReadonlyArray<AgentRow>) => {
    await act(() =>
      root.render(
        createElement(
          ListWrites,
          { value: writes },
          createElement(HeldPresses, null, createElement(List, { rows })),
        ),
      ),
    );
  };
  await render(initial);
  return {
    render,
    read() {
      if (!current) {
        throw new Error("No list");
      }
      return current;
    },
    close: () => act(() => root.unmount()),
  };
}

function hide() {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
}

it("sends a decision once across immediate, timed and hidden-page dispatch, then permits a failed one again", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.array(fc.constantFrom("send", "hide", "tick", "immediate", "press"), {
        minLength: 1,
        maxLength: 6,
      }),
      async (immediate, fails, events) => {
        const page = await mount();
        const work = Promise.withResolvers<void>();
        const send = vi.fn(() => work.promise);
        const { press, sendAtOnce, sendNow } = page.read().held;
        const key = "parent/task/approval";
        const start = () => press(key, { said: "Yes", ms: 20, send });
        try {
          await act(() => {
            if (immediate) {
              void sendAtOnce(key, send);
            } else {
              start();
            }
          });
          for (const action of [...events, "hide"]) {
            await act(() => {
              if (action === "send") {
                void sendNow(key);
              }
              if (action === "hide") {
                hide();
              }
              if (action === "tick") {
                vi.advanceTimersByTime(20);
              }
              if (action === "immediate") {
                void sendAtOnce(key, send);
              }
              if (action === "press") {
                start();
              }
            });
          }
          expect(send).toHaveBeenCalledTimes(1);
          await act(async () => {
            if (fails) {
              work.reject(new Error("Offline"));
            } else {
              work.resolve();
            }
            await Promise.resolve();
          });
          expect(page.read().held.problems.has(key)).toBe(fails);
          const retry = vi.fn(refresh);
          await act(() => sendAtOnce(key, retry));
          expect(retry).toHaveBeenCalledTimes(fails ? 1 : 0);
        } finally {
          work.resolve();
          await page.close();
        }
      },
    ),
  );
});

it("brings back a family after every overlapping archive or postponement, including one already in flight", async () => {
  const restored: Array<string> = [];
  vi.spyOn(api, "restore").mockImplementation(async (id) => {
    restored.push(id);
    return { restored: [id] };
  });
  vi.spyOn(api, "later").mockImplementation(async (id) => {
    restored.push(id);
  });
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("archive", "later", "batch"),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (kind, overlap, sent, stale) => {
        const page = await mount();
        const work = Promise.withResolvers<void>();
        const begun: Array<string> = [];
        restored.length = 0;
        const isLater = kind === "later";
        const key = isLater
          ? "later child"
          : kind === "batch"
            ? "archive parent other"
            : "archive parent";
        const press = (key: string) =>
          page.read().held.press(key, {
            said: "Done",
            ms: 20,
            send: () => {
              begun.push(key);
              return work.promise;
            },
          });
        try {
          await act(() => {
            if (overlap) {
              press(isLater ? "later child 999" : "archive child");
            }
            press(key);
          });
          const before = page.read().back;
          if (sent) {
            await act(() => {
              void page.read().held.sendNow(key);
            });
          }
          const back = stale ? before : page.read().back;
          let action: Promise<void> | undefined;
          await act(() => {
            action = isLater ? back.show("child") : back.restore("child");
          });
          expect(restored).toEqual([]);
          await act(async () => {
            work.resolve();
            await action;
            vi.advanceTimersByTime(20);
          });
          const commits = kind === "batch" || sent;
          expect(begun).toEqual(commits ? [key] : []);
          expect(restored).toEqual(commits ? ["child"] : []);
          expect(page.read().shown).toEqual(initial);
        } finally {
          work.resolve();
          await page.close();
        }
      },
    ),
  );
});

it("undoing a held list change after new rows arrive shows exactly those rows and sends nothing", async () => {
  const stop = vi.spyOn(api, "schedule").mockResolvedValue();
  const unwatch = vi.spyOn(api, "unwatch").mockResolvedValue();
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("archive parent", "later parent 123", "later parent", "watch", "schedule"),
      fc.boolean(),
      fc.nat(19),
      fc.string({ maxLength: 8 }),
      async (key, newChild, ms, news) => {
        const page = await mount();
        const send = vi.fn(refresh);
        const url = "https://github.com/example/app/pull/5";
        const item = key === "watch" ? url : "schedule";
        const changed = [
          ...initial.map((one) => ({ ...one, updatedAt: 3, name: news })),
          agent("latest", newChild ? "parent" : "other"),
        ];
        try {
          await act(() => {
            const { held, endings } = page.read();
            if (key === "schedule") {
              endings.endSchedule(item);
            } else if (key === "watch") {
              endings.endWatch(url);
            } else {
              held.press(key, { said: "Done", ms: 20, send });
            }
            vi.advanceTimersByTime(ms);
          });
          await page.render(changed);
          const { held, shown, endings } = page.read();
          const archived = shown.filter((one) => one.archivedAt !== undefined).map((one) => one.id);
          expect(archived).toEqual(
            key === "archive parent" ? ["parent", "child", ...(newChild ? ["latest"] : [])] : [],
          );
          expect(shown.filter((one) => one.later !== undefined).map((one) => one.id)).toEqual(
            key.startsWith("later") ? ["parent"] : [],
          );
          expect(endings.keeps(item)).toBe(key !== "watch" && key !== "schedule");
          await act(() => {
            for (const key of held.presses.keys()) {
              held.undo(key);
            }
            hide();
            vi.advanceTimersByTime(5001);
          });
          expect(page.read().shown).toEqual(changed);
          expect(page.read().endings.keeps(item)).toBe(true);
          expect(send).not.toHaveBeenCalled();
          expect(stop).not.toHaveBeenCalled();
          expect(unwatch).not.toHaveBeenCalled();
        } finally {
          await page.close();
        }
      },
    ),
  );
});
