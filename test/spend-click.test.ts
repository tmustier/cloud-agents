import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("../web/haptics.ts", () => ({ DRAG_SURFACE: ".drag-surface" }));

import { spendClick } from "../web/swipe.ts";

class FakeTarget {
  readonly listeners = new Map<string, Array<(event: FakeEvent) => void>>();

  addEventListener(
    type: string,
    listener: (event: FakeEvent) => void,
    options?: { signal?: AbortSignal },
  ) {
    if (options?.signal?.aborted) {
      return;
    }
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
    options?.signal?.addEventListener("abort", () => {
      const current = this.listeners.get(type);
      if (current !== undefined) {
        this.listeners.set(
          type,
          current.filter((item) => item !== listener),
        );
      }
    });
  }

  dispatch(type: string, event: FakeEvent) {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
  }
}

type FakeEvent = {
  detail: number;
  target: { closest: () => null; matches: (selector: string) => boolean };
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

function makeEvent(detail: number, isSwitch = false): FakeEvent {
  const event: FakeEvent = {
    detail,
    target: {
      closest: () => null,
      matches: (selector) => isSwitch && selector === "input[switch]",
    },
    defaultPrevented: false,
    stopped: false,
    preventDefault: () => {
      event.defaultPrevented = true;
    },
    stopPropagation: () => {
      event.stopped = true;
    },
  };
  return event;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("stops a WebKit switch tap click with detail 0 without preventing its default toggle", () => {
  const fakeWindow = new FakeTarget();
  vi.stubGlobal("window", fakeWindow);

  spendClick();
  const switchClick = makeEvent(0, true);
  fakeWindow.dispatch("click", switchClick);
  expect(switchClick.stopped).toBe(true);
  expect(switchClick.defaultPrevented).toBe(false);

  const followUp = makeEvent(1, false);
  fakeWindow.dispatch("click", followUp);
  expect(followUp.stopped).toBe(false);
});

it("prevents and stops a pointer click with detail 1, and lets programmatic clicks pass", () => {
  const fakeWindow = new FakeTarget();
  vi.stubGlobal("window", fakeWindow);

  spendClick();
  const synthetic = makeEvent(0, false);
  fakeWindow.dispatch("click", synthetic);
  expect(synthetic.stopped).toBe(false);
  expect(synthetic.defaultPrevented).toBe(false);

  const pointerClick = makeEvent(1, false);
  fakeWindow.dispatch("click", pointerClick);
  expect(pointerClick.stopped).toBe(true);
  expect(pointerClick.defaultPrevented).toBe(true);
});

it("aborts on keydown or pointerdown so later activations are never swallowed", () => {
  const fakeWindow = new FakeTarget();
  vi.stubGlobal("window", fakeWindow);

  spendClick();
  fakeWindow.dispatch("keydown", makeEvent(0, false));
  const afterKey = makeEvent(0, true);
  fakeWindow.dispatch("click", afterKey);
  expect(afterKey.stopped).toBe(false);

  spendClick();
  fakeWindow.dispatch("pointerdown", makeEvent(0, false));
  const afterPointer = makeEvent(1, false);
  fakeWindow.dispatch("click", afterPointer);
  expect(afterPointer.stopped).toBe(false);
});
