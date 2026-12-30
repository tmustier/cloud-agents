// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
import { useOpened } from "../../web/opened.ts";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NOW = 1_000_000;
const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: id,
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 1,
  updatedAt: 1,
  ...more,
});

let isHidden = false;
let hasFocus = true;
vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
  isHidden ? "hidden" : "visible",
);
vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
beforeEach(() => {
  vi.useFakeTimers();
  isHidden = false;
  hasFocus = true;
});

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  vi.useRealTimers();
});

function page() {
  const root = createRoot(document.createElement("div"));
  close = () => act(() => root.unmount());
  let opened: ReadonlySet<string> = new Set();
  function Page(of: { agents: Array<AgentRow>; id: string | undefined; isInThreads: boolean }) {
    opened = useOpened(of.agents, of.id, NOW, of.isInThreads);
    return null;
  }
  return {
    show: async (agents: Array<AgentRow>, id?: string, isInThreads = true) => {
      await act(async () => root.render(createElement(Page, { agents, id, isInThreads })));
      return [...opened];
    },
    opened: () => [...opened],
  };
}

const MINUTE = 60_000;
/** Puts the page out of sight, behind another window or back in front, and lets time pass there. */
async function be(where: "hidden" | "beside" | "here", ms: number) {
  isHidden = where === "hidden";
  hasFocus = where === "here";
  await act(async () => {
    window.dispatchEvent(new Event(hasFocus ? "focus" : "blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(ms);
  });
}

it("remembers each thread opened before it was done, until another place covers the list", async () => {
  const { show } = page();
  const unread = [row("a", { unread: true }), row("b", { unread: true }), row("c")];
  expect(await show(unread)).toEqual([]);
  expect(await show(unread, "a")).toEqual(["a"]);
  expect(await show([row("a"), row("b", { unread: true }), row("c")])).toEqual(["a"]);
  expect(await show([row("a"), row("b", { unread: true }), row("c")], "b")).toEqual(["a", "b"]);
  expect(await show([row("a"), row("b"), row("c")], "c")).toEqual(["a", "b"]);
  expect(await show([row("a"), row("b"), row("c")], undefined, false)).toEqual([]);
  expect(await show([row("a"), row("b"), row("c")])).toEqual([]);
});

const read = async (show: ReturnType<typeof page>["show"]) => {
  await show([row("a", { unread: true }), row("b", { unread: true })], "a");
  await show([row("a"), row("b", { unread: true })], "b");
  await show([row("a"), row("b")], "b");
};

it("keeps them through a glance at another app, but not after two minutes, and then in sight", async () => {
  const { show, opened } = page();
  await read(show);
  await be("hidden", MINUTE);
  await be("here", 5 * MINUTE);
  expect(opened()).toEqual(["a", "b"]);
  await be("hidden", 3 * MINUTE);
  expect(opened()).toEqual(["a", "b"]);
  await be("here", 0);
  expect(opened()).toEqual(["a", "b"]);
  await be("here", 1000);
  expect(opened()).toEqual(["b"]);
});

it("lets them go beside the window that is worked in, but not the one on screen", async () => {
  const { show, opened } = page();
  await read(show);
  await be("beside", MINUTE);
  expect(opened()).toEqual(["a", "b"]);
  await be("beside", 2 * MINUTE);
  expect(opened()).toEqual(["b"]);
  await show([row("a"), row("b")]);
  await be("here", MINUTE);
  expect(opened()).toEqual(["b"]);
  await be("beside", 3 * MINUTE);
  expect(opened()).toEqual([]);
});

it("keeps them while a frame in the page has the focus", async () => {
  const { show, opened } = page();
  await read(show);
  await act(async () => {
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(10 * MINUTE);
  });
  expect(opened()).toEqual(["a", "b"]);
  hasFocus = false;
  await act(async () => vi.advanceTimersByTime(3 * MINUTE));
  expect(opened()).toEqual(["b"]);
});

it("remembers one from Done that went to work again, and the family of a child that was read", async () => {
  const { show } = page();
  expect(await show([row("a")], "a")).toEqual([]);
  expect(await show([row("a", { status: "running" })], "a")).toEqual(["a"]);
  expect(await show([row("a")], "a")).toEqual(["a"]);
  const family = [row("p"), row("child", { parentId: "p", unread: true })];
  expect(await show(family, "child")).toEqual(["a", "p"]);
});

it("remembers nothing of a chat opened from a place that covers the list", async () => {
  const { show } = page();
  expect(await show([row("a", { unread: true })], "a", false)).toEqual([]);
});
