// @vitest-environment jsdom
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { DESKTOP_ASLEEP } from "../../clients/pi-roam/desktop-fields.ts";
import { DesktopSession } from "../../clients/pi-roam/desktop-session.ts";
import type { DesktopChannel } from "../../clients/pi-roam/desktop-session.ts";
import { fc } from "../property.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      close() {
        this.readyState = 3;
      }
    },
  );
  vi.stubGlobal("VideoDecoder", class {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 2 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "maxTouchPoints");
});

function desktop(preview = false) {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = preview ? -1 : 0;
  canvas.width = 1600;
  canvas.height = 900;
  Object.defineProperties(canvas, {
    clientWidth: { value: 390 },
    clientHeight: { value: 700 },
    getContext: { value: () => ({}) },
    hasPointerCapture: { value: () => false },
    getBoundingClientRect: { value: () => new DOMRect(0, 0, 390, 700) },
  });
  document.body.append(canvas);
  const sockets: Array<{ channel: DesktopChannel; wake: boolean; socket: WebSocket }> = [];
  const wire: Array<string | ArrayBuffer> = [];
  const session = new DesktopSession(
    canvas,
    async (channel, wake) => {
      const socket = Object.assign(new WebSocket("ws://test.invalid"), {
        send(data: string | ArrayBuffer) {
          wire.push(data);
        },
      });
      sockets.push({ channel, wake, socket });
      return socket;
    },
    () => {},
  );
  const ready = async () => {
    await setImmediate();
    for (const { socket } of sockets) {
      if (socket.readyState === 0) {
        Object.assign(socket, { readyState: 1 });
        socket.dispatchEvent(new Event("open"));
      }
    }
  };
  const control = () => {
    const channel = sockets.find(
      ({ channel, socket }) => channel === "control" && socket.readyState === 1,
    );
    if (!channel) {
      throw new Error("no control socket");
    }
    return channel.socket;
  };
  const stop = () => {
    session.stop();
    canvas.remove();
  };
  return { canvas, session, wire, sockets, ready, control, stop };
}

it("uses one wake for an explicit visit and none for previews or automatic reconnects", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const action = fc.constantFrom(
    "offline",
    "online",
    "sleep",
    "wake",
    "drop",
    "drop video",
    "hide",
    "show",
  );
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.array(action, { maxLength: 24 }), async (preview, steps) => {
      const { session, sockets, ready, control, stop } = desktop(preview);
      try {
        let wakes = preview ? 0 : 1;
        let asleep = false;
        let online = true;
        let shown = true;
        let pending = false;
        for (const step of [...steps, "show"]) {
          if (step !== "offline" && step !== "hide") {
            await ready();
          }
          const reading = online && shown && !asleep;
          if (step === "offline" || step === "online") {
            online = step === "online";
            window.dispatchEvent(new Event(step));
          } else if (step === "hide" || step === "show") {
            shown = step === "show";
            Object.defineProperty(document, "hidden", { configurable: true, value: !shown });
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: shown ? "visible" : "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
          } else if (step === "wake") {
            session.wake();
            if (asleep && !preview) {
              pending = true;
            }
            asleep = false;
          } else if (reading && step === "sleep") {
            control().dispatchEvent(new MessageEvent("message", { data: DESKTOP_ASLEEP }));
            asleep = true;
          } else if (reading) {
            const channel = step === "drop" ? "control" : "stream";
            const active = sockets.find((s) => s.channel === channel && s.socket.readyState === 1);
            active?.socket.close();
            active?.socket.dispatchEvent(new CloseEvent("close", { code: 1012 }));
            vi.advanceTimersByTime(10_000);
          }
          await ready();
          const visible = online && shown && !asleep;
          if (visible && pending) {
            wakes++;
            pending = false;
          }
          expect(sockets.filter((s) => s.wake)).toHaveLength(wakes);
          expect(
            sockets
              .filter((s) => s.socket.readyState === 1)
              .map((s) => s.channel)
              .sort(),
          ).toEqual(visible ? ["control", "stream"] : []);
        }
      } finally {
        stop();
        Reflect.deleteProperty(document, "visibilityState");
        Reflect.deleteProperty(document, "hidden");
      }
      expect(sockets.every((s) => s.socket.readyState === 3)).toBe(true);
    }),
  );
});

