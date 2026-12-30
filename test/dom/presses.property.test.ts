// @vitest-environment jsdom
import { setImmediate as nextTurn } from "node:timers/promises";
import { createElement } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { went } = vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations = () => [];
  return { went: new Array<string>() };
});
vi.mock("../../web/hooks.ts", async (original) => ({
  ...(await original<object>()),
  back: () => went.push("back"),
  endSlide: () => 0,
  go: (path: string) => went.push(path),
  showInstead: (path: string) => went.push(path),
  useNarrow: () => true,
}));
vi.mock("../../web/haptics.ts", () => ({
  DRAG_SURFACE: ".drag-surface",
  tickDrag() {},
  ticks: () => undefined,
  ticksWhileHeld: () => ({ tick() {}, stop() {} }),
  ticksDrags: () => undefined,
}));
vi.mock("../../web/pull-to-talk.tsx", () => ({
  usePullToTalk: () => ({
    begin: () => ({ to() {}, release() {}, interrupt() {} }),
    view: null,
  }),
}));

import { storeDraft } from "../../web/draft.ts";
import { HeldPresses } from "../../web/held.tsx";
import { HoldNew } from "../../web/hold-new.tsx";
import { MenuContext, PlainMenuButton, useMenu } from "../../web/menu.tsx";
import { MessageBox } from "../../web/message-box.tsx";
import { useSwipeBack } from "../../web/swipe-back.ts";
import { CallButton } from "../../web/voice.tsx";
import { fc } from "../property.ts";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function mount(App: () => ReactNode): () => void {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(createElement(App)));
  went.length = 0;
  return () => {
    flushSync(() => root.unmount());
    host.remove();
    vi.clearAllTimers();
  };
}

const wait = (ms: number) => flushSync(() => void vi.advanceTimersByTime(ms));

/** Has `event` say that it happened `ago` milliseconds before the page hears of it. */
function hear(target: EventTarget, event: Event, ago = 0) {
  Object.defineProperty(event, "timeStamp", { value: performance.now() - ago });
  flushSync(() => void target.dispatchEvent(event));
}

const FINGER = {
  isPrimary: true,
  pointerType: "touch",
  bubbles: true,
  cancelable: true,
  button: 0,
  clientX: 22,
  clientY: 22,
};
let fingers = 0;

/** How the page hears of one press; the finger itself is down for `ms`. */
type Heard = {
  lift: "on time" | "late" | "lost" | "nothing but the click";
  late: number;
  gap: number;
  isSwitch: boolean;
};
const heard: fc.Arbitrary<Heard> = fc.record({
  lift: fc.constantFrom("on time", "late", "lost", "nothing but the click"),
  late: fc.integer({ min: 1, max: 1500 }),
  gap: fc.nat(300),
  isSwitch: fc.boolean(),
});

function press(button: HTMLElement, ms: number, { lift, late, gap, isSwitch }: Heard) {
  button.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => button });
  fingers += 1;
  const finger = { ...FINGER, pointerId: fingers };
  if (lift !== "nothing but the click") {
    hear(button, new PointerEvent("pointerdown", finger));
    wait(ms);
    if (lift !== "on time") {
      wait(late);
    }
    if (lift !== "lost") {
      hear(button, new PointerEvent("pointerup", finger), lift === "late" ? late : 0);
    }
  }
  wait(lift === "on time" || lift === "late" ? Math.min(gap, 50) : gap);
  // WebKit clicks the switch that ticks, which counts no presses.
  let target = button;
  if (isSwitch) {
    const knob = document.createElement("input");
    knob.type = "checkbox";
    knob.setAttribute("switch", "");
    button.append(knob);
    target = knob;
  }
  hear(target, new MouseEvent("click", { ...FINGER, detail: isSwitch ? 0 : 1 }));
  if (target !== button) {
    target.remove();
  }
  wait(1500);
}

const find = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) {
    throw new Error(`Missing ${selector}`);
  }
  return found;
};

/** Each case is a run of taps on one control, `ms` below its hold. */
const tapsBelow = (holdMs: number) =>
  fc.array(fc.tuple(fc.integer({ min: 1, max: holdMs - 1 }), heard), {
    minLength: 1,
    maxLength: 4,
  });

