// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Sizing, useSizing, ViewCover } from "../../web/view-cover.tsx";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

it("gives views their whole time to say their size once the chat could be shown", () => {
  let isWaiting = false;
  function Chat({ isCovered }: { isCovered: boolean }) {
    const { waiting, views } = useSizing(isCovered);
    isWaiting = waiting;
    return createElement(
      Sizing,
      { value: views.hold },
      createElement(ViewCover, { kind: "file", id: "never-says" }),
    );
  }
  const root = createRoot(document.createElement("div"));
  const show = (isCovered: boolean) => {
    act(() => {
      root.render(createElement(Chat, { isCovered }));
    });
  };

  show(true);
  pass(5000);
  show(false);
  pass(1400);
  expect(isWaiting).toBe(true);
  pass(200);
  expect(isWaiting).toBe(false);
  act(() => {
    root.unmount();
  });
});
