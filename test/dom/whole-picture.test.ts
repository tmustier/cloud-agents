// @vitest-environment jsdom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Whole } from "../../web/decision.tsx";

let turnTo: (width: number, height: number) => void;

const file = {
  id: "tabs",
  name: "tabs.png",
  contentType: "image/png",
  size: 900,
  width: 400,
  height: 800,
};

beforeEach(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  let room = { width: 402, height: 750 };
  const observers = new Set<{ tell: (target: Element) => void; targets: Set<Element> }>();
  turnTo = (width, height) => {
    room = { width, height };
    for (const { tell, targets } of observers) {
      targets.forEach(tell);
    }
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly targets = new Set<Element>();
      readonly tell: (target: Element) => void;
      constructor(resized: ResizeObserverCallback) {
        this.tell = (target) => {
          Object.defineProperty(target, "offsetWidth", { configurable: true, value: room.width });
          const entry = {
            target,
            contentRect: new DOMRect(0, 0, room.width, room.height),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          };
          resized([entry], this);
        };
        observers.add(this);
      }
      observe(target: Element) {
        this.targets.add(target);
        queueMicrotask(() => this.tell(target));
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
  vi.stubGlobal("IntersectionObserver", Observer);
  HTMLDialogElement.prototype.showModal = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.animate = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const opened = async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  root.render(
    createElement(Whole, {
      options: [{ label: "Tabs", shows: file }],
      look: 0,
      from: () => undefined,
      onLook: vi.fn(),
      onClose: vi.fn(),
    }),
  );
  const large = await vi.waitFor(() => {
    const found = document.querySelector<HTMLButtonElement>(".whole .large");
    if (found === null) {
      throw new Error("No picture");
    }
    return found;
  });
  const load = (width: number, height: number) => {
    const image = large.querySelector("img");
    Object.defineProperties(image, {
      naturalWidth: { value: width },
      naturalHeight: { value: height },
    });
    image?.dispatchEvent(new Event("load"));
  };
  return { large, load, root };
};

it.each(["before it has loaded", "as it has loaded, before that is drawn"])(
  "fills the screen with a picture pressed %s, and shows it whole at the next press",
  async (when) => {
    const { large, load, root } = await opened();
    if (when === "before it has loaded") {
      large.click();
      load(400, 800);
    } else {
      load(400, 800);
      large.click();
    }
    await vi.waitFor(() => expect(large.dataset["fit"]).toBe("down"));
    large.click();
    await vi.waitFor(() => expect(large.dataset["fit"]).toBe("whole"));
    root.unmount();
  },
);

it("enlarges a picture for the screen as it is after a turn, not as it was when the picture loaded", async () => {
  const { large, load, root } = await opened();
  load(700, 330);
  await vi.waitFor(() => expect(large.ariaDisabled).toBe("false"));
  turnTo(874, 340);
  large.click();
  await vi.waitFor(() => expect(large.dataset["fit"]).toBe("wide"));
  turnTo(402, 750);
  await vi.waitFor(() => expect(large.dataset["fit"]).toBe("across"));
  large.click();
  await vi.waitFor(() => expect(large.dataset["fit"]).toBe("whole"));
  root.unmount();
});
