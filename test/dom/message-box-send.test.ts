// @vitest-environment jsdom
import { act as reactAct, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { ComposerActions } from "@earendil-works/elanor-react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { MessageChip } from "../../web/draft.ts";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (typeof Element.prototype.getAnimations !== "function") {
    Element.prototype.getAnimations = () => [];
  }
  if (globalThis.PointerEvent === undefined) {
    class FakePointerEvent extends MouseEvent {
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "touch";
        this.isPrimary = init.isPrimary ?? true;
      }
    }
    vi.stubGlobal("PointerEvent", FakePointerEvent);
  }
});

import { storeDraft } from "../../web/draft.ts";
import { HeldPresses } from "../../web/held.tsx";
import { MessageBox } from "../../web/message-box.tsx";
import type { Sent } from "../../web/message-box.tsx";

/** Has events carry the time of the false clock, as a browser's do. */
function useClock() {
  vi.useFakeTimers();
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
}

const act = (work: () => void | Promise<void>) =>
  reactAct(async () => {
    await work();
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function mountBox(draftId: string, initialText: string) {
  storeDraft(draftId, [initialText]);
  const sent: Array<Sent> = [];
  const queued: Array<Sent> = [];
  const actionsRef = createRef<ComposerActions<MessageChip> | null>();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(() => {
    root.render(
      createElement(
        HeldPresses,
        null,
        createElement(MessageBox, {
          draft: draftId,
          model: "anthropic/claude-opus-4-6",
          onTask: async () => {},
          placeholder: "Message this agent",
          send: async (message) => {
            sent.push(message);
          },
          queue: async (message) => {
            queued.push(message);
          },
          actionsRef,
          sendsAtOnce: true,
        }),
      ),
    );
  });
  const sendButton = () => {
    const button = host.querySelector<HTMLButtonElement>("button.send");
    if (button === null) {
      throw new Error("Send button missing");
    }
    return button;
  };
  return {
    host,
    sent,
    queued,
    sendButton,
    unmount: () => act(() => root.unmount()),
  };
}

it("still sends when pointerdown loses pointerup and click arrives after HOLD_MS", async () => {
  useClock();
  const box = await mountBox("send-lost-pointerup", "check image handling");
  try {
    const button = box.sendButton();
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 1,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector('[data-send-action="queue"]')).not.toBeNull();

    await act(() => {
      button.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
        }),
      );
    });

    await act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(box.sent.map((one) => one.text)).toEqual(["check image handling"]);
    expect(box.queued).toEqual([]);
    expect(document.querySelector('[data-send-action="queue"]')).toBeNull();
  } finally {
    await box.unmount();
  }
});

it("cancels the hold timer when pointerup lands outside the Send button", async () => {
  useClock();
  const box = await mountBox("send-off-button-up", "hello");
  try {
    const button = box.sendButton();
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 356,
          pointerId: 2,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 356,
          pointerId: 2,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(document.querySelector('[data-send-action="queue"]')).toBeNull();
  } finally {
    await box.unmount();
  }
});

it("keeps hold-to-queue working when releasing on Send and then tapping Queue", async () => {
  useClock();
  const box = await mountBox("send-hold-queue", "queue this");
  try {
    const button = box.sendButton();
    const elementFromPoint = vi.fn(() => button);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });

    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 3,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector('[data-send-action="queue"]')).not.toBeNull();

    await act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 3,
          pointerType: "touch",
        }),
      );
      button.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
        }),
      );
    });
    expect(box.sent).toEqual([]);
    expect(document.querySelector('[data-send-action="queue"]')).not.toBeNull();

    const queueItem = document.querySelector<HTMLElement>('[data-send-action="queue"]');
    if (queueItem === null) {
      throw new Error("Queue item missing");
    }
    await act(() => {
      queueItem.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
      queueItem.click();
    });
    expect(box.queued.map((one) => one.text)).toEqual(["queue this"]);
    expect(box.sent).toEqual([]);
  } finally {
    await box.unmount();
  }
});

