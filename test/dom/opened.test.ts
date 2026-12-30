// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/agent-row.ts";
import { useOpened } from "../../web/opened.ts";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
afterAll(() => {
  vi.unstubAllGlobals();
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

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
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
    putAway: async () => {
      const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      state.mockRestore();
      return [...opened];
    },
  };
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

it("forgets them as the page is put away, but not the one on screen", async () => {
  const { show, putAway } = page();
  await show([row("a", { unread: true }), row("b", { unread: true })], "a");
  await show([row("a"), row("b", { unread: true })], "b");
  await show([row("a"), row("b")], "b");
  expect(await putAway()).toEqual(["b"]);
  await show([row("a"), row("b")]);
  expect(await putAway()).toEqual([]);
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
