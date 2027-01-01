// @vitest-environment jsdom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Whole } from "../../web/decision.tsx";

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
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  HTMLDialogElement.prototype.showModal = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.animate = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each(["before it has loaded", "as it has loaded, before that is drawn"])(
  "fills the screen with a picture pressed %s, and shows it whole at the next press",
  async (when) => {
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
    const load = () => large.querySelector("img")?.dispatchEvent(new Event("load"));
    if (when === "before it has loaded") {
      large.click();
      load();
    } else {
      load();
      large.click();
    }
    await vi.waitFor(() => expect(large.dataset["fit"]).not.toBe("whole"));
    large.click();
    await vi.waitFor(() => expect(large.dataset["fit"]).toBe("whole"));
    root.unmount();
  },
);
