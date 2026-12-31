// @vitest-environment jsdom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useDragNew } from "../../web/drag-new.ts";
import { HeroPuff } from "../../web/hero-puff.ts";
import { HoldNew } from "../../web/hold-new.tsx";
import { letCloudOut, takeCloudBack } from "../../web/menu-cloud.ts";
import { usePinch } from "../../web/pinch.ts";
import { PullMotion } from "../../web/pull-motion.ts";
import { Recording } from "../../web/recording.tsx";
import { SkyMotion } from "../../web/sky-motion.ts";
import { SlippyMap } from "../../web/slippy-map.tsx";
import { ignoreRounds } from "../../web/stirring.ts";
import { scrollsFrom } from "../../web/strip-scroll.ts";
import { useSwipedResults } from "../../web/swipe-results.ts";
import { followSwipes } from "../../web/swipe.ts";

const pullSpies = vi.hoisted(() => ({
  begin: vi.fn(),
  to: vi.fn(),
  release: vi.fn(),
  interrupt: vi.fn(),
}));

vi.mock("../../web/pull-to-talk.tsx", () => ({
  usePullToTalk: () => ({
    begin: () => {
      pullSpies.begin();
      return {
        to: pullSpies.to,
        release: pullSpies.release,
        interrupt: pullSpies.interrupt,
      };
    },
    view: null,
  }),
}));

vi.mock("../../web/haptics.ts", () => ({
  DRAG_SURFACE: ".drag-surface",
  ticks: vi.fn(),
  ticksWhileHeld: () => ({ tick: vi.fn(), stop: vi.fn() }),
}));

vi.mock("../../web/hooks.ts", () => ({
  go: vi.fn(),
  newIn: (id: string | undefined) => (id === undefined ? "/new" : `/new?project=${id}`),
}));

vi.mock("../../web/answers.ts", () => ({
  answers: {
    projects: {
      known: () => ({ value: [] }),
    },
  },
}));

vi.mock("../../web/color-scheme.ts", () => ({
  useColorScheme: () => "light",
}));

vi.mock("../../web/home-screen.tsx", () => ({
  isIPhoneOrIPad: true,
}));

vi.mock("../../web/held.tsx", () => ({
  prefersReducedMotion: () => false,
}));

vi.mock("../../web/media.ts", () => ({
  mediaNow: () => undefined,
  stillUrl: () => undefined,
  useHeld: () => {},
  useMedia: () => undefined,
  useVisible: () => true,
}));

function makePointerEvent(type: string, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
    ...init,
  });
}

class FakeDOMMatrix {
  readonly e = 0;
  readonly f = 0;
}

function mount(render: () => React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(createElement(render)));
  return {
    host,
    unmount: () => {
      flushSync(() => root.unmount());
      host.remove();
    },
  };
}

function makeTouchEvent(
  type: string,
  touches: ReadonlyArray<{ clientX: number; clientY: number }>,
  changed: ReadonlyArray<{ clientX: number; clientY: number }> = touches,
  at = 100,
): Event {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches,
    changedTouches: changed,
  });
  Object.defineProperty(event, "timeStamp", { value: at });
  return event;
}

function asAnimation(value: unknown): Animation {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Minimal Animation double for jsdom.
  return value as Animation;
}

function makeAnimation(
  options: { finished?: Promise<void>; iterations?: number; onCancel?: () => void } = {},
): Animation {
  const finished = options.finished ?? Promise.resolve();
  const iterations = options.iterations ?? 1;
  const listeners = new Map<string, Set<EventListener>>();
  const animation = {
    finished,
    ready: Promise.resolve(),
    cancel: vi.fn(() => {
      options.onCancel?.();
      for (const listener of listeners.get("cancel") ?? []) {
        listener(new Event("cancel"));
      }
    }),
    addEventListener: (type: string, listener: EventListener) => {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    },
    effect: {
      getComputedTiming: () => ({ iterations }),
    },
  };
  return asAnimation(animation);
}

