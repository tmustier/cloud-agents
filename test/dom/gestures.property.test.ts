// @vitest-environment jsdom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useDragNew } from "../../web/drag-new.ts";
import { back, endSlide, go } from "../../web/hooks.ts";
import { glidesUnderFinger } from "../../web/row-glide.ts";
import { scrollsFrom } from "../../web/strip-scroll.ts";
import { afterSwipe, useSwipeBack } from "../../web/swipe-back.ts";
import { MenuContext, PlainMenuButton, useMenu } from "../../web/menu.tsx";
import { fc } from "../property.ts";

vi.mock("../../web/hooks.ts", () => ({
  MODELS_PATH: "/models",
  back: vi.fn(),
  endSlide: vi.fn(),
  go: vi.fn(),
  useNarrow: () => true,
}));
vi.mock("../../web/haptics.ts", () => ({
  DRAG_SURFACE: ".drag-surface",
  tickDrag: vi.fn(),
  ticksWhileHeld: () => ({ tick: vi.fn(), stop: vi.fn() }),
}));

vi.mock("../../web/home-screen.tsx", () => ({}));
vi.mock("../../web/held.tsx", () => ({ prefersReducedMotion: () => true }));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "elementsFromPoint");
  document.body.replaceChildren();
});

function mount(App: () => React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = () => flushSync(() => root.render(createElement(App)));
  draw();
  return {
    draw,
    unmount() {
      root.unmount();
      host.remove();
    },
  };
}

function fire(target: EventTarget, event: Event, at: number) {
  Object.defineProperty(event, "timeStamp", { value: at });
  return !target.dispatchEvent(event);
}

function touch(
  target: Element,
  type: string,
  at: number,
  clientX: number,
  clientY: number,
  another = false,
) {
  const finger = { clientX, clientY };
  const touches = type === "touchend" || type === "touchcancel" ? [] : [finger];
  if (another) {
    touches.push({ clientX: 300, clientY: 500 });
  }
  return fire(
    target,
    Object.assign(new Event(type, { cancelable: true, bubbles: true }), {
      touches,
      changedTouches: [finger],
    }),
    at,
  );
}

const press = fc.record({
  follow: fc.constantFrom("switch", "button", "none", "keyboard"),
  dx: fc.integer({ min: -12, max: 12 }),
  dy: fc.integer({ min: -12, max: 12 }),
  cancel: fc.boolean(),
});

it("each phone menu tap toggles once, even when WebKit clicks its switch or another press follows immediately", async () => {
  const ref = { current: document.createElement("main") };
  function Control() {
    const menu = useMenu(ref, true, "threads");
    return createElement(
      MenuContext,
      { value: menu },
      createElement(PlainMenuButton, { onPress: menu.toggle }),
    );
  }
  const { unmount } = mount(Control);
  const button = document.querySelector("button");
  if (!button) {
    throw new Error("Missing menu");
  }
  button.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44);
  const knob = document.createElement("input");
  knob.type = "checkbox";
  knob.setAttribute("switch", "");
  button.append(knob);
  const open = () => button.getAttribute("aria-expanded") === "true";
  try {
    await fc.assert(
      fc.property(fc.array(press, { minLength: 1 }), (presses) => {
        let shown = open();
        for (const [pointerId, { follow, dx, dy, cancel }] of presses.entries()) {
          const down = {
            pointerId,
            isPrimary: true,
            pointerType: "touch",
            bubbles: true,
            clientX: 22,
            clientY: 22,
          };
          const moved = { ...down, clientX: 22 + dx, clientY: 22 + dy };
          flushSync(() => {
            button.dispatchEvent(new PointerEvent("pointerdown", down));
            window.dispatchEvent(new PointerEvent("pointermove", moved));
            window.dispatchEvent(new PointerEvent(cancel ? "pointercancel" : "pointerup", moved));
          });
          if (!cancel) {
            shown = !shown;
          }
          expect(open()).toBe(shown);
          expect(vi.getTimerCount()).toBe(0);
          if (cancel || follow === "none") {
            continue;
          }
          if (follow === "keyboard") {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
            shown = !shown;
          }
          const target = follow === "switch" ? knob : button;
          const click = new MouseEvent("click", {
            detail: follow === "button" ? 1 : 0,
            bubbles: true,
            cancelable: true,
          });
          flushSync(() => {
            target.dispatchEvent(click);
          });
          expect(click.defaultPrevented).toBe(follow === "button");
          expect(open()).toBe(shown);
        }
      }),
    );
  } finally {
    unmount();
  }
});

