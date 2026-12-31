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

import { followPull } from "../../web/decision.tsx";
import { storeDraft } from "../../web/draft.ts";
import { useDragNew } from "../../web/drag-new.ts";
import { HeldPresses, useHeld } from "../../web/held.tsx";
import { HoldNew } from "../../web/hold-new.tsx";
import { MenuContext, PlainMenuButton, useMenu } from "../../web/menu.tsx";
import { MessageBox } from "../../web/message-box.tsx";
import { SlippyMap } from "../../web/slippy-map.tsx";
import { useSwipeBack } from "../../web/swipe-back.ts";
import { CallButton } from "../../web/voice.tsx";
import { fc } from "../property.ts";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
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

/** The one-shot timers begun by `landing` for which WebKit has the click wait: `web/rest-timer.ts`. */
function timersOf(landing: () => void): Array<number> {
  const waits: Array<number> = [];
  const begun = vi.spyOn(globalThis, "setTimeout");
  try {
    landing();
    for (const [, ms = 0] of begun.mock.calls) {
      if (ms > 0 && ms <= 400) {
        waits.push(ms);
      }
    }
  } finally {
    begun.mockRestore();
  }
  return waits;
}

function press(button: HTMLElement, ms: number, { lift, late, gap, isSwitch }: Heard) {
  button.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => button });
  fingers += 1;
  const finger = { ...FINGER, pointerId: fingers };
  if (lift !== "nothing but the click") {
    expect(
      timersOf(() => hear(button, new PointerEvent("pointerdown", finger))),
      "one-shot timers that would hold back the click of a lost lift",
    ).toEqual([]);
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

/** One finger that moves by `moves`, rests for `rests` after the first of them, and may lift without a word. */
const dragged = fc.record({
  first: fc.integer({ min: 50, max: 150 }),
  // A notification goes by itself after five seconds.
  rests: fc.integer({ min: 1, max: 2900 }),
  goesOn: fc.boolean(),
  then: fc.integer({ min: 50, max: 250 }),
  lift: fc.constantFrom("heard", "lost"),
});
type Dragged = {
  /** How far what is dragged stands from its place. */
  off: () => number;
  /** Whether letting go there did something. */
  isDone: () => boolean;
  down: () => void;
  move: (by: number) => void;
  up: (by: number) => void;
  stop: () => void;
};

const pointerDrag = (target: () => HTMLElement, moves: () => EventTarget) => {
  fingers += 1;
  const finger = { ...FINGER, pointerId: fingers };
  const at = (by: number) => ({ ...finger, clientX: 22, clientY: 22 + by });
  return {
    down: () => hear(target(), new PointerEvent("pointerdown", at(0))),
    move: (by: number) => hear(moves(), new PointerEvent("pointermove", at(by))),
    up: (by: number) => hear(moves(), new PointerEvent("pointerup", at(by))),
  };
};
const offOf = (element: HTMLElement | null) =>
  Number.parseFloat(element?.style.translate.split(" ").at(-1) || "0");

const toast = () => document.querySelector<HTMLElement>(".toast");
const toastOrPage = () => toast() ?? document.body;

const drags = {
  "a notification": (): Dragged => {
    let report: ReturnType<typeof useHeld>["report"] | undefined;
    function Reports() {
      ({ report } = useHeld());
      return null;
    }
    const stop = mount(() => createElement(HeldPresses, null, createElement(Reports)));
    flushSync(() => report?.("Saved"));
    return {
      ...pointerDrag(toastOrPage, toastOrPage),
      off: () => offOf(toast()),
      isDone: () => toast() === null,
      stop,
    };
  },
  "a view pulled down": (): Dragged => {
    const bar = document.createElement("footer");
    const view = document.createElement("dialog");
    view.append(bar);
    document.body.append(view);
    let isClosed = false;
    const unfollow = followPull(bar, view, () => {
      isClosed = true;
    });
    const say = (type: string, y: number) => {
      const finger = { clientX: 20, clientY: y };
      const touches = type === "touchend" ? [] : [finger];
      hear(bar, Object.assign(new Event(type), { touches, changedTouches: [finger] }));
    };
    return {
      down: () => say("touchstart", 0),
      move: (by) => say("touchmove", by),
      up: (by) => say("touchend", by),
      off: () => offOf(view),
      isDone: () => isClosed,
      stop: () => {
        unfollow();
        view.remove();
      },
    };
  },
  "a dragged +": (): Dragged => {
    const project = document.createElement("div");
    project.dataset["new"] = "/new?project=garden";
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [project],
    });
    const scroller = { current: null };
    function Plus() {
      return createElement("button", { ...useDragNew(scroller, () => {}), id: "plus" });
    }
    const stop = mount(Plus);
    const plus = find("#plus");
    return {
      ...pointerDrag(
        () => plus,
        () => window,
      ),
      off: () => offOf(plus),
      isDone: () => went.length > 0,
      stop,
    };
  },
};