function makePullStage(): HTMLElement {
  const stage = document.createElement("div");
  Object.defineProperty(stage, "clientWidth", { value: 390 });
  stage.innerHTML = `
    <div class="pull-dim"></div>
    <div class="pull-words"></div>
    <div class="pull-sky">
      <div class="pull-cloud"><svg><path class="fluff"></path></svg></div>
    </div>
    <div class="pull-bar"><svg></svg><div class="pull-wave"><i></i><i></i></div></div>
  `;
  document.body.append(stage);
  return stage;
}

beforeEach(() => {
  pullSpies.begin.mockClear();
  pullSpies.to.mockClear();
  pullSpies.release.mockClear();
  pullSpies.interrupt.mockClear();

  vi.stubGlobal("DOMMatrix", FakeDOMMatrix);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.animate = vi.fn(() => makeAnimation());
  Element.prototype.getAnimations = vi.fn(() => []);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "elementsFromPoint");
  delete document.documentElement.dataset["draggingNew"];
  document.body.replaceChildren();
});

describe("Bug #1: PullMotion explicit phase & fly() RAF cleanup", () => {
  it("cancels fly() RAF and restores .sign visibility when stop() is called mid-flight", async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      callbacks.delete(id);
    });

    const stage = makePullStage();
    const sign = document.createElement("span");
    sign.className = "sign";
    document.body.append(sign);

    const onRest = vi.fn();
    const motion = new PullMotion(stage, false, onRest);
    expect(motion.motionPhase).toBe("pulling");

    motion.letGo();
    expect(motion.motionPhase).toBe("springing");

    const flight = motion.fly(() => sign);
    expect(motion.motionPhase).toBe("flying");

    // Step one frame so fly() discovers `sign` and hides it.
    const batch = [...callbacks.entries()];
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(performance.now() + 16);
    }
    expect(sign.style.visibility).toBe("hidden");
    expect(callbacks.size).toBeGreaterThan(0);

    // Stop mid-flight: all RAFs cancelled, sign visibility restored, promise resolves.
    motion.stop();
    expect(motion.motionPhase).toBe("idle");
    expect(sign.style.visibility).toBe("");
    expect(callbacks.size).toBe(0);
    await flight;
    expect(onRest).not.toHaveBeenCalled();
  });

  it("handles stop() during reduced-motion fly() without unhandled rejection", async () => {
    const stage = makePullStage();
    let rejectFade: ((reason?: unknown) => void) | undefined;
    const fadePromise = new Promise<void>((_resolve, reject) => {
      rejectFade = reject;
    });
    const fadeAnim = makeAnimation({
      finished: fadePromise,
      onCancel: () => rejectFade?.(new DOMException("Aborted", "AbortError")),
    });
    Element.prototype.animate = vi.fn(() => fadeAnim);

    const motion = new PullMotion(stage, true, vi.fn());
    const flight = motion.fly(() => undefined);
    expect(motion.motionPhase).toBe("flying");

    motion.stop();
    expect(motion.motionPhase).toBe("idle");
    await expect(flight).resolves.toBeUndefined();
  });
});

