// @vitest-environment jsdom
import { act as reactAct, createElement, memo } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

import { go, useAt } from "../../web/hooks.ts";
import { AppLinks, PlaceLinks } from "../../web/menu.tsx";
import { Notice } from "../../web/notice.tsx";

const act = (work: () => void | Promise<void>) =>
  reactAct(async () => {
    await work();
  });

const counts = { focus: 18, threads: 0, scheduled: 2 };
const problem = { text: "Couldn’t save it.", signedOut: false };

function NewButton() {
  const alreadyHere = useAt("/new");
  return createElement("button", {
    type: "button",
    "aria-label": "New thread",
    "aria-current": alreadyHere ? "page" : undefined,
  });
}

const MemoSidebar = memo(function Sidebar() {
  return createElement(
    "div",
    null,
    createElement(NewButton),
    createElement(PlaceLinks, { counts }),
    createElement(Notice, { problem }),
    createElement(AppLinks),
  );
});

afterEach(() => {
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});

const currentHrefs = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]')].map((a) =>
    a.getAttribute("href"),
  );

it("updates aria-current and route-dependent controls when navigating inside a memoized parent", async () => {
  history.replaceState(null, "", "/focus");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(() => {
    root.render(createElement(MemoSidebar));
  });
  expect(currentHrefs(host)).toEqual(["/focus"]);
  expect(host.querySelector('button[aria-label="New thread"]')?.getAttribute("aria-current")).toBe(
    null,
  );
  expect(host.textContent).toContain("Ask why");

  await act(() => {
    go("/archive");
  });
  expect(currentHrefs(host)).toEqual(["/archive"]);

  await act(() => {
    history.replaceState(null, "", "/focus");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(currentHrefs(host)).toEqual(["/focus"]);

  await act(() => {
    go("/settings");
  });
  expect(currentHrefs(host)).toEqual(["/settings"]);

  await act(() => {
    go("/new");
  });
  expect(currentHrefs(host)).toEqual([]);
  expect(host.querySelector('button[aria-label="New thread"]')?.getAttribute("aria-current")).toBe(
    "page",
  );
  expect(host.textContent).not.toContain("Ask why");

  await act(() => {
    root.unmount();
  });
});