it.each(Object.entries(drags))(
  "%s goes back when nothing is heard of its finger, and follows one that only rested",
  async (name, begin) => {
    await fc.assert(
      fc.asyncProperty(dragged, async ({ first, rests, goesOn, then, lift }) => {
        const one = begin();
        try {
          one.down();
          one.move(first);
          // React draws what a move did a moment later.
          await nextTurn();
          expect(one.off()).toBe(first);
          wait(rests);
          expect(one.off()).toBe(rests < 2000 ? first : 0);
          expect(one.isDone()).toBe(false);
          if (goesOn) {
            one.move(then);
            await nextTurn();
            expect(one.off()).toBe(then);
          }
          if (lift === "heard" && (goesOn || rests < 2000)) {
            one.up(goesOn ? then : first);
            expect(one.isDone()).toBe(
              (goesOn ? then : first) > 70 || name !== "a view pulled down",
            );
          } else {
            wait(2000);
            expect(one.isDone()).toBe(false);
          }
          expect(one.off()).toBe(0);
        } finally {
          one.stop();
        }
      }),
    );
  },
);

it("a finger that left a map without a word doesn't make the next one zoom", async () => {
  Element.prototype.setPointerCapture = () => {};
  const point = { lat: 10, lng: -50 };
  const other = { lat: 50, lng: 60 };
  const unmount = mount(() =>
    createElement(SlippyMap, {
      pins: [],
      selectedId: undefined,
      pickedIds: new Set<string>(),
      routes: [{ key: "way", color: "red", points: [point, other] }],
      fitKey: "all",
      interactivePan: true,
      expanded: true,
      focusTrigger: 0,
      centerTarget: undefined,
      onSelect() {},
    }),
  );
  try {
    const map = find(".slippy");
    const way = () => {
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = (
        map.querySelector(".route-line")?.getAttribute("d") ?? ""
      )
        .split(/[ML,\s]+/)
        .filter(Boolean)
        .map(Number);
      return { at: x0, wide: Math.round(x1 - x0), high: Math.round(y1 - y0) };
    };
    const say = async (type: string, pointerId: number, clientX: number) => {
      hear(map, new PointerEvent(type, { ...FINGER, pointerId, clientX, clientY: 100 }));
      for (let turn = 0; turn < 4; turn += 1) {
        await nextTurn();
        wait(20);
      }
    };
    await say("pointerdown", 9101, 100);
    await say("pointermove", 9101, 120);
    // Nothing says that it left.
    const before = way();
    await say("pointerdown", 9102, 250);
    await say("pointermove", 9102, 330);
    const after = way();
    expect(before.wide).not.toBe(0);
    expect([after.wide, after.high]).toEqual([before.wide, before.high]);
    expect(after.at - before.at).toBeCloseTo(80, 0);
  } finally {
    unmount();
  }
});
