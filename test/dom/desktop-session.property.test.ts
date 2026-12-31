// @vitest-environment jsdom
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { DESKTOP_ASLEEP } from "../../clients/pi-roam/shared/desktop-fields.ts";
import { DesktopSession } from "../../clients/pi-roam/shared/desktop-session.ts";
import type { DesktopChannel } from "../../clients/pi-roam/shared/desktop-session.ts";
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

function desktop(preview = false, width = 390, height = 700, scale = 1) {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = preview ? -1 : 0;
  canvas.width = 1600;
  canvas.height = 900;
  Object.defineProperties(canvas, {
    clientWidth: { value: width },
    clientHeight: { value: height },
    getContext: { value: () => ({}) },
    hasPointerCapture: { value: () => false },
    getBoundingClientRect: {
      value: () =>
        new DOMRect(
          (width * (1 - scale)) / 2,
          (height * (1 - scale)) / 2,
          width * scale,
          height * scale,
        ),
    },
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
  const grant = () =>
    control().dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "control-state", state: "active" }),
      }),
    );
  const stop = () => {
    session.stop();
    canvas.remove();
  };
  return { canvas, session, wire, sockets, ready, control, grant, stop };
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

function committed(frame: string) {
  if (!frame.startsWith("{")) {
    return "";
  }
  const data: unknown = JSON.parse(frame);
  if (data && typeof data === "object" && "type" in data) {
    expect(data.type).not.toBe("clipboard-write");
    if (
      data.type === "text" &&
      "action" in data &&
      data.action === "commit" &&
      "text" in data &&
      typeof data.text === "string"
    ) {
      expect(Buffer.byteLength(data.text)).toBeLessThanOrEqual(4000);
      expect(data.text.isWellFormed()).toBe(true);
      return data.text;
    }
  }
  return "";
}

it("sends each password fill exactly once across delayed input control, replacement and repeated iPhone echoes", async () => {
  const text = fc
    .array(fc.constantFrom("b", "9", "£", "📱", "北", "ش", "!", " "), { maxLength: 12 })
    .map((parts) => parts.join(""));
  await fc.assert(
    fc.asyncProperty(fc.array(text, { minLength: 1 }), fc.nat(4), async (edits, delay) => {
      const { canvas, session, wire, grant, ready, stop } = desktop();
      try {
        await ready();
        session.type();
        const field = canvas.parentElement?.querySelector("input");
        if (!field) {
          throw new Error("no phone keyboard");
        }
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
            remote += committed(frame);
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

it("taps the shown desktop pixel and focuses only an editable field, never a letterbox margin", async () => {
  const pane = fc.integer({ min: 128, max: 1600 });
  const fraction = fc.nat(999).map((n) => (n + 0.5) / 1000);
  await fc.assert(
    fc.asyncProperty(
      pane,
      pane,
      fc.integer({ min: 1, max: 6 }),
      fraction,
      fraction,
      async (width, height, scale, x, y) => {
        const { canvas, wire, ready, control, stop } = desktop(false, width, height, scale);
        try {
          await ready();
          canvas.focus();
          control().dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({
                type: "desktop-fields",
                width: 3200,
                height: 1800,
                rects: [[800, 450, 1600, 900]],
              }),
            }),
          );
          const event = {
            pointerType: "touch",
            pointerId: 1,
            clientX: x * width,
            clientY: y * height,
          };
          const down = new PointerEvent("pointerdown", event);
          canvas.dispatchEvent(down);
          canvas.dispatchEvent(new PointerEvent("pointerup", event));
          const fit = scale * Math.min(width / 1600, height / 900);
          const u = 0.5 + (down.clientX - width / 2) / (1600 * fit);
          const v = 0.5 + (down.clientY - height / 2) / (900 * fit);
          if (u < 0 || u > 1 || v < 0 || v > 1) {
            expect(records(wire, 2)).toHaveLength(0);
          } else {
            expect(records(wire, 2).map((b) => b.getUint8(2))).toEqual([1, 0]);
            const [position] = records(wire, 1);
            if (!position) {
              throw new Error("Missing pointer position");
            }
            expect(position.getUint32(4, true) / 65_535).toBeCloseTo(u, 4);
            expect(position.getUint32(8, true) / 65_535).toBeCloseTo(v, 4);
          }
          expect(document.activeElement?.matches("input")).toBe(
            u >= 0.25 && u < 0.75 && v >= 0.25 && v < 0.75,
          );
        } finally {
          stop();
        }
      },
    ),
  );
});

it("accepts only the latest paste at the same focus, without splitting a character or writing the remote clipboard", async () => {
  const order = fc.shuffledSubarray([0, 1, 2], { minLength: 3 });
  await fc.assert(
    fc.asyncProperty(
      order,
      fc.constantFrom("same", "tab", "refocus"),
      fc.nat(2000),
      async (arrivals, focus, n) => {
        const { session, wire, grant, ready, stop } = desktop();
        const reads: Array<PromiseWithResolvers<string>> = [];
        const text = `x${"北🚲".repeat(n)}e\u0301`;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            readText() {
              const call = Promise.withResolvers<string>();
              reads.push(call);
              return call.promise;
            },
          },
        });
        try {
          await ready();
          for (const _ of arrivals) {
            session.paste();
          }
          grant();
          expect(reads).toHaveLength(arrivals.length);
          if (focus === "tab") {
            session.tapKey(15);
          }
          if (focus === "refocus") {
            document.querySelector("input")?.blur();
            session.type();
            grant();
          }
          for (const i of arrivals) {
            reads[i]?.resolve(i === reads.length - 1 ? text : "superseded");
            await Promise.resolve();
          }
          await setImmediate();
          expect(
            wire.map((frame) => (typeof frame === "string" ? committed(frame) : "")).join(""),
          ).toBe(focus === "same" ? text : "");
        } finally {
          stop();
          Reflect.deleteProperty(navigator, "clipboard");
        }
      },
    ),
  );
});