const route = fc.record({
  start: fc.constantFrom(
    "right",
    "right",
    "right",
    "vertical",
    "left",
    "held file",
    "scrolled code",
  ),
  caught: fc.nat(160),
  moves: fc.array(
    fc.record({ x: fc.integer({ min: -60, max: 270 }), y: fc.integer({ min: -180, max: 180 }) }),
  ),
  end: fc.constantFrom(
    "release",
    "release",
    "resize",
    "notification",
    "cancel",
    "select",
    "two fingers",
    "other surface",
    "another moved",
  ),
  width: fc.integer({ min: 320, max: 840 }),
  before: fc.nat(240),
  release: fc.nat(270),
  ms: fc.oneof(fc.nat(100), fc.constantFrom(0, 49, 50)),
  repeat: fc.boolean(),
  tap: fc.boolean(),
});

const MENU_PX = 314;

it("the place stays under the finger that opens the menu, wherever it goes and however long it rests, until it lets go", async () => {
  const main = document.createElement("main");
  const list = document.createElement("section");
  list.className = "list";
  list.getAnimations = () => [];
  const menu = document.createElement("nav");
  menu.className = "place-menu";
  Object.defineProperty(menu, "offsetWidth", { value: MENU_PX });
  main.append(menu, list);
  document.body.append(main);
  const ref = { current: main };
  let isOpen = false;
  const aside = () => Number.parseFloat(list.style.translate || (isOpen ? String(MENU_PX) : "0"));
  list.getBoundingClientRect = () => new DOMRect(aside(), 0, 402, 874);
  const { unmount } = mount(() => {
    ({ isOpen } = useMenu(ref, true, "threads"));
    return null;
  });
  const step = fc.record({
    x: fc.integer({ min: 0, max: 402 }),
    y: fc.integer({ min: 0, max: 874 }),
    // Up to where the page takes a finger it hears nothing of for gone.
    rests: fc.integer({ min: 1, max: 1900 }),
  });
  let at = 0;
  try {
    await fc.assert(
      fc.property(fc.array(step, { minLength: 1 }), (steps) => {
        touch(list, "touchstart", (at += 1000), 40, 500);
        touch(list, "touchmove", (at += 16), 60, 500);
        for (const { x, y, rests } of steps) {
          touch(list, "touchmove", (at += 16), x, y);
          expect(aside()).toBe(Math.min(Math.max(x - 40, 0), MENU_PX));
          at += rests;
          vi.advanceTimersByTime(rests);
          expect(aside()).toBe(Math.min(Math.max(x - 40, 0), MENU_PX));
        }
        touch(list, "touchmove", (at += 16), 40, 500);
        at += 200;
        touch(list, "touchend", at, 40, 500);
        flushSync(() => {});
        expect(isOpen).toBe(false);
        expect(list.style.translate).toBe("");
      }),
    );

    touch(list, "touchstart", (at += 1000), 40, 500);
    touch(list, "touchmove", (at += 16), 60, 500);
    touch(list, "touchmove", (at += 16), 200, 500);
    vi.advanceTimersByTime(10_000);
    expect(isOpen, "a finger that picks may rest, over a menu that is open").toBe(true);
    expect(aside()).toBe(MENU_PX);
    touch(list, "touchmove", (at += 10_000), 150, 500);
    expect(aside(), "and has hold of the place again with its next move").toBe(MENU_PX - 50);
    touch(list, "touchend", (at += 200), 150, 500);
    flushSync(() => {});
    expect(isOpen).toBe(true);
    expect(aside()).toBe(MENU_PX);
  } finally {
    unmount();
  }
});

