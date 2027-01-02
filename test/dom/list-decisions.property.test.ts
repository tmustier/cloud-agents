// @vitest-environment jsdom
import { act as reactAct, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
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
import { heldKey } from "../../web/held-machine.ts";
import type { HeldTarget } from "../../web/held-machine.ts";
import { HeldPresses, useHeld } from "../../web/held.tsx";
import { useBringBack, useWithoutAway } from "../../web/away.ts";
import { useEndings } from "../../web/endings.ts";
import { LiveAnswers } from "../../web/live-answers.ts";
import { NextSteps } from "../../web/next-steps.tsx";
import { Questions } from "../../web/questions.tsx";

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
  show();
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

function show() {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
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
        const target: Exclude<HeldTarget, { kind: "other" }> = isLater
          ? { kind: "later", agentId: "child", until: "news" }
          : kind === "batch"
            ? { kind: "archive", ids: ["parent", "other"] }
            : { kind: "archive", ids: ["parent"] };
        const key = heldKey(target);
        const press = (of: Exclude<HeldTarget, { kind: "other" }>) => {
          const actionKey = heldKey(of);
          page.read().held.press(actionKey, {
            target: of,
            said: "Done",
            ms: 20,
            send: () => {
              begun.push(actionKey);
              return work.promise;
            },
          });
        };
        try {
          await act(() => {
            if (overlap) {
              press(
                isLater
                  ? { kind: "later", agentId: "child", until: 999 }
                  : { kind: "archive", ids: ["child"] },
              );
            }
            press(target);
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
  const stop = vi.spyOn(api, "schedule").mockResolvedValue("ok");
  const unwatch = vi.spyOn(api, "unwatch").mockResolvedValue();
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(
        "archive parent",
        "later parent 123",
        "later parent news",
        "later parent pin",
        "watch",
        "schedule",
      ),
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
              const target: Exclude<HeldTarget, { kind: "other" }> =
                key === "archive parent"
                  ? { kind: "archive", ids: ["parent"] }
                  : key === "later parent 123"
                    ? { kind: "later", agentId: "parent", until: 123 }
                    : key === "later parent news"
                      ? { kind: "later", agentId: "parent", until: "news" }
                      : { kind: "later", agentId: "parent", until: "pin" };
              held.press(heldKey(target), { target, said: "Done", ms: 20, send });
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

const press = (button: HTMLButtonElement) =>
  act(async () => {
    button.click();
    await Promise.resolve();
  });

it("does not carry a finger or a retry key to the same suggestion on a new entry", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("Yes", "No", "Yes, later", "Archive"),
      fc.boolean(),
      fc.nat(1000),
      async (text, fails, entry) => {
        const box = document.createElement("div");
        const root = createRoot(box);
        const calls: Array<{ about: number; key?: string }> = [];
        const draw = (about: number, catchingUp = false) =>
          act(() =>
            root.render(
              createElement(NextSteps, {
                about,
                ready: true,
                busy: false,
                catchingUp,
                replies: text === "Archive" ? [] : [text],
                onArchive:
                  text === "Archive"
                    ? async () => {
                        calls.push({ about });
                      }
                    : undefined,
                box: new LiveAnswers(),
                onToggle: () => {
                  calls.push({ about });
                },
                send: async (reply, key) => {
                  calls.push({ about, key });
                  if (reply !== text || (fails && calls.length === 1)) {
                    throw new Error("Try again");
                  }
                },
              }),
            ),
          );
        const button = () => {
          const found = box.querySelector<HTMLButtonElement>("button.step");
          if (!found) {
            throw new Error("No step");
          }
          return found;
        };
        try {
          await draw(entry, true);
          expect(button().closest("[inert]")).not.toBeNull();
          await draw(entry);
          const down = button();
          await draw(entry + 1);
          await press(down);
          expect(calls).toEqual([]);
          await press(button());
          const direct = text === "Yes" || text === "No";
          expect(calls[0]?.about).toBe(entry + 1);
          expect(calls[0]?.key !== undefined).toBe(direct);
          if (direct && fails) {
            await press(button());
            expect(calls[1]).toEqual(calls[0]);
          }
          if (direct) {
            expect(box.querySelector("button.step:not(:disabled)")).toBeNull();
          }
          await draw(entry + 2);
          await press(button());
          expect(calls.at(-1)?.about).toBe(entry + 2);
          if (direct) {
            expect(calls.at(-1)?.key).not.toBe(calls[0]?.key);
          }
        } finally {
          await act(() => root.unmount());
        }
      },
    ),
  );
});

it("a changed group keeps the undo but not the skip button of the group it replaces", async () => {
  const skip = vi.spyOn(api, "skip").mockResolvedValue();
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.boolean(), fc.nat(2), async (wasHeld, sent, count) => {
      const box = document.createElement("div");
      const root = createRoot(box);
      const asks = Array.from({ length: count + 1 }, (_, i) => ({
        id: `q${i}`,
        question: `Keep ${i}?`,
        options: [{ label: "Yes" }, { label: "No" }],
      }));
      const extra = { id: "next", question: "Next?", options: [] };
      const draw = (more: boolean) =>
        act(() =>
          root.render(
            createElement(
              HeldPresses,
              null,
              createElement(Questions, {
                agent: { ...agent("a"), asks: more ? [...asks, extra] : asks },
                onAnswered: refresh,
              }),
            ),
          ),
        );
      const button = () => {
        const found = box.querySelector<HTMLButtonElement>("button.skip");
        if (!found) {
          throw new Error("No skip");
        }
        return found;
      };
      skip.mockClear();
      show();
      try {
        await draw(false);
        const down = button();
        if (wasHeld) {
          await act(() => down.click());
        }
        if (wasHeld && sent) {
          await act(async () => {
            hide();
            await Promise.resolve();
          });
        }
        await draw(true);
        if (!wasHeld) {
          await act(() => down.click());
        }
        if (wasHeld && !sent) {
          expect(box.textContent).toContain("Undo");
        }
        if (!wasHeld) {
          expect(box.textContent).not.toContain("Undo");
        }
        if (wasHeld && sent) {
          await act(() => button().click());
        }
        await act(async () => {
          hide();
          await Promise.resolve();
        });
        const ids = skip.mock.calls.flatMap(([, ids]) => ids);
        expect(ids).toEqual(
          wasHeld ? [...asks.map(({ id }) => id), ...(sent ? [extra.id] : [])] : [],
        );
      } finally {
        await act(() => root.unmount());
      }
    }),
  );
});