describe("Bug #2: HoldNew explicit phase & overlapping pointerdown", () => {
  it("calls pull.interrupt() when a second pointerdown overlaps an active pull", () => {
    const { unmount } = mount(() =>
      createElement(HoldNew, {
        label: "New",
        recent: [],
        project: undefined,
        models: undefined,
        onPress: vi.fn(),
        onStarted: async () => {},
      }),
    );

    const button = document.querySelector<HTMLButtonElement>("button.new");
    expect(button).not.toBeNull();
    button!.getBoundingClientRect = () => new DOMRect(300, 700, 56, 56);

    // First press + slide left to enter pulling phase.
    button!.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        clientX: 328,
        clientY: 728,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        clientX: 260,
        clientY: 728,
      }),
    );
    expect(pullSpies.begin).toHaveBeenCalledTimes(1);
    expect(pullSpies.to).toHaveBeenCalled();

    // Overlapping pointerdown on the button must interrupt the active pull exactly once.
    button!.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 2,
        pointerType: "touch",
        isPrimary: true,
        clientX: 328,
        clientY: 728,
      }),
    );
    expect(pullSpies.interrupt).toHaveBeenCalledTimes(1);

    unmount();
  });

  it("calls pull.interrupt() on unmount while pulling", () => {
    const { unmount } = mount(() =>
      createElement(HoldNew, {
        label: "New",
        recent: [],
        project: undefined,
        models: undefined,
        onPress: vi.fn(),
        onStarted: async () => {},
      }),
    );

    const button = document.querySelector<HTMLButtonElement>("button.new")!;
    button.getBoundingClientRect = () => new DOMRect(300, 700, 56, 56);

    button.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 10,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 328,
        clientY: 728,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 10,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 300,
        clientY: 728,
      }),
    );
    expect(pullSpies.begin).toHaveBeenCalledTimes(1);

    unmount();
    expect(pullSpies.interrupt).toHaveBeenCalledTimes(1);
  });
});

describe("Bug #3: useDragNew explicit phase & unmount/blur teardown", () => {
  it("cancels edgeScroll RAF, removes listeners, and clears data-dragging-new on unmount mid-drag", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      callbacks.delete(id);
    });
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [],
    });

    const onPress = vi.fn();
    const scroller = { current: document.createElement("div") };
    const { unmount } = mount(() =>
      createElement("button", { ...useDragNew(scroller, onPress), id: "drag-plus" }),
    );
    const button = document.querySelector<HTMLButtonElement>("#drag-plus")!;
    button.getBoundingClientRect = () => new DOMRect(100, 100, 44, 44);

    button.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 5,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 120,
        clientY: 120,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 5,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 160,
        clientY: 120,
      }),
    );

    expect(document.documentElement.dataset["draggingNew"]).toBe("");
    expect(button.dataset["dragging"]).toBe("");
    expect(callbacks.size).toBe(1);

    unmount();

    expect(document.documentElement.dataset["draggingNew"]).toBeUndefined();
    expect(button.dataset["dragging"]).toBeUndefined();
    expect(button.style.translate).toBe("");
    expect(callbacks.size).toBe(0);

    // Late pointerup after unmount must not trigger onPress.
    window.dispatchEvent(
      makePointerEvent("pointerup", {
        pointerId: 5,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 120,
        clientY: 120,
      }),
    );
    expect(onPress).not.toHaveBeenCalled();
  });

  it("cleans up on window blur mid-drag", () => {
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [],
    });
    const scroller = { current: null };
    const { unmount } = mount(() =>
      createElement("button", { ...useDragNew(scroller, vi.fn()), id: "drag-blur" }),
    );
    const button = document.querySelector<HTMLButtonElement>("#drag-blur")!;
    button.getBoundingClientRect = () => new DOMRect(100, 100, 44, 44);

    button.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 6,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 120,
        clientY: 120,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 6,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 160,
        clientY: 120,
      }),
    );
    expect(document.documentElement.dataset["draggingNew"]).toBe("");

    window.dispatchEvent(new Event("blur"));
    expect(document.documentElement.dataset["draggingNew"]).toBeUndefined();
    expect(button.dataset["dragging"]).toBeUndefined();
    expect(button.style.translate).toBe("");

    unmount();
  });
});