it("sends each password fill exactly once across delayed input control, replacement and repeated iPhone echoes", async () => {
  const text = fc
    .array(fc.constantFrom("b", "9", "£", "📱", "北", "ش", "!", " "), { maxLength: 12 })
    .map((parts) => parts.join(""));
  await fc.assert(
    fc.asyncProperty(fc.array(text, { minLength: 1 }), fc.nat(4), async (edits, delay) => {
      const { canvas, session, wire, control, ready, stop } = desktop();
      try {
        await ready();
        session.type();
        const field = canvas.parentElement?.querySelector("input");
        if (!field) {
          throw new Error("no phone keyboard");
        }
        const grant = () =>
          control().dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({ type: "control-state", state: "active" }),
            }),
          );
        for (const [i, text] of edits.entries()) {
          if (i === delay) {
            grant();
          }
          const fill = () => {
            field.value = text;
            field.dispatchEvent(
              new InputEvent("input", { inputType: "insertReplacementText", data: text }),
            );
          };
          fill();
          const sent = wire.length;
          fill();
          expect(wire).toHaveLength(sent);
        }
        grant();
        let remote = "";
        for (const frame of wire) {
          if (typeof frame === "string") {
            if (!frame.startsWith("{")) {
              continue;
            }
            const data: unknown = JSON.parse(frame);
            if (data && typeof data === "object" && "type" in data) {
              expect(data.type).not.toBe("clipboard-write");
              if (data.type === "text" && "text" in data && typeof data.text === "string") {
                remote += data.text;
              }
            }
          } else {
            const data = new DataView(frame);
            if (data.getUint8(1) === 4 && data.getUint8(2) === 1) {
              expect(data.getUint32(4, true)).toBe(14);
              expect(remote).not.toBe("");
              remote = Array.from(remote).slice(0, -1).join("");
            }
          }
        }
        expect(remote).toBe(edits.at(-1));
        field.blur();
        expect(field.value).toBe("");
      } finally {
        stop();
      }
    }),
  );
});
function records(wire: Array<string | ArrayBuffer>, tag: number) {
  return wire.flatMap((frame) => {
    if (typeof frame === "string") {
      return [];
    }
    const data = new DataView(frame);
    return data.getUint8(1) === tag ? [data] : [];
  });
}

it("sends one button press per trackpad tap, and releases a held button on leaving the trackpad", async () => {
  const action = fc.constantFrom("tap", "hold", "release", "direct");
  await fc.assert(
    fc.asyncProperty(fc.array(action, { minLength: 1 }), async (steps) => {
      const { canvas, session, wire, ready, stop } = desktop();
      try {
        await ready();
        session.setTouchMode("trackpad");
        let held = false;
        let presses = 0;
        for (const step of steps) {
          if (step === "tap") {
            for (const type of ["pointerdown", "pointerup"]) {
              canvas.dispatchEvent(
                new PointerEvent(type, {
                  pointerType: "touch",
                  pointerId: 1,
                  clientX: 70,
                  clientY: 300,
                }),
              );
            }
            if (!held) {
              presses++;
            }
            held = false;
          } else if (step === "direct") {
            session.setTouchMode("direct");
            session.setTouchMode("trackpad");
            held = false;
          } else {
            const next = step === "hold";
            if (next && !held) {
              presses++;
            }
            session.setDragHold(next);
            held = next;
          }
          const buttons = records(wire, 2);
          expect(buttons.filter((b) => b.getUint8(2) === 1)).toHaveLength(presses);
          expect(buttons.filter((b) => b.getUint8(2) === 0)).toHaveLength(presses - Number(held));
        }
      } finally {
        stop();
      }
    }),
  );
});

it("leaves no drag, tap, key or sticky modifier from an interrupted desktop on the next connection", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("drop", "pause", "sleep"),
      fc.constantFrom("hold", "touch"),
      fc.subarray([29, 42, 56]),
      fc.subarray(["KeyQ", "KeyA", "KeyZ"]),
      async (lost, gesture, modifiers, keys) => {
        const { canvas, session, wire, ready, control, stop } = desktop();
        const touch = (type: string) =>
          canvas.dispatchEvent(
            new PointerEvent(type, {
              pointerType: "touch",
              pointerId: 1,
              clientX: 80,
              clientY: 300,
            }),
          );
        try {
          await ready();
          if (gesture === "hold") {
            session.setTouchMode("trackpad");
            session.setDragHold(true);
          } else {
            touch("pointerdown");
          }
          for (const code of keys) {
            canvas.dispatchEvent(new KeyboardEvent("keydown", { code, key: code.slice(-1) }));
          }
          for (const code of modifiers) {
            session.toggleModifier(code);
          }
          const old = control();
          if (lost === "pause") {
            window.dispatchEvent(new Event("offline"));
            window.dispatchEvent(new Event("online"));
          } else if (lost === "sleep") {
            old.dispatchEvent(new MessageEvent("message", { data: DESKTOP_ASLEEP }));
            session.wake();
          } else {
            old.close();
            old.dispatchEvent(new CloseEvent("close", { code: 1012 }));
            vi.advanceTimersByTime(10_000);
          }
          if (lost !== "drop") {
            expect(records(wire, 5).length).toBeGreaterThan(0);
          }
          await ready();
          expect(control()).not.toBe(old);
          wire.length = 0;
          touch("pointerup");
          expect(records(wire, 2)).toHaveLength(0);
          touch("pointerdown");
          touch("pointerup");
          expect(records(wire, 2).map((frame) => frame.getUint8(2))).toEqual([1, 0]);
          canvas.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyQ", key: "q" }));
          canvas.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyQ", key: "q" }));
          expect(
            records(wire, 4).map((frame) => [frame.getUint32(4, true), frame.getUint8(2)]),
          ).toEqual([
            [16, 1],
            [16, 0],
          ]);
        } finally {
          stop();
        }
      },
    ),
  );
});