it("catches a returning screen, respects scroll and selection, and settles a pending start exactly once", async () => {
  const main = document.createElement("main");
  const screen = document.createElement("section");
  screen.className = "chat";
  const target = document.createElement("div");
  target.className = "scroll";
  target.style.overflowX = "auto";
  screen.append(target);
  main.append(screen);
  document.body.append(main);
  const ref = { current: main };
  let path = "/new";
  function Chat() {
    useSwipeBack(ref, "/", path);
    return null;
  }
  const selected = { isCollapsed: true };
  vi.stubGlobal("getSelection", () => selected);
  vi.mocked(back).mockImplementation(() => {
    window.dispatchEvent(new Event("popstate"));
  });
  await fc.assert(
    fc.property(route, ({ start, caught, moves, end, width, before, release, ms, repeat, tap }) => {
      selected.isCollapsed = true;
      target.scrollLeft = start === "scrolled code" ? 1 : 0;
      screen.classList.toggle("file-page", start === "held file");
      Object.defineProperty(screen, "clientWidth", { value: 390, configurable: true });
      screen.getBoundingClientRect = () => new DOMRect(caught, 0, 390, 720);
      vi.mocked(endSlide).mockReturnValue(repeat ? 0 : caught);
      path = "/new";
      const { draw, unmount } = mount(Chat);
      const pending = vi.fn();
      try {
        const accepted = start === "right";
        if (repeat && accepted) {
          touch(target, "touchstart", 0, 60, 180);
          touch(target, "touchmove", 10, 230, 180);
          touch(target, "touchcancel", 20, 230, 180);
        }
        touch(target, "touchstart", 30, 60, 180);
        const moved = touch(
          target,
          "touchmove",
          start === "held file" ? 200 : 50,
          start === "left" ? 35 : 85,
          start === "vertical" ? 245 : 180,
        );
        expect(moved).toBe(accepted);
        afterSwipe(pending);
        expect(pending).toHaveBeenCalledTimes(accepted ? 0 : 1);
        let at = 200;
        for (const { x, y } of [...moves, { x: before, y: 0 }]) {
          at += 60;
          touch(target, "touchmove", at, 60 + x, 180 + y);
          expect(screen.style.translate).toBe(accepted ? `${Math.max(0, caught + x)}px` : "");
        }
        Object.defineProperty(screen, "clientWidth", { value: width });
        if (end === "resize") {
          unmount();
        }
        if (end === "notification") {
          path = "/a/rain";
          draw();
          expect(main.dataset["peek"]).toBeUndefined();
          expect(pending).toHaveBeenCalledTimes(1);
        }
        if (end === "select") {
          selected.isCollapsed = false;
          touch(target, "touchmove", at, 60 + before, 180);
        }
        if (end === "another moved") {
          touch(target, "touchmove", at, 60 + before, 180, true);
        }
        if (end === "two fingers") {
          touch(target, "touchstart", at, 60 + before, 180, true);
        }
        touch(
          target,
          end === "cancel" ? "touchcancel" : "touchend",
          at + ms,
          60 + release,
          180,
          end === "two fingers" || end === "other surface",
        );
        if (tap) {
          main.dispatchEvent(new Event("pointerdown"));
        }
        const carried = ms < 50 ? ((release - before) / Math.max(ms, 1)) * 200 : 0;
        const leaves = accepted && end === "release" && release + carried > width * 0.3;
        expect(back).toHaveBeenCalledTimes(tap && leaves ? 1 : 0);
        vi.runAllTimers();
        expect(vi.mocked(back).mock.calls).toEqual(leaves ? [["/", false]] : []);
        expect(pending).toHaveBeenCalledTimes(1);
        expect([main.dataset["peek"], screen.style.translate, screen.style.transition]).toEqual([
          undefined,
          "",
          "",
        ]);
      } finally {
        unmount();
        vi.clearAllTimers();
        vi.clearAllMocks();
      }
    }),
  );
});

const project = fc.constantFrom("garden", "rain", undefined);
const drag = fc.record({
  pointerType: fc.constantFrom("mouse", "touch"),
  across: fc.array(project, { minLength: 1 }),
  end: fc.constantFrom("release", "release", "Escape", "resize", "cancel"),
  lift: project,
});