it("preserves needsWake across transient wake failures and clears stale failure on wake()", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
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
  const attempts: Array<{ channel: DesktopChannel; wake: boolean }> = [];
  const sockets: Array<{ channel: DesktopChannel; socket: WebSocket }> = [];
  const states: Array<{ kind: string; reason?: string }> = [];
  let failFirstWake = true;
  const session = new DesktopSession(
    canvas,
    async (channel, wake) => {
      attempts.push({ channel, wake });
      if (wake && failFirstWake) {
        failFirstWake = false;
        throw new Error("transient 502");
      }
      const socket = Object.assign(new WebSocket("ws://test.invalid"), { send() {} });
      sockets.push({ channel, socket });
      return socket;
    },
    (state) => states.push(state),
  );
  try {
    await setImmediate();
    expect(attempts[0]?.wake).toBe(true);
    expect(session.connectionState.kind).toBe("failed");
    expect(states.at(-1)).toEqual({ kind: "failed", reason: "transient 502" });

    // Trigger Waymote reconnect timer: retry MUST still send wake: true.
    vi.advanceTimersByTime(10_000);
    await setImmediate();
    for (const { socket } of sockets) {
      if (socket.readyState === 0) {
        Object.assign(socket, { readyState: 1 });
        socket.dispatchEvent(new Event("open"));
      }
    }
    expect(attempts.filter((a) => a.wake)).toHaveLength(2);

    // Put desktop to sleep, then wake: must not emit stale failed state.
    const control = sockets.find((s) => s.channel === "control")?.socket;
    expect(control).toBeDefined();
    control?.dispatchEvent(new MessageEvent("message", { data: DESKTOP_ASLEEP }));
    expect(states.at(-1)).toEqual({ kind: "asleep" });
    states.length = 0;
    session.wake();
    await setImmediate();
    expect(states.some((s) => s.kind === "failed")).toBe(false);
    expect(attempts.filter((a) => a.wake)).toHaveLength(3);
  } finally {
    session.stop();
    canvas.remove();
  }
});

it("resets pinching on up() and releases drag button on controlLost()", async () => {
  const { canvas, session, wire, ready, control, stop } = desktop();
  try {
    await ready();
    // 2-finger pinch in direct mode, then lift both fingers.
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerType: "touch",
        pointerId: 1,
        clientX: 100,
        clientY: 300,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerType: "touch",
        pointerId: 2,
        clientX: 200,
        clientY: 300,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerType: "touch",
        pointerId: 1,
        clientX: 100,
        clientY: 300,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerType: "touch",
        pointerId: 2,
        clientX: 200,
        clientY: 300,
      }),
    );

    // After pinch ends, a single-finger drag should scroll (dispatch wheel), not be stuck in pinching.
    const wheels: Array<WheelEvent> = [];
    canvas.addEventListener("wheel", (event) => wheels.push(event));
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerType: "touch",
        pointerId: 3,
        clientX: 150,
        clientY: 300,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerType: "touch",
        pointerId: 3,
        clientX: 150,
        clientY: 340,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerType: "touch",
        pointerId: 3,
        clientX: 150,
        clientY: 340,
      }),
    );
    expect(wheels.length).toBeGreaterThan(0);

    // Hold-to-drag in trackpad mode, then lose input control: pointerup must be sent before clearing dragging.
    session.setTouchMode("trackpad");
    wire.length = 0;
    const pointerEvents: Array<string> = [];
    canvas.addEventListener(
      "pointerup",
      (event) => {
        if (event.pointerType === "mouse") {
          pointerEvents.push("pointerup");
        }
      },
      { capture: true },
    );
    session.setDragHold(true);
    control().dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "control-state", state: "active" }),
      }),
    );
    control().dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "control-state", state: "busy" }),
      }),
    );
    expect(pointerEvents).toEqual(["pointerup"]);
  } finally {
    stop();
  }
});