it("sends immediately when tapping Send while the queue menu is already open", async () => {
  useClock();
  const box = await mountBox("send-while-menu-open", "send now");
  try {
    const button = box.sendButton();
    const elementFromPoint = vi.fn(() => button);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });

    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 4,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(400);
    });
    await act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 4,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 5,
          pointerType: "touch",
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 5,
          pointerType: "touch",
        }),
      );
      button.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
        }),
      );
    });
    expect(box.sent.map((one) => one.text)).toEqual(["send now"]);
  } finally {
    await box.unmount();
  }
});

it("queues once on slide-to-queue release without double-sending on a trailing click", async () => {
  useClock();
  const box = await mountBox("send-slide-to-queue", "slide queue");
  try {
    const button = box.sendButton();
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 6,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(400);
    });
    const queueItem = document.querySelector<HTMLElement>('[data-send-action="queue"]');
    if (queueItem === null) {
      throw new Error("Queue item missing");
    }
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => queueItem,
    });
    await act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 300,
          clientY: 680,
          pointerId: 6,
          pointerType: "touch",
        }),
      );
      queueItem.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 300,
          clientY: 680,
        }),
      );
    });
    expect(box.queued.map((one) => one.text)).toEqual(["slide queue"]);
    expect(box.sent).toEqual([]);
  } finally {
    await box.unmount();
  }
});

it("dismisses the queue menu on outside press even when no trailing click followed the hold release", async () => {
  useClock();
  const outside = document.createElement("div");
  document.body.append(outside);
  const box = await mountBox("send-outside-dismiss", "dismiss me");
  try {
    const button = box.sendButton();
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => button,
    });
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 7,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector('[data-send-action="queue"]')).not.toBeNull();
    await act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 7,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      outside.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          clientX: 40,
          clientY: 40,
          pointerId: 8,
          pointerType: "touch",
        }),
      );
      outside.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          clientX: 40,
          clientY: 40,
        }),
      );
    });
    await act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-send-action="queue"]')).toBeNull();
  } finally {
    await box.unmount();
  }
});

it("cancels the hold timer on touchend if pointerup is dropped on touch", async () => {
  useClock();
  const box = await mountBox("send-touchend-cancel", "hello touch");
  try {
    const button = box.sendButton();
    await act(() => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
          pointerId: 9,
          pointerType: "touch",
        }),
      );
    });
    await act(() => {
      const touchEnd = new Event("touchend", { bubbles: true, cancelable: true });
      Object.defineProperty(touchEnd, "touches", { value: [] });
      Object.defineProperty(touchEnd, "changedTouches", {
        value: [{ clientX: 360, clientY: 740 }],
      });
      window.dispatchEvent(touchEnd);
    });
    await act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(document.querySelector('[data-send-action="queue"]')).toBeNull();
    await act(() => {
      button.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 360,
          clientY: 740,
        }),
      );
    });
    expect(box.sent.map((one) => one.text)).toEqual(["hello touch"]);
  } finally {
    await box.unmount();
  }
});

it("takes a second tap where Send was for Send, not for the microphone that took its place", async () => {
  useClock();
  const getUserMedia = vi.fn(() =>
    Promise.reject(
      Object.assign(new Error("The request is not allowed."), { name: "NotAllowedError" }),
    ),
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal("MediaRecorder", class {});
  HTMLElement.prototype.checkVisibility ??= () => true;
  const box = await mountBox("send-twice", "check image handling");
  const microphone = () => {
    const button = box.host.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]');
    if (button === null) {
      throw new Error("Microphone button missing");
    }
    return button;
  };
  try {
    await act(() => box.sendButton().click());
    expect(box.sent.map((one) => one.text)).toEqual(["check image handling"]);
    await act(() => {
      vi.advanceTimersByTime(100);
    });
    await act(() => microphone().click());
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(box.host.querySelector(".notice")).toBeNull();

    await act(() => {
      vi.advanceTimersByTime(500);
    });
    await act(() => {
      microphone().click();
      // WebKit asks the person again only within the press itself.
      expect(getUserMedia).toHaveBeenCalledOnce();
    });
    expect(box.host.querySelector(".notice")?.textContent).toContain(
      "Your browser didn’t let this page use the microphone.",
    );
    expect(box.host.querySelector(".notice button")?.textContent).toBe("Ask why");
  } finally {
    await box.unmount();
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