it("drops the + where it lifts, never on a stale project or after cancellation", async () => {
  const layout = new EventTarget();
  vi.stubGlobal("matchMedia", () => layout);
  const projects = ["garden", "rain"].map((name) => {
    const button = document.createElement("button");
    button.dataset["new"] = name;
    return button;
  });
  Object.assign(document, {
    elementsFromPoint: (x: number) => projects.filter((_, i) => x === 100 * (i + 1)),
  });
  const press = vi.fn();
  function NewButton() {
    return createElement("button", { ...useDragNew({ current: null }, press), id: "new" });
  }
  const { unmount } = mount(NewButton);
  const button = document.getElementById("new");
  if (!button) {
    throw new Error("Missing +");
  }
  button.getBoundingClientRect = () => new DOMRect(0, 0, 40, 40);
  try {
    await fc.assert(
      fc.property(fc.array(drag, { minLength: 1 }), (drags) => {
        for (const [pointerId, { pointerType, across, end, lift }] of drags.entries()) {
          press.mockClear();
          vi.mocked(go).mockClear();
          const down = {
            pointerId,
            pointerType,
            isPrimary: true,
            button: 0,
            clientX: 20,
            clientY: 20,
            bubbles: true,
          };
          button.dispatchEvent(new PointerEvent("pointerdown", down));
          function pointer(type: string, name?: string, id = pointerId) {
            const clientX = name === "garden" ? 100 : name === "rain" ? 200 : 300;
            window.dispatchEvent(
              new PointerEvent(type, { ...down, clientX, clientY: 100, pointerId: id }),
            );
          }
          for (const name of across) {
            pointer("pointermove", name);
            pointer("pointercancel", undefined, pointerId + 1);
            expect(
              projects.flatMap((p) => (p.hasAttribute("data-drop") ? [p.dataset["new"]] : [])),
            ).toEqual(name === undefined ? [] : [name]);
          }
          if (end === "Escape") {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          }
          if (end === "resize") {
            layout.dispatchEvent(new Event("change"));
          }
          if (end === "cancel") {
            pointer("pointercancel");
          }
          pointer("pointerup", lift);
          if (end === "Escape") {
            button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
          }
          expect(vi.mocked(go).mock.calls).toEqual(
            end === "release" && lift !== undefined ? [[lift]] : [],
          );
          expect(press).not.toHaveBeenCalled();
          expect(projects.some((p) => p.hasAttribute("data-drop"))).toBe(false);
          expect([
            vi.getTimerCount(),
            button.dataset["dragging"],
            document.documentElement.dataset["draggingNew"],
            button.style.translate,
          ]).toEqual([0, undefined, undefined, ""]);
        }
      }),
    );
  } finally {
    unmount();
  }
});

const actions = fc.array(
  fc.constantFrom(
    "tap",
    "lost lift",
    "cancel",
    "other finger",
    "two move",
    "flick",
    "swipe back",
    "hold",
    "wheel",
  ),
  { minLength: 1 },
);

it("taps through the haptic strip once, but not to stop a glide or after another finger joined", async () => {
  await fc.assert(
    fc.property(actions, fc.integer({ min: -9, max: 9 }), (gestures, slip) => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          disconnect() {}
        },
      );
      let presses = 0;
      const under = document.createElement("button");
      under.addEventListener("click", () => presses++);
      const scroller = document.createElement("div");
      Object.defineProperties(scroller, {
        clientHeight: { value: 400 },
        scrollHeight: { value: 1200 },
      });
      scroller.scrollTop = 200;
      const strip = document.createElement("div");
      scroller.append(strip, under);
      Object.assign(document, { elementsFromPoint: () => [strip, under] });
      const stop = scrollsFrom(strip, scroller);
      let gliding = false;
      let wanted = 0;
      for (const [i, act] of gestures.entries()) {
        const t = i * 600;
        const before = scroller.scrollTop;
        if (act === "wheel") {
          scroller.dispatchEvent(new Event("wheel"));
        } else {
          touch(strip, "touchstart", t, 55, 150);
          if (act === "swipe back" || act === "flick") {
            const x = act === "flick" ? 55 : 110;
            touch(strip, "touchmove", t + 5, x, 130);
            touch(strip, "touchmove", t + 10, x, 95);
          } else {
            touch(strip, "touchmove", t + 5, 55 + slip, 150 + slip, act === "two move");
          }
          if (act === "lost lift") {
            fire(strip, new MouseEvent("click", { bubbles: true, detail: 0 }), t + 420);
          } else {
            touch(
              strip,
              act === "cancel" ? "touchcancel" : "touchend",
              t + (act === "hold" ? 500 : 20),
              55,
              act === "flick" ? 95 : 150,
              act === "other finger",
            );
          }
        }
        if ((act === "tap" || act === "lost lift") && !gliding) {
          wanted++;
        }
        gliding = act === "flick";
        expect(presses).toBe(wanted);
        expect(vi.getTimerCount()).toBe(gliding ? 1 : 0);
        expect(scroller.scrollTop).toBe(gliding ? Math.min(before + 35, 800) : before);
      }
      stop();
      expect(vi.getTimerCount()).toBe(0);
    }),
  );
});