it("a tap on Send sends once and never queues, however its events arrive", async () => {
  let drafts = 0;
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 379 }), heard, async (ms, one) => {
      drafts += 1;
      const draft = `tap-${drafts}`;
      storeDraft(draft, ["hello"]);
      const send = vi.fn(async () => {});
      const queue = vi.fn(async () => {});
      const unmount = mount(() =>
        createElement(
          HeldPresses,
          null,
          createElement(MessageBox, {
            draft,
            model: "anthropic/claude-opus-4-6",
            onTask: async () => {},
            placeholder: "Message",
            send,
            queue,
            actionsRef: { current: null },
            sendsAtOnce: true,
          }),
        ),
      );
      try {
        press(find("button.send"), ms, one);
        // The menu goes once the animations it waits for have ended.
        await nextTurn();
        wait(500);
        expect([send.mock.calls.length, queue.mock.calls.length]).toEqual([1, 0]);
        expect(document.querySelector('[data-send-action="queue"]')).toBeNull();
      } finally {
        unmount();
      }
    }),
  );
});

it("each tap on the + starts one new agent and leaves no projects open, however its events arrive", async () => {
  const onPress = vi.fn();
  await fc.assert(
    fc.property(tapsBelow(260), (presses) => {
      onPress.mockClear();
      const unmount = mount(() =>
        createElement(HoldNew, {
          label: "New agent",
          recent: [{ id: "garden", name: "Garden" }],
          project: undefined,
          models: undefined,
          onPress,
          onStarted: async () => {},
        }),
      );
      try {
        for (const [i, [ms, one]] of presses.entries()) {
          press(find("button.new"), ms, one);
          expect(onPress).toHaveBeenCalledTimes(i + 1);
          expect(find("button.new").getAttribute("aria-expanded")).toBe("false");
          expect(went).toEqual([]);
        }
      } finally {
        unmount();
      }
    }),
  );
});

it("each tap on the voice button starts one voice chat and never Codex Live, however its events arrive", async () => {
  const onTap = vi.fn();
  const onHold = vi.fn();
  await fc.assert(
    fc.property(tapsBelow(450), (presses) => {
      onTap.mockClear();
      onHold.mockClear();
      const unmount = mount(() => createElement(CallButton, { onTap, onHold }));
      try {
        for (const [i, [ms, one]] of presses.entries()) {
          press(find("button.call"), ms, one);
          expect([onTap.mock.calls.length, onHold.mock.calls.length]).toEqual([i + 1, 0]);
        }
      } finally {
        unmount();
      }
    }),
  );
});

it("each tap on the menu button toggles the menu once, however its events arrive", async () => {
  const main = { current: document.createElement("main") };
  function Control() {
    const menu = useMenu(main, true, "threads");
    return createElement(
      MenuContext,
      { value: menu },
      createElement(PlainMenuButton, { onPress: menu.toggle }),
    );
  }
  await fc.assert(
    fc.property(tapsBelow(260), (presses) => {
      const unmount = mount(Control);
      try {
        for (const [i, [ms, one]] of presses.entries()) {
          press(find("[data-menu-button]"), ms, one);
          expect(find("[data-menu-button]").getAttribute("aria-expanded")).toBe(
            String(i % 2 === 0),
          );
        }
      } finally {
        unmount();
      }
    }),
  );
});

it("a hold still does what a hold does, also when its lift is heard of late", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 451, max: 3000 }),
      fc.constantFrom("on time" as const, "late" as const),
      heard,
      (ms, lift, one) => {
        const onTap = vi.fn();
        const onHold = vi.fn();
        const onPress = vi.fn();
        const unmount = mount(() => [
          createElement(CallButton, { key: "call", onTap, onHold }),
          createElement(HoldNew, {
            key: "new",
            label: "New agent",
            recent: [{ id: "garden", name: "Garden" }],
            project: undefined,
            models: undefined,
            onPress,
            onStarted: async () => {},
          }),
        ]);
        try {
          press(find("button.call"), ms, { ...one, lift });
          expect([onTap.mock.calls.length, onHold.mock.calls.length]).toEqual([0, 1]);
          press(find("button.new"), ms, { ...one, lift });
          expect(onPress).not.toHaveBeenCalled();
          expect(find("button.new").getAttribute("aria-expanded")).toBe("true");
        } finally {
          unmount();
        }
      },
    ),
  );
});

it("a project can be pressed after a hold on the + whose lift got lost", () => {
  const unmount = mount(() =>
    createElement(HoldNew, {
      label: "New agent",
      recent: [{ id: "garden", name: "Garden" }],
      project: undefined,
      models: undefined,
      onPress() {},
      onStarted: async () => {},
    }),
  );
  hear(find("button.new"), new PointerEvent("pointerdown", { ...FINGER, pointerId: 9001 }));
  wait(400);
  const item = find("[role='menuitem']");
  hear(item, new PointerEvent("pointerdown", { ...FINGER, pointerId: 9002 }));
  hear(item, new MouseEvent("click", { ...FINGER, detail: 1 }));
  expect(went).toHaveLength(1);
  expect(went[0]).toContain("garden");
  unmount();
});