describe("Bug #4: usePinch explicit phase & unmount style restoration", () => {
  it("restores view.style.overflow and clears element transform on unmount mid-pinch", () => {
    const view = document.createElement("div");
    const element = document.createElement("div");
    element.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    view.append(element);
    document.body.append(view);

    const { unmount } = mount(() => {
      usePinch(view, element);
      return null;
    });

    view.dispatchEvent(
      makeTouchEvent("touchstart", [
        { clientX: 100, clientY: 150 },
        { clientX: 200, clientY: 150 },
      ]),
    );
    view.dispatchEvent(
      makeTouchEvent("touchmove", [
        { clientX: 50, clientY: 150 },
        { clientX: 250, clientY: 150 },
      ]),
    );

    expect(view.style.overflow).toBe("hidden");
    expect(element.style.transform).not.toBe("");
    expect(element.style.willChange).toBe("transform");

    unmount();

    expect(view.style.overflow).toBe("");
    expect(element.style.transform).toBe("");
    expect(element.style.willChange).toBe("");
    expect(element.style.transformOrigin).toBe("");
  });
});

describe("Bug #5: SlippyMap explicit phase, lostpointercapture & inline 2-finger pinch", () => {
  const baseProps = {
    pins: [],
    selectedId: undefined,
    pickedIds: new Set<string>(),
    routes: [
      {
        key: "r",
        color: "red",
        points: [
          { lat: 10, lng: -50 },
          { lat: 50, lng: 60 },
        ],
      },
    ],
    fitKey: "all",
    focusTrigger: 0,
    onSelect: vi.fn(),
  };

  it("clears dragging state and pointer map on lostpointercapture", () => {
    const { unmount } = mount(() =>
      createElement(SlippyMap, { ...baseProps, interactivePan: true, expanded: true }),
    );
    const map = document.querySelector<HTMLDivElement>(".slippy")!;

    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("pointerdown", {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX: 100,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(true);

    // Bubbled lostpointercapture from a child element must not cancel map dragging.
    const tiles = map.querySelector<HTMLDivElement>(".slippy-tiles")!;
    flushSync(() => {
      tiles.dispatchEvent(
        makePointerEvent("lostpointercapture", {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX: 110,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(true);

    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("lostpointercapture", {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX: 120,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(false);

    const beforePath = map.querySelector(".route-line")?.getAttribute("d");
    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("pointermove", {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX: 220,
          clientY: 100,
        }),
      );
    });
    expect(map.querySelector(".route-line")?.getAttribute("d")).toBe(beforePath);

    unmount();
  });

  it("supports 2-finger pinch when !interactivePan while ignoring 1-finger touch pan", async () => {
    const { unmount } = mount(() =>
      createElement(SlippyMap, { ...baseProps, interactivePan: false, expanded: false }),
    );
    const map = document.querySelector<HTMLDivElement>(".slippy")!;
    const routeSpan = () => {
      const [x0 = 0, , x1 = 0] = (map.querySelector(".route-line")?.getAttribute("d") ?? "")
        .split(/[ML,\s]+/)
        .filter(Boolean)
        .map(Number);
      return Math.abs(x1 - x0);
    };
    const initialSpan = routeSpan();

    // 1-finger touch does not pan or set dragging.
    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("pointerdown", {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX: 100,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(false);

    // 2nd finger enters pinching phase even though interactivePan is false.
    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("pointerdown", {
          pointerId: 2,
          pointerType: "touch",
          isPrimary: false,
          clientX: 160,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(true);

    // Spreading fingers zooms in, increasing projected route span.
    map.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 2,
        pointerType: "touch",
        isPrimary: false,
        clientX: 280,
        clientY: 100,
      }),
    );
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(routeSpan()).toBeGreaterThan(initialSpan);

    // Lifting one finger exits pinching back to idle in inline mode.
    flushSync(() => {
      map.dispatchEvent(
        makePointerEvent("pointerup", {
          pointerId: 2,
          pointerType: "touch",
          isPrimary: false,
          clientX: 280,
          clientY: 100,
        }),
      );
    });
    expect(map.hasAttribute("data-dragging")).toBe(false);

    unmount();
  });
});

describe("Supporting gesture & motion hygiene", () => {
  it("followSwipes calls swipes.end() on teardown mid-swipe", () => {
    const element = document.createElement("div");
    const target = document.createElement("span");
    element.append(target);
    document.body.append(element);

    const end = vi.fn();
    const stop = followSwipes(element, {
      start: () => "item",
      goes: () => true,
      move: vi.fn(),
      end,
    });

    target.dispatchEvent(
      makeTouchEvent("touchstart", [{ clientX: 100, clientY: 50 }], undefined, 0),
    );
    target.dispatchEvent(
      makeTouchEvent("touchmove", [{ clientX: 150, clientY: 50 }], undefined, 16),
    );
    stop();

    expect(end).toHaveBeenCalledWith("item", 0, 0, undefined);
  });

  it("useSwipedResults resets swipe state on touchcancel", () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    const list = document.createElement("div");
    scroller.append(list);
    document.body.append(scroller);

    const palette = document.createElement("div");
    palette.className = "palette";
    const input = document.createElement("input");
    palette.append(input);
    document.body.append(palette);
    input.focus();
    const blur = vi.spyOn(input, "blur");

    const { unmount } = mount(() => {
      useSwipedResults({ current: list });
      return null;
    });

    scroller.dispatchEvent(
      makeTouchEvent("touchstart", [{ clientX: 10, clientY: 200 }], undefined, 0),
    );
    scroller.dispatchEvent(
      makeTouchEvent("touchmove", [{ clientX: 10, clientY: 150 }], undefined, 20),
    );
    scroller.dispatchEvent(makeTouchEvent("touchcancel", [], [{ clientX: 10, clientY: 150 }], 30));
    scroller.dispatchEvent(makeTouchEvent("touchend", [], [{ clientX: 10, clientY: 150 }], 40));

    expect(blur).not.toHaveBeenCalled();
    unmount();
  });

  it("scrollsFrom cancels active touch and halts glide on blur", () => {
    const scroller = document.createElement("div");
    const strip = document.createElement("div");
    scroller.append(strip);
    document.body.append(scroller);

    const stop = scrollsFrom(strip, scroller);
    strip.dispatchEvent(
      makeTouchEvent("touchstart", [{ clientX: 10, clientY: 100 }], undefined, 0),
    );
    window.dispatchEvent(new Event("blur"));

    // Subsequent touchmove should be ignored cleanly.
    strip.dispatchEvent(makeTouchEvent("touchmove", [{ clientX: 10, clientY: 50 }], undefined, 20));
    expect(scroller.scrollTop).toBe(0);
    stop();
  });

  it("SkyMotion releases held flyer on window blur and stop() and ignores child lostpointercapture", () => {
    const sky = document.createElement("div");
    const flyer = document.createElement("div");
    flyer.className = "flyer";
    const busy = document.createElement("div");
    busy.className = "busy";
    flyer.append(busy);
    sky.append(flyer);
    document.body.append(sky);

    const motion = new SkyMotion(sky, () => null, vi.fn());
    busy.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 1,
        clientX: 50,
        clientY: 50,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 1,
        clientX: 80,
        clientY: 50,
      }),
    );
    expect(flyer.dataset["held"]).toBe("");

    // Implicit touch capture transferring from child .busy to .flyer bubbles lostpointercapture.
    busy.dispatchEvent(makePointerEvent("lostpointercapture", { pointerId: 1 }));
    expect(flyer.dataset["held"]).toBe("");

    // Losing capture on .flyer itself releases the held flyer.
    flyer.dispatchEvent(makePointerEvent("lostpointercapture", { pointerId: 1 }));
    expect(flyer.dataset["held"]).toBeUndefined();

    // Window blur also releases a held flyer.
    busy.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 2,
        clientX: 50,
        clientY: 50,
      }),
    );
    window.dispatchEvent(
      makePointerEvent("pointermove", {
        pointerId: 2,
        clientX: 80,
        clientY: 50,
      }),
    );
    expect(flyer.dataset["held"]).toBe("");
    window.dispatchEvent(new Event("blur"));
    expect(flyer.dataset["held"]).toBeUndefined();

    motion.stop();
  });

  it("HeroPuff cancels squish on window blur without popping", () => {
    const hero = document.createElement("div");
    const button = document.createElement("button");
    hero.append(button);
    document.body.append(hero);

    const onPop = vi.fn();
    const puff = new HeroPuff(hero, () => false, vi.fn(), onPop);

    hero.dispatchEvent(
      makePointerEvent("pointerdown", {
        button: 0,
        pointerId: 1,
        isPrimary: true,
        clientX: 50,
        clientY: 50,
      }),
    );
    expect(hero.dataset["squish"]).toBe("");

    window.dispatchEvent(new Event("blur"));
    expect(onPop).not.toHaveBeenCalled();

    puff.stop();
    expect(hero.dataset["squish"]).toBeUndefined();
  });

  it("takeCloudBack ignores infinite animations and respects generation tokens", async () => {
    const main = document.createElement("main");
    const cloud = document.createElement("div");
    cloud.className = "menu-cloud";
    const list = document.createElement("div");
    list.className = "list";
    main.append(cloud, list);
    document.body.append(main);

    const neverResolves = new Promise<void>(() => {});
    const infiniteAnim = makeAnimation({ finished: neverResolves, iterations: Infinity });
    cloud.getAnimations = vi.fn(() => [infiniteAnim]);
    list.getAnimations = vi.fn(() => []);

    letCloudOut(main);
    expect(main.dataset["cloudOut"]).toBe("under");

    await takeCloudBack(main);
    expect(main.dataset["cloudOut"]).toBeUndefined();

    // Generation token prevents an older takeCloudBack from clearing a newer letCloudOut.
    let resolveFirst: (() => void) | undefined;
    const finiteAnim = makeAnimation({
      finished: new Promise<void>((resolve) => {
        resolveFirst = resolve;
      }),
      iterations: 1,
    });
    cloud.getAnimations = vi.fn(() => [finiteAnim]);

    letCloudOut(main);
    const firstTake = takeCloudBack(main);
    delete main.dataset["cloudOut"];
    letCloudOut(main);
    expect(main.dataset["cloudOut"]).toBe("under");

    resolveFirst?.();
    await firstTake;
    expect(main.dataset["cloudOut"]).toBe("under");
  });

  it("ignoreRounds is idempotent when called more than once", () => {
    const original = Element.prototype.addEventListener;
    try {
      ignoreRounds();
      const patched = Element.prototype.addEventListener;
      ignoreRounds();
      expect(Element.prototype.addEventListener).toBe(patched);
    } finally {
      Element.prototype.addEventListener = original;
    }
  });

  it("Recording cleans up fullscreenchange listener on unmount", async () => {
    let resolveFullscreen: (() => void) | undefined;
    const requestFullscreen = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFullscreen = resolve;
        }),
    );

    const { unmount } = mount(() =>
      createElement(Recording, {
        src: "/api/files/demo.mp4",
        label: "Demo",
        size: { width: 400, height: 800 },
      }),
    );

    const video = document.querySelector("video")!;
    video.requestFullscreen = requestFullscreen;
    video.play = vi.fn(() => Promise.resolve());
    const addSpy = vi.spyOn(video, "addEventListener");

    // Start playing so full-screen button appears.
    flushSync(() => {
      document.querySelector<HTMLButtonElement>("button.plays")!.click();
    });
    flushSync(() => {
      video.dispatchEvent(new Event("playing"));
    });
    flushSync(() => {
      document.querySelector<HTMLButtonElement>("button.whole-screen")!.click();
    });
    expect(requestFullscreen).toHaveBeenCalled();

    // Unmount before requestFullscreen resolves: no fullscreenchange listener should be attached.
    unmount();
    resolveFullscreen?.();
    await Promise.resolve();
    expect(addSpy).not.toHaveBeenCalledWith(
      "fullscreenchange",
      expect.anything(),
      expect.anything(),
    );
  });
});
