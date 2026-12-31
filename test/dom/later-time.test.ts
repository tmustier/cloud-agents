// @vitest-environment jsdom
import { act as reactAct, createElement } from "react";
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
import { HeldPresses } from "../../web/held.tsx";
import { ListWrites, listWrites } from "../../web/list-writes.ts";
import { askLater, LaterDialog } from "../../web/later-dialog.tsx";

const act = (work: () => void) => reactAct(work);

afterEach(() => {
  vi.restoreAllMocks();
});

it("still offers the field for a time when the browser refuses to open its picker", () => {
  const showPicker = vi.fn(() => {
    throw new DOMException("requires user activation", "NotAllowedError");
  });
  HTMLInputElement.prototype.showPicker = showPicker;
  HTMLDialogElement.prototype.showModal = vi.fn(function open(this: HTMLDialogElement) {
    this.open = true;
  });
  const uncaught = vi.fn((event: ErrorEvent) => event.preventDefault());
  window.addEventListener("error", uncaught);
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      createElement(
        ListWrites,
        { value: listWrites(() => {}) },
        createElement(HeldPresses, null, createElement(LaterDialog, { agents: [] })),
      ),
    ),
  );
  act(() => askLater({ id: "a", name: "Look" }));
  const line = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Pick a time",
  );
  act(() => line?.click());

  expect(showPicker).toHaveBeenCalledOnce();
  expect(uncaught).not.toHaveBeenCalled();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Until");
  act(() => root.unmount());
  window.removeEventListener("error", uncaught);
});