function touch(target: Element, type: string, x: number, ago = 0) {
  const finger = { clientX: x, clientY: 180 };
  hear(
    target,
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: type === "touchend" ? [] : [finger],
      changedTouches: [finger],
    }),
    ago,
  );
}

const swipe = fc.record({
  by: fc.oneof(fc.integer({ min: 25, max: 90 }), fc.integer({ min: 125, max: 270 })),
  rests: fc.integer({ min: 60, max: 250 }),
  late: fc.nat(1500),
  // What tells of the lift.
  told: fc.constantFrom("touchend", "pointerup", "click", "hidden", "nothing"),
});

it.each(["menu", "back"] as const)(
  "a swipe settles where its finger let go, and opens nothing it only passed: %s",
  async (kind) => {
    const main = document.createElement("main");
    main.innerHTML = `<nav class="place-menu"><a class="place-link" href="/scheduled"></a></nav>
      <section class="${kind === "menu" ? "list" : "chat"}"><div class="scroll"></div></section>`;
    const [nav, link, screen, target] = ["nav", "a", "section", ".scroll"].map((selector) =>
      main.querySelector<HTMLElement>(selector),
    );
    if (!nav || !link || !screen || !target) {
      throw new Error("Missing screen");
    }
    link.getBoundingClientRect = () => new DOMRect(0, 150, 280, 60);
    Object.defineProperty(nav, "offsetWidth", { value: 280 });
    Object.defineProperty(screen, "clientWidth", { value: 390 });
    const ref = { current: main };
    let isOpen = false;
    function App() {
      const menu = useMenu(ref, kind === "menu", "threads");
      useSwipeBack(ref, kind === "back" ? "/" : undefined, "/a/rain");
      isOpen = menu.isOpen;
      return null;
    }
    await fc.assert(
      fc.property(swipe, ({ by, rests, late, told }) => {
        document.body.append(main);
        const unmount = mount(App);
        try {
          touch(target, "touchstart", 40);
          touch(target, "touchmove", 60);
          wait(20);
          touch(target, "touchmove", 40 + by);
          wait(rests + late);
          if (told === "touchend") {
            touch(target, "touchend", 40 + by, late);
          } else if (told === "pointerup") {
            const finger = { ...FINGER, clientX: 40 + by, clientY: 180 };
            hear(target, new PointerEvent("pointerup", finger), late);
          } else if (told === "click") {
            hear(target, new MouseEvent("click", FINGER));
          } else if (told === "hidden") {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
          wait(2500);
          expect(main.dataset["menuPeek"]).toBeUndefined();
          expect(screen.style.transition).not.toBe("none");
          const isFar = by > 120;
          const isLift = told === "touchend" || told === "pointerup";
          if (kind === "back") {
            expect(went).toEqual(isFar && isLift ? ["back"] : []);
          } else {
            expect(went).toEqual([]);
            // Rested there, the finger chooses in the menu, which is open then.
            expect(isOpen).toBe(isFar && (isLift || told === "nothing" || rests + late >= 260));
          }
        } finally {
          Reflect.deleteProperty(document, "visibilityState");
          unmount();
        }
      }),
    );
  },
);

it("a finger that rested midway for longer than a lift takes swipes on from where it is", async () => {
  const main = document.createElement("main");
  main.innerHTML = `<section class="chat"><div class="scroll"></div></section>`;
  const [screen, target] = ["section", ".scroll"].map((selector) =>
    main.querySelector<HTMLElement>(selector),
  );
  if (!screen || !target) {
    throw new Error("Missing screen");
  }
  Object.defineProperty(screen, "clientWidth", { value: 390 });
  const ref = { current: main };
  function App() {
    useSwipeBack(ref, "/", "/a/rain");
    return null;
  }
  await fc.assert(
    fc.property(
      fc.integer({ min: 25, max: 150 }),
      fc.integer({ min: 2000, max: 9000 }),
      fc.integer({ min: 12, max: 200 }),
      (first, rests, then) => {
        document.body.append(main);
        const unmount = mount(App);
        try {
          touch(target, "touchstart", 40);
          touch(target, "touchmove", 40 + first);
          wait(rests);
          expect(Number.parseFloat(screen.style.translate || "0")).toBe(0);
          wait(500);
          touch(target, "touchmove", 40 + first + then);
          expect(Number.parseFloat(screen.style.translate)).toBe(then);
          wait(100);
          touch(target, "touchend", 40 + first + then);
          wait(500);
          expect(went).toEqual(then > 117 ? ["back"] : []);
        } finally {
          unmount();
        }
      },
    ),
  );
});