const slide = fc.record({
  gap: fc.integer({ min: -6, max: 14 }),
  moves: fc.array(fc.integer({ min: -150, max: 150 })),
  cancel: fc.boolean(),
  pause: fc.integer({ min: 0, max: 550 }),
  width: fc.integer({ min: 120, max: 700 }),
});

it("a flick never presses a pill, and the next tap hits the pill under it, not a gap between desktop keys", async () => {
  await fc.assert(
    fc.property(
      fc.array(slide, { minLength: 1 }),
      fc.constantFrom("direct", "nearest"),
      (slides, hit) => {
        const presses: Array<number> = [];
        const row = document.createElement("div");
        for (const i of [0, 1]) {
          const button = document.createElement("button");
          button.getBoundingClientRect = () => new DOMRect(i * 110, 0, 100, 35);
          button.addEventListener("click", () => presses.push(i));
          row.append(button);
        }
        row.scrollLeft = 120;
        Object.defineProperty(row, "scrollWidth", { value: 1000 });
        row.setPointerCapture = vi.fn();
        const glide = glidesUnderFinger(row, hit);
        const expected: Array<number> = [];
        for (const [pointerId, { gap, moves, cancel, pause, width }] of slides.entries()) {
          Object.defineProperty(row, "clientWidth", { value: width, configurable: true });
          let at = pointerId * 2000;
          function pointer(type: string, dx = 0, id = pointerId) {
            const event = new PointerEvent(type, {
              pointerId: id,
              pointerType: "touch",
              clientX: 100 + gap + dx,
              clientY: 15,
            });
            fire(type === "pointerdown" || type === "pointermove" ? row : window, event, at);
          }
          pointer("pointerdown");
          expect(vi.getTimerCount()).toBe(0);
          pointer("pointerup", 0, pointerId + 1);
          for (const move of moves) {
            at += 8;
            pointer("pointermove", move);
          }
          at += pause;
          pointer(cancel ? "pointercancel" : "pointerup");
          pointer("pointerup");
          if (!cancel && moves.length * 8 + pause < 500 && moves.every((x) => Math.abs(x) < 10)) {
            if (gap <= 0 || gap >= 10 || hit === "nearest") {
              expected.push(gap <= 5 ? 0 : 1);
            }
          }
          expect(presses).toEqual(expected);
          vi.advanceTimersToNextFrame();
          expect(Number.isFinite(row.scrollLeft)).toBe(true);
          expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
        }
        glide.stop();
        expect(vi.getTimerCount()).toBe(0);
      },
    ),
  );
});

it("a row that glides hears each tap whose lift got lost, and the taps after it", async () => {
  await fc.assert(
    fc.property(fc.array(fc.constantFrom("lost", "heard", "nothing"), { minLength: 1 }), (taps) => {
      const row = document.createElement("div");
      const button = document.createElement("button");
      button.getBoundingClientRect = () => new DOMRect(0, 0, 100, 35);
      let presses = 0;
      button.addEventListener("click", () => presses++);
      row.append(button);
      const glide = glidesUnderFinger(row, "direct");
      let expected = 0;
      for (const [pointerId, tap] of taps.entries()) {
        const at = pointerId * 1000;
        const finger = {
          pointerId,
          pointerType: "touch",
          isPrimary: true,
          clientX: 50,
          clientY: 15,
        };
        fire(row, new PointerEvent("pointerdown", finger), at);
        if (tap === "heard") {
          fire(window, new PointerEvent("pointerup", finger), at + 60);
        }
        if (tap !== "nothing") {
          fire(
            button,
            new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
            at + 410,
          );
          expected += 1;
        }
        expect(presses).toBe(expected);
      }
      glide.stop();
    }),
  );
});
