import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DragHost, DragInput, DragSurface, DragWrapper } from "../web/haptics.ts";

class FakeSurface implements DragSurface {
  readonly style = { position: "" };
  readonly children: Array<FakeWrapper> = [];
}

class FakeWrapper implements DragWrapper {
  readonly dataset: Record<string, string | undefined> = {};
  readonly style = {
    position: "",
    inset: "",
    overflow: "",
    pointerEvents: "",
    opacity: "",
  };
  readonly children: Array<FakeInput> = [];
  ariaHidden: string | null = null;
  parent: FakeSurface | null = null;

  remove(): void {
    const parent = this.parent;
    if (parent === null) {
      return;
    }
    const index = parent.children.indexOf(this);
    if (index !== -1) {
      parent.children.splice(index, 1);
    }
    this.parent = null;
  }
}

class FakeInput extends EventTarget implements DragInput {
  type = "";
  tabIndex = 0;
  checked = false;
  readonly style = {
    position: "",
    margin: "",
    top: "",
    left: "",
    width: "",
    height: "",
    direction: "",
    pointerEvents: "",
    touchAction: "",
  };
  parent: FakeWrapper | null = null;
  private readonly attributes = new Map<string, string>();

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getBoundingClientRect() {
    return { left: 0 };
  }

  remove(): void {
    const parent = this.parent;
    if (parent === null) {
      return;
    }
    const index = parent.children.indexOf(this);
    if (index !== -1) {
      parent.children.splice(index, 1);
    }
    this.parent = null;
  }
}

function makeHost() {
  const frames = new Map<number, () => void>();
  let nextFrame = 1;
  const inputs: Array<FakeInput> = [];
  const doc = new EventTarget();
  const win = new EventTarget();
  const host: DragHost<FakeSurface, FakeWrapper, FakeInput> = {
    isStatic: () => true,
    makeWrapper: () => new FakeWrapper(),
    makeInput: () => {
      const input = new FakeInput();
      inputs.push(input);
      return input;
    },
    attachWrapper: (surface, wrapper) => {
      wrapper.remove();
      wrapper.parent = surface;
      surface.children.push(wrapper);
    },
    attachInput: (wrapper, input) => {
      input.remove();
      input.parent = wrapper;
      wrapper.children.push(input);
    },
    document: doc,
    window: win,
    scheduleFrame: (run) => {
      const id = nextFrame++;
      frames.set(id, run);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
  };
  const flushFrames = () => {
    const queued = [...frames.values()];
    frames.clear();
    for (const run of queued) {
      run();
    }
  };
  return { host, inputs, flushFrames };
}

function touchEvent(type: string, touchCount: number) {
  const event = new Event(type, { bubbles: true, cancelable: type !== "touchcancel" });
  Object.defineProperty(event, "touches", {
    value: Array.from({ length: touchCount }, () => ({})),
  });
  return event;
}

async function loadDragHandle() {
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("HTMLInputElement", { prototype: { switch: false } });
  const { dragHandle } = await import("../web/haptics.ts");
  return dragHandle;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("drag haptics on iOS WebKit", () => {
  it("replaces a cancelled switch with a fresh input so WebKit drops mouse-event capture", async () => {
    const dragHandle = await loadDragHandle();
    const { host, inputs } = makeHost();
    const surface = new FakeSurface();
    const handle = dragHandle(surface, host);

    expect(surface.style.position).toBe("relative");
    const wrapper = surface.children[0];
    expect(wrapper?.dataset["hapticDrag"]).toBe("");
    const first = inputs[0];
    expect(first?.hasAttribute("switch")).toBe(true);

    first?.dispatchEvent(touchEvent("touchstart", 1));
    const end = touchEvent("touchend", 0);
    first?.dispatchEvent(end);

    expect(end.defaultPrevented).toBe(true);
    expect(first?.hasAttribute("switch")).toBe(false);
    expect(first?.parent).toBeNull();

    const replacement = inputs[1];
    expect(replacement).toBeDefined();
    expect(replacement?.parent).toBe(wrapper);
    expect(replacement?.hasAttribute("switch")).toBe(true);

    handle.destroy();
    expect(surface.children).toHaveLength(0);
    expect(surface.style.position).toBe("");
  });

  it("flips on trigger after the WebKit hold delay and swaps the switch on the next frame", async () => {
    vi.useFakeTimers();
    const dragHandle = await loadDragHandle();
    const { host, inputs, flushFrames } = makeHost();
    const surface = new FakeSurface();
    const handle = dragHandle(surface, host);
    const first = inputs[0];

    first?.dispatchEvent(touchEvent("touchstart", 1));
    handle.trigger();
    expect(first?.style.left).toBe("-14%");

    vi.advanceTimersByTime(225);
    expect(first?.style.left).toBe("-286%");

    const end = touchEvent("touchend", 0);
    first?.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(false);
    expect(first?.parent).toBe(surface.children[0]);

    flushFrames();
    expect(first?.parent).toBeNull();
    expect(inputs[1]?.parent).toBe(surface.children[0]);

    handle.destroy();
  });

  it("replaces the switch on touchcancel even after a trigger", async () => {
    vi.useFakeTimers();
    const dragHandle = await loadDragHandle();
    const { host, inputs } = makeHost();
    const surface = new FakeSurface();
    const handle = dragHandle(surface, host);
    const first = inputs[0];

    first?.dispatchEvent(touchEvent("touchstart", 1));
    handle.trigger();
    vi.advanceTimersByTime(225);

    first?.dispatchEvent(touchEvent("touchcancel", 0));
    expect(first?.parent).toBeNull();
    expect(inputs[1]?.parent).toBe(surface.children[0]);

    handle.destroy();
  });
});
